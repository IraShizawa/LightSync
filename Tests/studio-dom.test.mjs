// DOM-only script test. The real Chrome workflow covers layout and actual browser behavior.
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("..", import.meta.url));
const dom = new JSDOM(readFileSync(root + "/Server/public/studio.html", "utf8"), {url:"http://localhost:8787/studio.html", pretendToBeVisual:true});
const win = dom.window;
let now=0, rafId=0, pending=new Map();
for (const [key,value] of Object.entries({document:win.document, window:win, localStorage:win.localStorage, CustomEvent:win.CustomEvent, getComputedStyle:win.getComputedStyle.bind(win), performance:{now:()=>now}, requestAnimationFrame:cb=>{ pending.set(++rafId,cb);return rafId;}, cancelAnimationFrame:id=>pending.delete(id)})) {
  Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
}
await import("../Server/public/studio.js");
const $=id=>document.getElementById(id);
const click=id=>$(id).click();
const set=(id,value)=>{ $(id).value=String(value); $(id).dispatchEvent(new win.Event("change",{bubbles:true})); };
const advance=ms=>{ now+=ms; const callbacks=[...pending.values()];pending.clear();callbacks.forEach(cb=>cb(now)); };
const color=()=>$("preview-A").style.backgroundColor;
const zero="rgb(0, 0, 0)";
click("new-song");click("new-cue");set("effect","gradient");set("cue-length",4);
assert.equal($("replay-summary").textContent,"グラデーション · 4拍 = 2.00秒");
const endpoints=[$("color").value,$("secondary").value];
assert.equal($("color-label").textContent,"始まりの色");
click("replay-cue"); assert.equal(color(), zero);
advance(500); assert.notEqual(color(),zero);
const fastColor=color();
advance(1500);assert.equal(color(),zero);assert.equal(pending.size,0);
set("cue-length",8);assert.deepEqual([$("color").value,$("secondary").value],endpoints);
click("replay-cue");advance(500);assert.notEqual(color(),fastColor);
advance(1600);assert.equal($("replay-cue").textContent,"選んだ演出を停止");
advance(1900);assert.equal(color(),zero);assert.equal(pending.size,0);
click("undo");assert.equal($("cue-length").value,"4");
click("redo");assert.equal($("cue-length").value,"8");
click("replay-cue");advance(500);click("replay-cue");assert.equal(color(),zero);assert.equal(pending.size,0);
set("bpm",100);
for(let i=0;i<4;i++){ click("tap-tempo");if(i<3)advance(500); }
assert.equal($("bpm").value,"100");assert.match($("tap-result").textContent,/約 120 BPM/);
click("tap-apply");assert.equal($("bpm").value,"120");assert.equal($("tap-apply").disabled,true);
click("undo");assert.equal($("bpm").value,"100");
click("tap-tempo");advance(500);click("tap-tempo");click("new-song");assert.equal($("tap-result").textContent,"まだ測っていません。");
console.log("PASS JSDOM 26.1.0, deterministic preview frame progression, 4 vs 8 beats, cancellation, undo/redo, tap tempo, explicit apply and song change reset.");
dom.window.close();
