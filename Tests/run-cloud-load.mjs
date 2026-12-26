// Isolated, verified TLS transport plus deterministic application-message delay.
// Never connects to a deployment; no real phone, network or screen measurements.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer as createHTTPS } from "node:https";
import { connect as netConnect } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir, platform, arch } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { ShowClock } from "../Server/public/show-clock.js";
import { AudienceReconnect } from "../Server/public/reconnect.js";

const count = Number(process.env.LIGHTSYNC_CLIENTS ?? 120);
assert.ok(Number.isInteger(count) && count >= 4 && count <= 160);
const git = args => execFileSync("git", args, {cwd:new URL("../",import.meta.url),encoding:"utf8"}).trim();
const revision=git(["rev-parse","HEAD"]);
const dirty=Boolean(git(["status","--porcelain","--untracked-files=no"]));
const start=new Date().toISOString();
const dir=mkdtempSync(join(tmpdir(),"lightsync-load-tls-"));
const peers=new Set(), pipes=new Set();
let child, beat, tick, proxy;
const stamp=()=>performance.timeOrigin+performance.now();
const rounded=n=>Number(n.toFixed(3));
function stats(values) {
  const s=[...values].sort((a,b)=>a-b);
  assert.ok(s.length);
  return {p50:rounded(s[Math.ceil(s.length*.5)-1]),p95:rounded(s[Math.ceil(s.length*.95)-1]),max:rounded(s.at(-1))};
}
async function until(predicate,label,ms=8000) {
  const end=performance.now()+ms;
  while(performance.now()<end) {
    for(const p of peers) if(p.error) throw p.error;
    if(predicate())return;
    await sleep(10);
  }
  throw Error("Timed out: "+label);
}
try {
  const certPath=join(dir,"cert.pem"), keyPath=join(dir,"key.pem");
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-keyout",keyPath,
    "-out",certPath,"-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
  const cert=readFileSync(certPath);
  let backend;
  proxy=createHTTPS({key:readFileSync(keyPath),cert},(_req,res)=>res.writeHead(404).end());
  proxy.on("upgrade",(req,socket,head)=>{
    const upstream=netConnect(backend,"127.0.0.1");
    pipes.add(socket);pipes.add(upstream);
    const close=()=>{socket.destroy();upstream.destroy();pipes.delete(socket);pipes.delete(upstream)};
    socket.on("error",close);upstream.on("error",close);
    socket.on("close",close);upstream.on("close",close);
    upstream.on("connect",()=>{
      upstream.write(req.method+" "+req.url+" HTTP/1.1\r\n"+req.rawHeaders.reduce((a,h,i)=>a+h+(i%2?"\r\n":": "),"")+"\r\n");
      if(head.length)upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
  });
  proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
  const origin="https://127.0.0.1:"+proxy.address().port,key=randomBytes(32).toString("base64url"),code="783215";
  child=spawn(process.execPath,["Server/main.ts","--cloud"],{cwd:new URL("../",import.meta.url),
    env:{...process.env,PORT:"0",LIGHTSYNC_PUBLIC_ORIGIN:origin,LIGHTSYNC_STUDIO_KEY:key,LIGHTSYNC_EVENT_CODE:code,
      LIGHTSYNC_MAX_AUDIENCE:String(count),LIGHTSYNC_BIND_HOST:"127.0.0.1"},stdio:["ignore","pipe","inherit"]});
  let log="";
  child.stdout.on("data",chunk=>{log+=chunk;backend=Number(log.match(/listener ready on port (\d+)/)?.[1])||undefined});
  await until(()=>backend,"server launch");
  const url=origin.replace("https:","wss:")+"/live";
  // Four one-way profiles in ms; deterministic bounded jitter, ordered delivery.
  // Application-level delay is introduced before send / after verified WSS receive.
  const profiles=[[10,10],[30,30],[70,70],[30,110]];
  function connect(index,host=false) {
    const id=host?"cloud-load-host":"cloud-load-audience-"+index;
    const [up,down]=host?[10,10]:profiles[index%profiles.length];
    const ws=new WebSocket(url,{ca:cert,origin,handshakeTimeout:6000});
    const p={ws,index,up,down,latest:null,received:0,clock:new ShowClock(),samples:0,offset:10000+index*193,
      timers:new Set(),blocked:false,error:null,closed:false,onset:null,receipt:null,blackout:null};
    peers.add(p);
    let serial=0,sendDue=0,receiveDue=0;
    const now=()=>Math.round(performance.now()+p.offset);
    p.now=now;
    function delayed(direction,callback) {
      const ms=direction==="up"?up:down;
      const jitter=host?0:((index*13+serial++*7)%13)-6;
      const due=Math.max(performance.now()+ms+jitter,(direction==="up"?sendDue:receiveDue)+.01);
      if(direction==="up")sendDue=due;else receiveDue=due;
      const timer=setTimeout(()=>{p.timers.delete(timer);if(!p.closed&&!p.blocked)callback()},Math.max(0,due-performance.now()));
      p.timers.add(timer);
    }
    p.send=message=>delayed("up",()=>{if(ws.readyState===1)ws.send(JSON.stringify(message))});
    ws.on("open",()=>p.send({type:"join",role:host?"studio":"audience",id,key:host?key:"",code,group:["A","B","C"][index%3]}));
    ws.on("error",e=>{p.error=e});
    ws.on("close",()=>{p.closed=true;for(const t of p.timers)clearTimeout(t);p.timers.clear();peers.delete(p)});
    ws.on("message",raw=>{
      if(p.blocked)return;
      const m=JSON.parse(raw);
      delayed("down",()=>{
        if(m.type==="clock") {
          if(p.clock.addSample(m.sentAt,now(),m.serverAt))p.samples++;
        } else if(m.type==="state") {
          p.latest=m;p.received=now();
          if(p.expected && m.mode==="auto" && m.frames?.[0]?.color===p.expected && p.receipt===null)p.receipt=stamp();
          if(p.stopExpected && m.mode==="blackout" && p.blackout===null)p.blackout=stamp();
        }
      });
    });
    return p;
  }
  const host=connect(0,true);
  await until(()=>host.latest?.online,"host connected");
  const audience=[];
  beat=setInterval(()=>host.send({type:"ping"}),250);
  const joined=stamp();
  // Pace joins; this is a 120-person entry wave, not an attack/burst benchmark.
  for(let i=0;i<count;i++) {
    audience.push(connect(i));
    if((i+1)%20===0)await sleep(80);
  }
  const online=()=>audience.every(p=>p.latest?.online&&p.latest.connected===count);
  await until(online,"all audience online");
  const ready=stamp()-joined;
  const clockTick=()=>{for(const p of audience)if(p.latest&&p.ws.readyState===1)p.send({type:"clock",sentAt:p.now()})};
  clockTick();let lastProbe=performance.now();
  tick=setInterval(()=>{
    if(performance.now()-lastProbe>=800){clockTick();lastProbe=performance.now()}
    for(const p of audience) {
      const s=p.latest;
      if(!s)continue;
      const local=p.now();
      const estimate=p.clock.estimate(local,s.serverAt,p.received);
      const frame=s.frames?.[0];
      if(p.expected&&s.online&&s.mode==="auto"&&frame?.color===p.expected&&local-p.received<1100&&estimate>=frame.at&&estimate<frame.at+frame.durationMs&&p.onset===null) {
        p.onset=stamp();
      }
      if(p.blocked && local-p.received>=1100 && p.leaseDark===undefined)p.leaseDark=stamp();
    }
  },5);
  await until(()=>audience.every(p=>p.samples>=5),"five clock samples each");
  const results=[];
  const colors=["#7a56dc","#43bca7","#325abc","#cc8866"];
  for(const color of colors) {
    for(const p of audience){p.expected=color;p.receipt=null;p.onset=null}
    const sent=stamp();
    host.send({type:"play",program:{version:1,durationMs:9000,cues:[{startMs:0,durationMs:9000,effect:"gradient",color,secondary:"#223344",level:.4,target:"all"}]}});
    await until(()=>audience.every(p=>p.onset!==null),"all computed cue onsets");
    const ats=audience.map(p=>p.latest.frames[0].at);
    assert.equal(new Set(ats).size,1);
    const receipts=audience.map(p=>p.receipt-sent),onsets=audience.map(p=>p.onset);
    assert.ok(audience.every(p=>p.receipt<ats[0]),"all initial reservations received before target time");
    results.push({color,clients:count,commandToReceiptMs:stats(receipts),
      modeledOnsetSpreadMs:rounded(Math.max(...onsets)-Math.min(...onsets)),
      modeledAbsoluteEpochErrorMs:stats(onsets.map(t=>Math.abs(t-ats[0]))),
      profiles:profiles.map(([up,down],i)=>({up,down,epochErrorMs:stats(audience.filter(p=>p.index%4===i).map(p=>Math.abs(p.onset-ats[0])))})).filter(x=>x.epochErrorMs)});
    await sleep(1900);
  }
  const previous=audience[0];previous.ws.close();await until(()=>previous.closed&&host.latest?.connected===count-1,"guest disconnected");
  const rejoinAt=stamp();audience[0]=connect(0);
  await until(()=>online()&&audience[0].latest.mode==="auto"&&audience[0].latest.frames[0].color===colors.at(-1),"active show restored");
  const rejoin=stamp()-rejoinAt;
  // Simulate one guest's complete message outage; the client's 1100ms freshness rule is modeled below.
  const isolated=audience.at(-1);
  isolated.blocked=true;
  const lossAt=stamp();
  await until(()=>isolated.leaseDark!==undefined,"modeled client lease darkness",2500);
  const lease=isolated.leaseDark-lossAt;
  assert.ok(lease<=1200);
  isolated.ws.terminate();
  await until(()=>isolated.closed,"isolated guest disconnected");
  audience[audience.length-1]=connect(isolated.index);
  await until(online,"isolated guest reconnected");
  for(const p of audience){p.stopExpected=true;p.blackout=null}
  const stopped=stamp();host.send({type:"blackout"});
  await until(()=>audience.every(p=>p.blackout!==null&&p.latest.frames.length===0),"all emergency blackout received");
  const blackout=stats(audience.map(p=>p.blackout-stopped));
  host.ws.close();await until(()=>audience.every(p=>!p.latest.online&&p.latest.mode==="blackout"),"host disconnect stays dark");
  // Simultaneously drop guest sockets after verifying blackout. Use the actual Web policy
  // with evenly spaced deterministic draws to make this local cohort experiment reproducible.
  const cohort=audience.slice();
  cohort.forEach(p=>p.ws.close());
  await until(()=>cohort.every(p=>p.closed),"cohort disconnected");
  const batchStart=stamp(), attemptTimes=[], plannedDelays=[];
  await Promise.all(cohort.map(async (p,i)=>{
    const delay=new AudienceReconnect().nextDelay(i/(count-1));
    plannedDelays.push(delay);
    await sleep(delay);
    attemptTimes.push(stamp()-batchStart);
    audience[i]=connect(p.index);
  }));
  await until(()=>audience.every(p=>p.latest?.connected===count&&!p.latest.online&&p.latest.frames.length===0),
    "all guests rejoined in darkness");
  const cohortRecovery={clients:count,plannedFirstRetryMs:[Math.min(...plannedDelays),Math.max(...plannedDelays)],
    actualAttemptSpanMs:rounded(Math.max(...attemptTimes)-Math.min(...attemptTimes)),
    allRejoinedDarkMs:rounded(stamp()-batchStart)};
  console.log(JSON.stringify({scenario:"local-verified-WSS-with-emulated-application-delay",revision,dirty,start,end:new Date().toISOString(),
    runtime:{node:process.version,platform:platform(),arch:arch()},count,studioCount:1,profiles,jitterMs:6,
    readyMs:rounded(ready),cues:results,rejoinMs:rounded(rejoin),modeledOutageLeaseMs:rounded(lease),emergencyReceiptMs:blackout,cohortRecovery,
    scope:"One host/Node process for virtual clients, separate real local server and verified TLS TCP reverse proxy; delay injected at application message boundaries, not Internet or radio. Clock estimates use actual ShowClock, 5ms timer modeled cue eligibility; not physical screen onset. Outage lease is model only."},null,2));
} finally {
  clearInterval(beat);clearInterval(tick);
  for(const p of peers){for(const timer of p.timers)clearTimeout(timer);p.ws.terminate()}
  for(const socket of pipes)socket.destroy();
  proxy?.close();child?.kill();rmSync(dir,{recursive:true,force:true});
}
