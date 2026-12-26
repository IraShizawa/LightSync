// The actual audience entry script, deterministic timers and fake sockets (not a physical display).
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const dom=new JSDOM(readFileSync(new URL("../Server/public/index.html",import.meta.url),"utf8"),{
  url:"https://example.test/?code=783215",pretendToBeVisual:true
});
const win=dom.window;
let time=0, counter=0, timers=new Map(), sockets=[];
function setTimer(fn,ms){ const id=++counter;timers.set(id,{fn,at:time+ms});return id; }
function advance(ms) {
  const end=time+ms;
  while(true){
    const next=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;
    const [id,t]=next;time=t.at;timers.delete(id);t.fn();
  }
  time=end;
}
class Socket {
  constructor(url){this.url=url;this.readyState=0;sockets.push(this)}
  open(){this.readyState=1;this.onopen?.()}
  send(){}
  close(){this.readyState=3;this.onclose?.({code:1000})}
  fail(code=1006){this.readyState=3;this.onclose?.({code})}
  state(){this.onmessage?.({data:JSON.stringify({type:"state",online:true,light:"purple",mode:"manual",frames:[],serverAt:time,group:"A"})})}
}
for(const [name,value] of Object.entries({
  window:win,document:win.document,location:win.location,sessionStorage:win.sessionStorage,
  matchMedia:()=>({matches:false}),performance:{now:()=>time},WebSocket:Socket,
  setTimeout:setTimer,clearTimeout:id=>timers.delete(id),setInterval:()=>++counter,
  clearInterval:()=>{},requestAnimationFrame:()=>++counter,cancelAnimationFrame:()=>{}
})) Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
Math.random=()=>.5;
await import("../Server/public/app.js");
const $=id=>document.getElementById(id), dark=()=>$("lamp").classList.contains("dark");
const join=()=>$("join").dispatchEvent(new win.Event("submit",{cancelable:true}));
join();
assert.equal(sockets.length,1);sockets.at(-1).open();sockets.at(-1).state();
assert.equal(dark(),false);$("light-view").click();
advance(1099);assert.equal(dark(),false);
advance(1);assert.equal(dark(),true);assert.equal($("light-view").getAttribute("aria-pressed"),"false");
advance(799);assert.equal(sockets.length,1);
advance(1);assert.equal(sockets.length,2);
sockets.at(-1).open();sockets.at(-1).state();assert.equal(dark(),false);
sockets.at(-1).fail();assert.equal(dark(),true);
advance(1599);assert.equal(sockets.length,2);advance(1);assert.equal(sockets.length,3);
// A handshake that never completes also times out and remains dark.
advance(5000);assert.equal(dark(),true);advance(3199);assert.equal(sockets.length,3);advance(1);assert.equal(sockets.length,4);
// Stay connected long enough (not just one snapshot) to reset the next retry.
sockets.at(-1).open();sockets.at(-1).state();
for(let i=0;i<6;i++){advance(900);sockets.at(-1).state()}
sockets.at(-1).fail();advance(800);assert.equal(sockets.length,5);
sockets.at(-1).fail(4003);advance(9000);assert.equal(sockets.length,5);assert.equal($("entry").hidden,false);
// Explicit join resets the policy; exit cancels pending reconnect and stale events.
join();assert.equal(sockets.length,6);sockets.at(-1).fail();$("exit").click();
advance(10000);assert.equal(sockets.length,6);assert.equal(dark(),true);
dom.window.close();
console.log("PASS: audience entry script fails dark at the existing 1100ms lease, retries with backoff and cancels on auth failure or exit.");
