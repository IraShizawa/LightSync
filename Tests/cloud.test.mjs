import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer as createHTTPS, get as httpsGet } from "node:https";
import { request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";
import { runtimeConfig } from "../Server/runtime-config.ts";

const key = randomBytes(32).toString("base64url");
const code = "783215"; // synthetic guest code, never production.
test("cloud is explicit, requires a fixed HTTPS origin and high-entropy Studio secret, keeps LAN defaults", () => {
  const env = {PORT:"0",LIGHTSYNC_PUBLIC_ORIGIN:"https://example.test", LIGHTSYNC_STUDIO_KEY:key, LIGHTSYNC_EVENT_CODE:code};
  assert.equal(runtimeConfig([],env).cloud,false);
  assert.equal(runtimeConfig(["--lan"],env).host,"0.0.0.0");
  assert.equal(runtimeConfig(["--cloud"],env).host,"127.0.0.1");
  assert.throws(()=>runtimeConfig(["--cloud","--lan"],env));
  for (const bad of ["http://example.test","https://example.test/","https://example.test/a","https://user:pass@example.test","https://example.test?x=1"]) {
    assert.throws(()=>runtimeConfig(["--cloud"],{...env,LIGHTSYNC_PUBLIC_ORIGIN:bad}));
  }
  assert.throws(()=>runtimeConfig(["--cloud"],{...env,LIGHTSYNC_STUDIO_KEY:code}));
  assert.throws(()=>runtimeConfig(["--cloud"],{...env,LIGHTSYNC_EVENT_CODE:"abcdef"}));
  assert.throws(()=>runtimeConfig(["--cloud"],{...env,LIGHTSYNC_MAX_AUDIENCE:"501"}));
});

test("real HTTPS and WSS reverse proxy: private origin/credentials, guest cap, schedule, reconnect and fail-dark", {timeout:20000}, async t => {
  const dir=mkdtempSync(pathJoin(tmpdir(),"lightsync-tls-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const certPath=pathJoin(dir,"cert.pem"),keyPath=pathJoin(dir,"key.pem");
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-keyout",keyPath,
    "-out",certPath,"-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
  const cert=readFileSync(certPath);
  let backendPort;
  const opened=new Set();
  const proxy=createHTTPS({key:readFileSync(keyPath),cert},(req,res)=>{
    const outgoing=httpRequest({hostname:"127.0.0.1",port:backendPort,path:req.url,method:req.method,headers:req.headers},upstream=>{
      res.writeHead(upstream.statusCode,upstream.headers);upstream.pipe(res);
    });
    outgoing.on("error",()=>res.destroy());req.pipe(outgoing);
  });
  proxy.on("upgrade",(req,socket,head)=>{
    const upstream=netConnect(backendPort,"127.0.0.1");
    opened.add(socket); opened.add(upstream);
    const close=()=>{socket.destroy();upstream.destroy();opened.delete(socket);opened.delete(upstream)};
    socket.on("error",close);upstream.on("error",close);
    socket.on("close",close);upstream.on("close",close);
    upstream.on("connect",()=>{
      let raw=req.method+" "+req.url+" HTTP/1.1\r\n";
      for(let i=0;i<req.rawHeaders.length;i+=2)raw+=req.rawHeaders[i]+": "+req.rawHeaders[i+1]+"\r\n";
      upstream.write(raw+"\r\n");if(head.length)upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  });
  proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
  t.after(()=>{for(const s of opened)s.destroy();proxy.close()});
  const origin="https://127.0.0.1:"+proxy.address().port;
  const child=spawn(process.execPath,["Server/main.ts","--cloud"],{
    cwd:new URL("../",import.meta.url),env:{...process.env,PORT:"0",LIGHTSYNC_PUBLIC_ORIGIN:origin,
      LIGHTSYNC_STUDIO_KEY:key,LIGHTSYNC_EVENT_CODE:code,LIGHTSYNC_MAX_AUDIENCE:"2",LIGHTSYNC_BIND_HOST:"127.0.0.1"},
    stdio:["ignore","pipe","pipe"]});
  t.after(()=>child.kill());
  let log="";
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("cloud process did not start")),5000);
    child.stdout.on("data",chunk=>{log+=chunk;const match=log.match(/listener ready on port (\d+)/);
      if(match){backendPort=Number(match[1]);clearTimeout(timer);resolve()}});
    child.on("exit",()=>{clearTimeout(timer);reject(new Error("cloud exited before ready"))});
  });
  function get(path,headers={}) {
    return new Promise((resolve,reject)=>{
      httpsGet(origin+path,{ca:cert,headers},res=>{let body="";res.on("data",c=>body+=c);
        res.on("end",()=>resolve({status:res.statusCode,body,headers:res.headers}))}).on("error",reject);
    });
  }
  const config=await get("/local-config",{"X-Forwarded-Proto":"http","X-Forwarded-Host":"evil.test"});
  assert.equal(config.status,200);
  assert.deepEqual(JSON.parse(config.body),{origins:[origin],mode:"cloud"});
  assert.match(config.headers["strict-transport-security"],/max-age/);
  assert.equal((await get("/studio.html")).status,200);
  assert.equal((await get("/healthz")).body,"ok");
  assert.equal((await get("/",{Host:"127.0.0.1:1"})).status,421);
  const qr="/invite.svg?"+new URLSearchParams({base:origin,group:"B"});
  assert.equal((await get(qr)).status,400);
  assert.equal((await get(qr+"&code=wrong")).status,400);
  assert.match((await get(qr+"&code="+code)).body,/<svg/);
  assert.ok(!log.includes(key) && !log.includes(code));
  const wsUrl=origin.replace("https:","wss:")+"/live";
  const invalidOrigin=new WebSocket(wsUrl,{ca:cert,origin:"https://evil.test"});
  const denied = new Promise(resolve => invalidOrigin.once("close",resolve));
  await once(invalidOrigin,"error");
  await denied;
  async function connect(role,id,group,opts={}) {
    const ws=new WebSocket(wsUrl,{ca:cert,...(opts.native?{}:{origin}),...opts.options});
    ws.on("error",()=>{});
    t.after(()=>ws.terminate());await once(ws,"open");
    const stateWait=()=>new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("state timeout"))},4000);
      function listener(raw){const msg=JSON.parse(raw);if(msg.type!=="state")return;clearTimeout(timer);ws.off("message",listener);resolve(msg)}
      ws.on("message",listener);
    });
    const send=value=>ws.send(JSON.stringify(value));
    const initial=opts.reject ? once(ws,"close") : stateWait();
    send({type:"join",role,id,group,key:opts.badKey??(role==="studio"?key:""),code});
    if(opts.reject)return (await initial)[0];
    await initial;
    function wait(predicate){return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("state timeout"))},4000);
      function listener(raw){const s=JSON.parse(raw);if(s.type!=="state"||!predicate(s))return;clearTimeout(timer);ws.off("message",listener);resolve(s)}
      ws.on("message",listener);
    })}
    return {ws,send,wait};
  }
  assert.equal(await connect("studio","wrong-key","A",{reject:true,badKey:code}),4003);
  const a=await connect("audience","cloud-guest-a","A");
  const b=await connect("audience","cloud-guest-b","B",{native:true});
  assert.equal(await connect("audience","cloud-guest-c","C",{reject:true}),1013);
  // Reserve a Studio slot even when audience capacity is reached.
  const host=await connect("studio","cloud-host-1","A");
  const beat=setInterval(()=>{if(host.ws.readyState===1)host.send({type:"ping"})},250);
  t.after(()=>clearInterval(beat));
  const program={version:1,name:"TLS rehearsal",durationMs:6000,cues:[
    {startMs:0,durationMs:6000,target:"all",effect:"gradient",color:"#6431de",secondary:"#34aabd",level:.4}]};
  a.send({type:"play",program});
  assert.equal((await a.wait(s=>s.online)).mode,"idle");
  const loop=[a.wait(s=>s.mode==="auto"),b.wait(s=>s.mode==="auto")];
  host.send({type:"play",program});
  const [aa,bb]=await Promise.all(loop);
  assert.equal(aa.frames[0].at,bb.frames[0].at);
  assert.ok(aa.frames[0].at-aa.serverAt>=700);
  b.ws.close();await once(b.ws,"close");
  const again=await connect("audience","cloud-guest-b","B",{native:true});
  assert.equal((await again.wait(s=>s.mode==="auto")).frames[0].at,bb.frames[0].at);
  const blackout=again.wait(s=>s.mode==="blackout");
  host.send({type:"blackout"});
  assert.deepEqual((await blackout).frames,[]);
  const hostLoss=a.wait(s=>!s.online&&s.mode==="blackout");
  host.ws.close();
  assert.deepEqual((await hostLoss).frames,[]);
});
