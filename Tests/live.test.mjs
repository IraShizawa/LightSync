import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { WebSocket } from "ws";

async function serverFor(t) {
  const child = spawn(process.execPath, ["Server/main.ts"], {
    cwd: new URL("../", import.meta.url), env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let log = "";
  for await (const chunk of child.stdout) {
    log += chunk;
    const address = log.match(/サーバーURL: (http:\/\/127\.0\.0\.1:\d+)（Mac内だけのテスト用）/);
    const key = log.match(/Studioキー（主催者専用）: (\S+)/);
    const code = log.match(/イベントコード（観客用・6桁）: (\d{6})\b/);
    const invite = log.match(/参加リンク: (http:\/\/127\.0\.0\.1:\d+\/\?code=\d{6})/);
    if (address && key && code && invite) {
      return { address: address[1], key: key[1], code: code[1], invite: invite[1] };
    }
  }
  throw new Error("Test server did not start");
}

test("the startup guide provides distinct operator and guest credentials and a working guest link", async t => {
  const server = await serverFor(t);
  const invite = new URL(server.invite);
  assert.equal(invite.origin, server.address);
  assert.deepEqual([...invite.searchParams], [["code", server.code]]);
  assert.notEqual(server.key, server.code);
  const response = await fetch(invite);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /イベントコード（観客用・6桁）/);
});

async function join(t, server, role, id, group) {
  const ws = new WebSocket(server.address.replace("http:", "ws:") + "/live");
  t.after(() => ws.terminate());
  const send = data => ws.send(JSON.stringify(data));
  function wait(predicate) {
    return new Promise((resolve, reject) => {
      function onMessage(raw) {
        const state = JSON.parse(raw);
        if (state.type !== "state" || !predicate(state)) return;
        clearTimeout(timer); ws.off("message", onMessage); resolve(state);
      }
      const timer = setTimeout(() => { ws.off("message", onMessage); reject(new Error("Timed out waiting for state")); }, 3500);
      ws.on("message", onMessage);
    });
  }
  await once(ws, "open");
  const joined = wait(() => true);
  send({ type: "join", role, id, group, code: server.code, key: role === "studio" ? server.key : "" });
  await joined;
  return { ws, send, wait };
}

test("real clients join, light two screens, restore light after reconnect and black out on Studio loss", async t => {
  const server = await serverFor(t);
  assert.equal((await fetch(server.address)).status, 200);
  const studio = await join(t, server, "studio", "operator-01");
  const beat = setInterval(() => { if (studio.ws.readyState === 1) studio.send({type: "ping"}); }, 400);
  t.after(() => clearInterval(beat));
  const a = await join(t, server, "audience", "guest-one");
  const b = await join(t, server, "audience", "guest-two");
  a.send({type:"cue", color:"mint"});
  assert.equal((await b.wait(s => s.connected === 2)).light, "off");
  const lit = [a, b].map(client => client.wait(s => s.light === "purple"));
  studio.send({ type: "cue", color: "purple" });
  await Promise.all(lit);
  const stopped = a.wait(s => s.light === "off");
  studio.send({ type: "stop" });
  await stopped;
  await new Promise(resolve => setTimeout(resolve, 1250));
  studio.send({ type: "cue", color: "mint" });
  await b.wait(s => s.light === "mint");
  a.ws.close(); await once(a.ws, "close");
  const same = await join(t, server, "audience", "guest-one");
  await same.wait(s => s.light === "mint");
  const dark = same.wait(s => !s.online && s.light === "off");
  clearInterval(beat);
  await dark;
});

test("Studio route, LAN QR, elapsed cue snapshots, permissions and latched blackout", async t => {
  const server = await serverFor(t);
  const page = await fetch(server.address + "/studio.html");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /選択中の曲を客席に再生/);
  const clockScript = await fetch(server.address + "/show-clock.js");
  assert.equal(clockScript.status, 200);
  assert.match(await clockScript.text(), /export class ShowClock/);
  const config = await fetch(server.address + "/local-config");
  assert.deepEqual((await config.json()).origins, [server.address]);
  const qr = await fetch(server.address + "/invite.svg?" + new URLSearchParams({base:server.address, group:"B"}));
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get("content-type"), /svg/);
  assert.match(await qr.text(), /<svg/);
  assert.equal((await fetch(server.address + "/invite.svg?base=https://example.org")).status, 400);

  const studio = await join(t, server, "studio", "operator-auto");
  const beat = setInterval(() => { if (studio.ws.readyState === 1) studio.send({type:"ping"}); }, 250);
  t.after(() => clearInterval(beat));
  const a = await join(t, server, "audience", "guest-audio-a", "A");
  const b = await join(t, server, "audience", "guest-audio-b", "B");
  const cue = (target, color) => ({ startMs: 0, durationMs: 4000, effect: "wave", color, secondary:"#111111", level:0.45, target });
  const program = { version:1, durationMs:4000, name:"検証用の曲", cues:[cue("A", "#abcdef"), cue("B", "#ffeecd")] };
  a.send({ type:"play", program });
  assert.equal((await a.wait(() => true)).mode, "idle");
  const clock = once(a.ws, "message");
  a.send({ type:"clock", sentAt:12 });
  const [reply] = await clock;
  assert.equal(JSON.parse(reply).sentAt, 12);

  const stats = [a.wait(s => s.mode === "auto"), b.wait(s => s.mode === "auto")];
  const running = studio.wait(s => s.mode === "auto");
  studio.send({ type:"play", program });
  const [sa, sb] = await Promise.all(stats);
  assert.deepEqual((await running).playback, { name:"検証用の曲", startsAt:sa.frames[0].at, durationMs:4000 });
  assert.equal("playback" in sa, false);
  assert.equal("readyAt" in sa, false);
  assert.ok(sa.frames[0].at - sa.serverAt >= 700);
  assert.equal(sa.frames[0].at, sb.frames[0].at);
  assert.deepEqual(sa.frames.map(x => x.color), ["#abcdef"]);
  assert.deepEqual(sb.frames.map(x => x.color), ["#ffeecd"]);

  await new Promise(resolve => setTimeout(resolve, 850));
  const late = await join(t, server, "audience", "guest-late-b", "B");
  const caughtUp = await late.wait(s => s.mode === "auto");
  assert.ok(caughtUp.frames[0].at < caughtUp.serverAt);
  assert.equal(caughtUp.frames[0].at, sb.frames[0].at);
  const cut = b.wait(s => s.mode === "blackout");
  const hostCut = studio.wait(s => s.mode === "blackout");
  studio.send({ type:"blackout" });
  assert.deepEqual((await cut).frames, []);
  assert.equal((await hostCut).playback, null);
  await new Promise(resolve => setTimeout(resolve, 1650));
  studio.send({ type:"play", program });
  assert.deepEqual((await b.wait(() => true)).frames, []);
  assert.equal((await b.wait(() => true)).mode, "blackout");

  studio.ws.close();
  await b.wait(s => !s.online && s.mode === "blackout");
  const replacement = await join(t, server, "studio", "operator-new");
  assert.equal((await b.wait(s => s.online)).mode, "blackout");
  const armed = replacement.wait(s => s.mode === "idle");
  replacement.send({ type:"arm" });
  assert.deepEqual((await b.wait(s => s.mode === "idle")).frames, []);
  const ready = await armed;
  assert.ok(ready.readyAt - ready.serverAt >= 1500);
});
