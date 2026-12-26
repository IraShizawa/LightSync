// Exercise only the isolated local test server; never points at a deployed show.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { platform, arch } from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";

function integer(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} through ${max}`);
  }
  return value;
}
const audienceCount = integer("LIGHTSYNC_CLIENTS", 120, 100, 1000);
const durationS = integer("LIGHTSYNC_DURATION_SECONDS", 15, 5, 7200);
const timeoutMs = 6000;
const scheduled = process.env.LIGHTSYNC_MODE === "scheduled";
const cwd = new URL("../", import.meta.url);
const git = args => {
  try { return execFileSync("git", args, { cwd, encoding:"utf8", stdio:["ignore","pipe","ignore"] }).trim(); }
  catch { return null; }
};
const revision = git(["rev-parse", "HEAD"]);
const trackedStatus = git(["status","--porcelain","--untracked-files=no"]);
const dirty = trackedStatus === null ? null : trackedStatus !== "";
const startedAt = new Date().toISOString();

async function until(test, label) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const result = test();
    if (result) return result;
    await sleep(10);
  }
  throw new Error(`Timed out: ${label}`);
}

const server = spawn(process.execPath, ["Server/main.ts"], {
  cwd: new URL("../", import.meta.url),
  env: { ...process.env, PORT: "0" },
  stdio: ["ignore", "pipe", "inherit"],
});
const peers = new Set();
let beat;
let studio;
let startup = "";
let launchError;
const samples = [];
const durations = {};
server.on("error", error => { launchError = error; });
server.stdout.setEncoding("utf8");
server.stdout.on("data", chunk => { startup = (startup + chunk).slice(-16000); });

function connect(address, join) {
  const ws = new WebSocket(address, { handshakeTimeout: timeoutMs });
  peers.add(ws);
  const peer = { ws, latest: null, sample: null, error: null };
  ws.on("open", () => ws.send(JSON.stringify({ type: "join", ...join })));
  ws.on("error", error => { peer.error = error; });
  ws.on("close", () => peers.delete(ws));
  ws.on("message", raw => {
    const at = performance.now();
    let state;
    try { state = JSON.parse(raw); } catch (error) { peer.error = error; return; }
    if (state.type !== "state") return;
    peer.latest = state;
    if (peer.sample?.predicate(state) && peer.sample.receivedAt === null) {
      peer.sample.receivedAt = at;
    }
  });
  return peer;
}

function percentile(items, p) {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
}

async function measure(audience, label, predicate, trigger) {
  for (const peer of audience) peer.sample = { predicate, receivedAt: null };
  const sentAt = performance.now();
  trigger();
  await until(() => audience.every(peer => {
    if (peer.error) throw peer.error;
    assert.equal(peer.ws.readyState, WebSocket.OPEN, "audience unexpectedly disconnected during cue");
    return peer.sample.receivedAt !== null;
  }), `${label} received by all ${audience.length} audience clients`);
  const receives = audience.map(peer => peer.sample.receivedAt);
  const offsets = receives.map(at => at - sentAt);
  samples.push({
    label, clientCount: audience.length,
    commandToReceiptP50Ms: percentile(offsets, 0.5),
    commandToReceiptP95Ms: percentile(offsets, 0.95),
    commandToReceiptP99Ms: percentile(offsets, 0.99),
    commandToReceiptMaxMs: percentile(offsets, 1),
    arrivalSpreadMs: Number((Math.max(...receives) - Math.min(...receives)).toFixed(3)),
  });
  for (const peer of audience) peer.sample = null;
}

try {
  const details = await until(() => {
    if (launchError) throw launchError;
    if (server.exitCode !== null) throw new Error(`Local server exited with ${server.exitCode}`);
    const port = startup.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    const key = startup.match(/Studioキー（主催者専用）: (\S+)/)?.[1];
    const code = startup.match(/イベントコード（観客用・6桁）: (\d{6})\b/)?.[1];
    return port && key && code && { port, key, code };
  }, "server startup guide");
  const address = `ws://127.0.0.1:${details.port}/live`;
  studio = connect(address, { role: "studio", id: "load-studio", key: details.key });
  await until(() => studio.latest?.online, "Studio connected");
  const send = command => studio.ws.send(JSON.stringify(command));
  beat = setInterval(() => {
    if (studio.ws.readyState === WebSocket.OPEN) send({ type: "ping" });
  }, 250);

  const audience = [];
  const joinStarted = performance.now();
  const guest = i => connect(address, { role: "audience", id: `load-guest-${i}`, code: details.code, group: ["A","B","C"][i % 3] });
  for (let i = 0; i < audienceCount; i++) audience.push(guest(i));
  const allConnected = () => audience.every(peer => {
    if (peer.error) throw peer.error;
    return peer.ws.readyState === WebSocket.OPEN && peer.latest?.connected === audienceCount && peer.latest?.online;
  });
  await until(allConnected, "full audience registered and aware of audience count");
  durations.fullAudienceReadyMs = Number((performance.now() - joinStarted).toFixed(3));

  let color = "purple";
  const exerciseStarted = performance.now();
  let nextProgress = 60_000;
  function recordProgress(sequence) {
    const elapsed = performance.now() - exerciseStarted;
    if (elapsed < nextProgress) return;
    nextProgress += 60_000;
    console.error(JSON.stringify({
      kind: "checkpoint", status: "incomplete", elapsedMs: Math.round(elapsed), audienceCount,
      testedCues: sequence + 1, worstArrivalSpreadMs: percentile(samples.map(s => s.arrivalSpreadMs), 1),
    }));
  }
  for (let sequence = 0; performance.now() - exerciseStarted < durationS * 1000; sequence++) {
    assert.ok(allConnected(), "every audience socket must still be online");
    const hex = color === "purple" ? "#9d83eb" : "#58b9a9";
    const matches = state => state.online && (scheduled ? state.mode === "auto" && state.frames?.some(frame => frame.color === hex) : state.light === color);
    const program = { version:1, durationMs:4000, cues: [
      { startMs:0, durationMs:4000, effect: sequence % 2 ? "gradient" : "wave", level:.5, color:hex, secondary:"#2d2850", target:"all" }
    ] };
    await measure(audience, `cue-${sequence + 1}-${color}`, matches,
      () => send(scheduled ? { type:"play", program } : { type:"cue", color }));
    if (scheduled) {
      const frames = audience.map(peer => peer.latest.frames[0]);
      assert.equal(new Set(frames.map(frame => frame.at)).size, 1, "all recipients must have the same scheduled epoch");
      assert.ok(frames.every((frame, index) => frame.at >= audience[index].latest.serverAt - 1000), "scheduled epoch cannot be stale");
    }
    if (sequence === 0 || (scheduled && sequence % 60 === 0)) {
      const index = sequence % audienceCount;
      const old = audience[index].ws;
      old.close();
      await until(() => old.readyState === WebSocket.CLOSED, "audience socket closed");
      await until(() => studio.latest?.connected === audienceCount - 1, "audience departure counted");
      const reconnectStarted = performance.now();
      audience[index] = guest(index);
      await until(() => allConnected() && matches(audience[index].latest), "rejoin restores active color");
      durations.audienceRejoinMs = Number((performance.now() - reconnectStarted).toFixed(3));
    }
    recordProgress(sequence);
    color = color === "purple" ? "mint" : "purple";
    await sleep(scheduled ? 1850 : 1300);
  }
  durations.cueExerciseMs = Number((performance.now() - exerciseStarted).toFixed(3));
  await measure(audience, "manual-blackout", state => state.online && state.mode === "idle" && state.light === "off" && state.frames?.length === 0, () => send({type: "stop"}));
  await sleep(1300);
  await measure(audience, "relight-before-timeout", state => state.online && state.light === "purple",
    () => send({type: "cue", color: "purple"}));
  await measure(audience, "blackout-after-disabling-heartbeat", state => !state.online && state.mode === "idle" && state.light === "off" && state.frames?.length === 0,
    () => clearInterval(beat));

  console.log(JSON.stringify({
    scenario: "local-loopback-websocket-simulation", mode: scheduled ? "scheduled" : "legacy",
    revision, dirty, startedAt, completedAt: new Date().toISOString(),
    runtime: { node: process.version, platform: platform(), arch: arch() },
    audienceCount, studioCount: 1, requestedExerciseSeconds: durationS, durations, samples,
    summary: {
      worstCommandToReceiptP95Ms: percentile(samples.slice(0, -1).map(s => s.commandToReceiptP95Ms), 1),
      worstArrivalSpreadMs: percentile(samples.map(s => s.arrivalSpreadMs), 1),
    },
    scope: "One shared monotonic clock, server child process plus one multiplexed Node client process; wire-message receipt only. Not display synchronization, venue Wi-Fi, or independent phone clocks. Heartbeat blackout sample starts when heartbeat sending is disabled, not at its last packet.",
  }, null, 2));
} finally {
  clearInterval(beat);
  for (const ws of peers) ws.terminate();
  server.kill();
}
