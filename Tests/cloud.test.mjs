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
  assert.equal(runtimeConfig(["--cloud"],env).metricsIntervalMs,10000);
  for (const bad of ["0","999","60001","NaN","1000.5"]) {
    assert.throws(()=>runtimeConfig(["--cloud"],{...env,LIGHTSYNC_METRICS_INTERVAL_MS:bad}));
  }
});

async function cloudFixture(t, {key, code, capacity = 2}) {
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
  const fixtureEnv={...process.env,LIGHTSYNC_PUBLIC_ORIGIN:origin,LIGHTSYNC_STUDIO_KEY:key,
    LIGHTSYNC_EVENT_CODE:code,LIGHTSYNC_MAX_AUDIENCE:String(capacity),LIGHTSYNC_METRICS_INTERVAL_MS:"1000"};
  // The same TLS/WSS integration tests can exercise a real packaged image.
  // Only synthetic timestamps, keys and codes are passed to an isolated container.
  const image=process.env.LIGHTSYNC_TEST_CONTAINER_IMAGE;
  let readLog;
  if(image){
    const name="lightsync-ci-"+randomBytes(8).toString("hex");
    const env={...fixtureEnv,PORT:"8787",LIGHTSYNC_BIND_HOST:"0.0.0.0"};
    const docker=(...args)=>execFileSync("docker",args,{encoding:"utf8",env,timeout:15000,stdio:["ignore","pipe","pipe"]});
    t.after(()=>{try{docker("rm","-f",name)}catch{}});
    docker("run","--detach","--rm","--name",name,"--publish","127.0.0.1::8787",
      "--cap-drop","ALL","--security-opt","no-new-privileges",
      ...["PORT","LIGHTSYNC_BIND_HOST","LIGHTSYNC_PUBLIC_ORIGIN","LIGHTSYNC_STUDIO_KEY",
        "LIGHTSYNC_EVENT_CODE","LIGHTSYNC_MAX_AUDIENCE","LIGHTSYNC_METRICS_INTERVAL_MS"].flatMap(k=>["--env",k]),image);
    const published=docker("port",name,"8787/tcp").trim().match(/^127\.0\.0\.1:(\d+)$/);
    assert.ok(published,"container must publish only on loopback");
    backendPort=Number(published[1]);
    assert.notEqual(docker("exec",name,"id","-u").trim(),"0","container must be non-root");
    readLog=()=>docker("logs",name);
    const deadline=Date.now()+8000;
    while(!readLog().includes("listener ready on port 8787")){
      if(Date.now()>deadline)throw new Error("container listener did not start");
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }else{
    const child=spawn(process.execPath,["Server/main.ts","--cloud"],{
      cwd:new URL("../",import.meta.url),env:{...fixtureEnv,PORT:"0",LIGHTSYNC_BIND_HOST:"127.0.0.1"},
      stdio:["ignore","pipe","pipe"]});
    t.after(()=>child.kill());
    let log="";
    readLog=()=>log;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("cloud process did not start")),5000);
      child.stdout.on("data",chunk=>{log+=chunk;const match=log.match(/listener ready on port (\d+)/);
        if(match){backendPort=Number(match[1]);clearTimeout(timer);resolve()}});
      child.on("exit",()=>{clearTimeout(timer);reject(new Error("cloud exited before ready"))});
    });
  }
  function get(path,headers={}) {
    return new Promise((resolve,reject)=>{
      httpsGet(origin+path,{ca:cert,headers},res=>{let body="";res.on("data",c=>body+=c);
        res.on("end",()=>resolve({status:res.statusCode,body,headers:res.headers}))}).on("error",reject);
    });
  }
  const wsUrl=origin.replace("https:","wss:")+"/live";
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
    send({type:"join",role,id,group,key:opts.badKey??(role==="studio"?key:""),code:opts.badCode??code});
    if(opts.reject)return (await initial)[0];
    const first=await initial;
    function wait(predicate){return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.off("message",listener);reject(new Error("state timeout"))},4000);
      function listener(raw){const s=JSON.parse(raw);if(s.type!=="state"||!predicate(s))return;clearTimeout(timer);ws.off("message",listener);resolve(s)}
      ws.on("message",listener);
    })}
    return {ws,send,wait,first};
  }
  async function metrics(predicate) {
    const deadline=Date.now()+5000;
    while(Date.now()<deadline){
      const snapshots=readLog().split("\n").filter(line=>line.startsWith('{"type":"lightsync.cloud.metrics"'));
      for(const line of snapshots){
        const strings=JSON.stringify(JSON.parse(line),(_,value)=>typeof value==="number"?undefined:value);
        assert.ok(!strings.includes(key) && !strings.includes(code) && !strings.includes(origin), "metrics must not contain credentials or origin");
        assert.ok(!line.includes("127.0.0.1") && !line.includes("https://"), "metrics must not contain addresses");
        const snapshot=JSON.parse(line);
        assert.ok(snapshot.intervalMs >= 1 && snapshot.cpuPercent >= 0 && snapshot.rssBytes > 0 && snapshot.heapUsedBytes > 0);
      }
      const latest=snapshots.length ? JSON.parse(snapshots.at(-1)) : null;
      if(latest && predicate(latest))return latest;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error("aggregate metrics timeout");
  }
  return {origin,cert,wsUrl,get,connect,log:readLog,metrics};
}

