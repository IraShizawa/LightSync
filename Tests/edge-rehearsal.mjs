// Optional, real nginx local TLS rehearsal. No deployment and no public listeners.
// LIGHTSYNC_NGINX must point to an installed nginx executable.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { get } from "node:https";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
const bin=process.env.LIGHTSYNC_NGINX;
assert.ok(bin,"Set LIGHTSYNC_NGINX to a real nginx executable");
const dir=mkdtempSync(join(tmpdir(),"lightsync-nginx-"));
const children=[], peers=[], pulses=[];
const root=new URL("../",import.meta.url);
let nginx;
async function until(fn,name,ms=8000) {
  const end=performance.now()+ms;
  while(performance.now()<end) {if(fn())return;await sleep(20)}
  throw new Error("Timed out: "+name);
}
async function freePort() {
  const s=createServer(); s.listen(0,"127.0.0.1");await once(s,"listening");
  const port=s.address().port;await new Promise(resolve=>s.close(resolve));return port;
}
try {
  const certPath=join(dir,"cert.pem"),keyPath=join(dir,"key.pem");
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-keyout",keyPath,
    "-out",certPath,"-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
  const cert=readFileSync(certPath);
  const template=readFileSync(new URL("deploy/nginx/show.conf.example",root),"utf8");
  async function event(name,cap,code) {
    const port=await freePort();
    const origin="https://127.0.0.1:"+port,key=randomBytes(32).toString("base64url");
    const access=join(dir,name+".access"),error=join(dir,name+".error");
    let backend;
    const child=spawn(process.execPath,["Server/main.ts","--cloud"],{cwd:root,
      env:{...process.env,PORT:"0",LIGHTSYNC_PUBLIC_ORIGIN:origin,LIGHTSYNC_STUDIO_KEY:key,LIGHTSYNC_EVENT_CODE:code,
      LIGHTSYNC_MAX_AUDIENCE:"160",LIGHTSYNC_BIND_HOST:"127.0.0.1"},stdio:["ignore","pipe","inherit"]});
    children.push(child);let log="";
    child.stdout.on("data",c=>{log+=c;backend=Number(log.match(/listener ready on port (\d+)/)?.[1])||undefined});
    await until(()=>backend,name+" ready");
    const fields={LISTEN:"127.0.0.1:"+port,SERVER_NAME:"127.0.0.1",CERT:certPath,CERT_KEY:keyPath,
      ACCESS_LOG:access,ERROR_LOG:error,MAX_SOCKETS:String(cap),BACKEND:"127.0.0.1:"+backend};
    const conf=template.replace(/@([A-Z_]+)@/g,(_,k)=>fields[k]);
    assert.ok(!/@[A-Z_]+@/.test(conf));
    return {name,origin,key,code,access,error,conf};
  }
  const a=await event("show-a",200,"783215");
  // Deliberately lower B's connection limit in this test to prove the edge's 429.
  const b=await event("show-b",2,"923516");
  for(const p of ["client","proxy","fastcgi","uwsgi","scgi"])mkdirSync(join(dir,p));
  const common=readFileSync(new URL("deploy/nginx/http-common.conf",root),"utf8");
  const nginxConf=join(dir,"nginx.conf");
  writeFileSync(nginxConf, `daemon off; master_process off; pid ${dir}/nginx.pid; error_log ${dir}/main.error crit;
events { worker_connections 1024; }
http {
  client_body_temp_path ${dir}/client;
  proxy_temp_path ${dir}/proxy;
  fastcgi_temp_path ${dir}/fastcgi;
  uwsgi_temp_path ${dir}/uwsgi;
  scgi_temp_path ${dir}/scgi;
  ${common}
  ${a.conf}
  ${b.conf}
}`);
  execFileSync(bin,["-p",dir+"/","-c",nginxConf,"-t"],{stdio:"inherit"});
  nginx=spawn(bin,["-p",dir+"/","-c",nginxConf],{stdio:"inherit"});
  children.push(nginx);

  const http=(e,path,headers={})=>new Promise((resolve,reject)=>{
    get(e.origin+path,{ca:cert,headers},res=>{let body="";res.on("data",d=>body+=d);res.on("end",()=>resolve({status:res.statusCode,body}))}).on("error",reject);
  });
  for(let attempt=0;;attempt++){
    try {assert.equal((await http(a,"/healthz")).body,"ok");break}
    catch(err){if(attempt>=30)throw err;await sleep(50)}
  }
  assert.equal((await http(a,"/local-config")).status,200);
  assert.equal((await http(b,"/local-config")).status,200);
  assert.equal((await http(a,"/local-config",{Host:new URL(b.origin).host})).status,421);
  const qr="/invite.svg?"+new URLSearchParams({base:a.origin,code:a.code,group:"A"});
  assert.equal((await http(a,qr)).status,200);

  function start(e,role,id) {
    const p={state:null,ws:new WebSocket(e.origin.replace("https:","wss:")+"/live",{ca:cert,origin:e.origin,handshakeTimeout:6000}),error:null};
    peers.push(p);
    p.ws.on("open",()=>p.ws.send(JSON.stringify({type:"join",role,id,group:"A",key:role==="studio"?e.key:"",code:e.code})));
    p.ws.on("message",raw=>{const m=JSON.parse(raw);if(m.type==="state")p.state=m});
    p.ws.on("error",err=>p.error=err);
    return p;
  }
  function send(p,m){p.ws.send(JSON.stringify(m))}
  const studioA=start(a,"studio","edge-studio-a"),studioB=start(b,"studio","edge-studio-b");
  await until(()=>studioA.state?.online&&studioB.state?.online,"both Studio connections");
  pulses.push(setInterval(()=>{for(const p of [studioA,studioB])if(p.ws.readyState===1)send(p,{type:"ping"})},250));
  const b1=start(b,"audience","edge-guest-b");
  await until(()=>b1.state?.online,"B guest");
  const refused = await new Promise((resolve,reject)=>{
    const ws=new WebSocket(b.origin.replace("https:","wss:")+"/live",{ca:cert,origin:b.origin,handshakeTimeout:5000});
    peers.push({ws});ws.on("unexpected-response",(_req,res)=>{res.resume();ws.terminate();resolve(res.statusCode)});
    ws.on("open",()=>{ws.terminate();reject(new Error("B admitted beyond edge cap"))});
    ws.on("error",()=>{});
    setTimeout(()=>reject(new Error("No edge cap response")),6000).unref();
  });
  assert.equal(refused,429);
  // All guests deliberately share one loopback source IP.
  const started=performance.now();
  const guests=Array.from({length:120},(_,i)=>start(a,"audience","edge-guest-"+i));
  await until(()=>guests.every(p=>p.state?.online&&p.state.connected===120),"120 joined behind same IP",12000);
  assert.ok(guests.every(p=>!p.error));
  const readyMs=performance.now()-started;
  send(studioA,{type:"manual",color:"#225588",level:.5});
  send(studioB,{type:"manual",color:"#aabbcc",level:.4});
  await until(()=>guests.every(p=>p.state?.frames?.[0]?.color==="#225588")&&b1.state?.frames?.[0]?.color==="#aabbcc","separate scheduled light");
  send(studioA,{type:"blackout"});
  await until(()=>guests.every(p=>p.state?.mode==="blackout"&&p.state.frames.length===0),"A emergency blackout");
  assert.equal(b1.state.frames[0].color,"#aabbcc");
  // Sequential non-Upgrade /live requests do not reach the 200 connection ceiling.
  // A 429 here demonstrates the handshake request budget, not the socket limit.
  const statuses=[];
  for(let i=0;i<200;i++)statuses.push((await http(a,"/live")).status);
  assert.ok(statuses.includes(429),"Expected handshake budget to reject excess requests");
  assert.ok(statuses.every(s=>s===404||s===429));
  assert.ok(guests.every(p=>p.ws.readyState===1&&p.state.mode==="blackout"));
  assert.equal(b1.state.frames[0].color,"#aabbcc");
  // Normal access logs must not include the QR code or query parameters.
  const log=readFileSync(a.access,"utf8");
  assert.ok(log.includes(" 200 "));
  assert.ok(!log.includes(a.code)&&!log.includes(a.key)&&!log.includes("invite.svg")&&!log.includes("code="));
  console.log(JSON.stringify({nginx:"real local TLS proxy",guests:120,sharedSourceIP:true,readyMs:Number(readyMs.toFixed(3)),
    bLimitStatus:refused,handshakeBudgetRejections:statuses.filter(s=>s===429).length,independentEvents:true,blackoutAOnly:true,accessLogRedacted:true,
    scope:"Local loopback, virtual WebSockets, no real carrier, screen, deployment or DDoS guarantee."},null,2));
} finally {
  for(const timer of pulses)clearInterval(timer);
  for(const p of peers)p.ws.terminate();
  await Promise.all(children.map(async p=>{if(p.exitCode===null&&p.signalCode===null){p.kill();await once(p,"exit").catch(()=>{})}}));
  rmSync(dir,{recursive:true,force:true});
}