test("real HTTPS and WSS reverse proxy: private origin/credentials, guest cap, schedule, reconnect and fail-dark", {timeout:20000}, async t => {
  const {origin,cert,wsUrl,get,connect,log}=await cloudFixture(t,{key,code});
  const config=await get("/local-config",{"X-Forwarded-Proto":"http","X-Forwarded-Host":"evil.test"});
  assert.equal(config.status,200);
  assert.deepEqual(JSON.parse(config.body),{origins:[origin],mode:"cloud"});
  assert.match(config.headers["strict-transport-security"],/max-age/);
  assert.equal((await get("/studio.html")).status,200);
  const retryScript=await get("/reconnect.js");
  assert.equal(retryScript.status,200);
  assert.match(retryScript.body,/class AudienceReconnect/);
  assert.equal((await get("/healthz")).body,"ok");
  assert.equal((await get("/",{Host:"127.0.0.1:1"})).status,421);
  const qr="/invite.svg?"+new URLSearchParams({base:origin,group:"B"});
  assert.equal((await get(qr)).status,400);
  assert.equal((await get(qr+"&code=wrong")).status,400);
  assert.match((await get(qr+"&code="+code)).body,/<svg/);
  assert.ok(!log().includes(key) && !log().includes(code));
  const invalidOrigin=new WebSocket(wsUrl,{ca:cert,origin:"https://evil.test"});
  const denied = new Promise(resolve => invalidOrigin.once("close",resolve));
  await once(invalidOrigin,"error");
  await denied;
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


test("separate cloud events reject cross-event credentials and isolate live state, capacity and blackout", {timeout:20000}, async t => {
  const otherKey=randomBytes(32).toString("base64url"), otherCode="942681";
  const [a,b]=await Promise.all([
    cloudFixture(t,{key,code,capacity:1}),
    cloudFixture(t,{key:otherKey,code:otherCode,capacity:2})
  ]);
  assert.notEqual(a.origin,b.origin);
  // Each public origin exposes only its own join URL; QR API does not reveal another event.
  for (const [here,there,ownCode,foreignCode] of [[a,b,code,otherCode],[b,a,otherCode,code]]) {
    assert.deepEqual(JSON.parse((await here.get("/local-config")).body).origins,[here.origin]);
    assert.equal((await here.get("/",{Host:new URL(there.origin).host})).status,421);
    assert.equal((await here.get("/invite.svg?"+new URLSearchParams({base:there.origin,code:ownCode}))).status,400);
    assert.equal((await here.get("/invite.svg?"+new URLSearchParams({base:here.origin,code:foreignCode}))).status,400);
    const wrongOrigin=new WebSocket(here.wsUrl,{ca:here.cert,origin:there.origin});
    const closed=once(wrongOrigin,"close").catch(()=>undefined);
    await once(wrongOrigin,"error"); await closed;
  }
  assert.equal(await a.connect("studio","cross-studio","A",{reject:true,badKey:otherKey}),4003);
  assert.equal(await b.connect("studio","cross-studio","A",{reject:true,badKey:key}),4003);
  assert.equal(await a.connect("audience","cross-guest","A",{reject:true,badCode:otherCode}),4003);
  assert.equal(await b.connect("audience","cross-guest","A",{reject:true,badCode:code,native:true}),4003);

  // The same device ID can join separate events without sharing membership or state.
  const guestA=await a.connect("audience","same-device","A");
  const guestB=await b.connect("audience","same-device","B");
  const guestB2=await b.connect("audience","second-device","C",{native:true});
  assert.equal(await a.connect("audience","extra-device","C",{reject:true}),1013);
  const hostA=await a.connect("studio","same-studio","A");
  const hostB=await b.connect("studio","same-studio","A");
  const heartbeat=setInterval(()=>{for(const h of [hostA,hostB])if(h.ws.readyState===1)h.send({type:"ping"})},250);
  t.after(()=>clearInterval(heartbeat));
  assert.equal(hostA.first.connected,1);
  assert.equal(hostB.first.connected,2);
  const stateA=guestA.wait(s=>s.mode==="manual"), stateB=guestB.wait(s=>s.mode==="manual");
  hostA.send({type:"manual",color:"#aabbcc",level:.4});
  hostB.send({type:"manual",color:"#334455",level:.6});
  assert.equal((await stateA).frames[0].color,"#aabbcc");
  assert.equal((await stateB).frames[0].color,"#334455");
  const darkA=guestA.wait(s=>s.mode==="blackout");
  hostA.send({type:"blackout"});
  assert.deepEqual((await darkA).frames,[]);
  const afterB=await guestB2.wait(s=>s.online);
  assert.equal(afterB.mode,"manual");
  assert.equal(afterB.frames[0].color,"#334455");
  const disconnectedA=guestA.wait(s=>!s.online);
  hostA.ws.close();
  assert.deepEqual((await disconnectedA).frames,[]);
  const unaffectedB=await guestB.wait(s=>s.online);
  assert.equal(unaffectedB.mode,"manual");
  assert.equal(unaffectedB.frames[0].color,"#334455");
  assert.ok(!a.log().includes(key)&&!b.log().includes(otherKey));
  const [ma,mb]=await Promise.all([
    a.metrics(m=>m.totals.studioDisconnects===1),
    b.metrics(m=>m.totals.audienceJoins===2)
  ]);
  assert.equal(ma.totals.audienceJoins,1);
  assert.equal(ma.totals.audienceCapacityRejected,1);
  assert.equal(ma.totals.authRejected,2);
  assert.equal(ma.totals.blackouts,1);
  assert.equal(ma.studioOnline,false);
  assert.equal(mb.totals.audienceCapacityRejected,0);
  assert.equal(mb.totals.authRejected,2);
  assert.equal(mb.totals.blackouts,0);
  assert.equal(mb.studioOnline,true);
  assert.equal(mb.audienceSockets,2);
  for(const m of [ma,mb]) {
    assert.ok(!/same-device|same-studio|cross-studio|cross-guest|second-device|extra-device/.test(JSON.stringify(m)));
  }
});


test("cloud rejects excessive non-Studio messages without closing healthy participants or blocking blackout", {timeout:20000}, async t => {
  const c=await cloudFixture(t,{key,code,capacity:2});
  const healthy=await c.connect("audience","healthy-guest","A");
  const noisy=await c.connect("audience","noisy-guest","B");
  const host=await c.connect("studio","normal-studio","A");
  const heart=setInterval(()=>{if(host.ws.readyState===1)host.send({type:"ping"})},250);
  t.after(()=>clearInterval(heart));
  const manual=healthy.wait(s=>s.mode==="manual");
  host.send({type:"manual",color:"#225588",level:.5});
  assert.equal((await manual).frames[0].color,"#225588");
  const closed=once(noisy.ws,"close");
  for(let i=0;i<100;i++) noisy.send({type:"clock",sentAt:i});
  assert.equal((await closed)[0],1008);
  const stillLive=await healthy.wait(s=>s.connected===1);
  assert.equal(stillLive.mode,"manual");
  assert.equal(stillLive.frames[0].color,"#225588");
  const replacement=await c.connect("audience","replacement-guest","B");
  assert.equal(replacement.first.mode,"manual");
  const dark=healthy.wait(s=>s.mode==="blackout");
  host.send({type:"blackout"});
  assert.deepEqual((await dark).frames,[]);
  replacement.ws.terminate();
  const snapshot=await c.metrics(m=>m.totals.abnormalPeerClosures===1 && m.totals.blackouts===1);
  assert.equal(snapshot.totals.rateRejected,1);
  assert.equal(snapshot.totals.audienceJoins,3);
  assert.equal(snapshot.audienceSockets,1);
  assert.equal(snapshot.mode,"blackout");
  assert.equal(snapshot.studioOnline,true);
  assert.ok(!/healthy-guest|noisy-guest|normal-studio|replacement-guest/.test(JSON.stringify(snapshot)));
  assert.equal((await c.get("/metrics")).status,404);
  assert.equal((await c.get("/healthz")).body,"ok");
  clearInterval(heart);
  const offline=await healthy.wait(s=>!s.online);
  assert.deepEqual(offline.frames,[]);
  const timedOut=await c.metrics(m=>m.totals.studioTimeouts===1);
  assert.equal(timedOut.studioOnline,false);
  const newHost=await c.connect("studio","returning-host","A");
  assert.equal(newHost.first.mode,"blackout");
  assert.deepEqual(newHost.first.frames,[]);
});
