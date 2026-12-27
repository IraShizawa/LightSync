import { lightAt } from "./live-engine.js";
import { ShowClock } from "./show-clock.js";
import { AudienceReconnect } from "./reconnect.js";
const el = id => document.getElementById(id);
const colors = { purple: "#9d83eb", mint: "#58b9a9" };
let ws, retry, lease, clockTimer, active = false, state = null, muted = false, code = "";
let received = 0, clock = new ShowClock(), raf = 0, lightView = false;
const reconnect = new AudienceReconnect();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const now = () => Math.round(performance.now());
const room = new URLSearchParams(location.search);
if (["A", "B", "C"].includes(room.get("group"))) el("group").value = room.get("group");
const id = sessionStorage.getItem("lightsync-id") || Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
sessionStorage.setItem("lightsync-id", id);
el("code").value = new URLSearchParams(location.search).get("code") || "";
function renderLamp() {
  const lamp = el("lamp");
  const eligible = !muted && state?.online && state.mode !== "blackout" && !document.hidden && now() - received < 1100;
  const scheduled = eligible && ["auto", "manual"].includes(state.mode) && state.frames?.length;
  let light = eligible && colors[state.light];
  if (scheduled) {
    const at = clock.estimate(now(), state.serverAt, received);
    const frame = at !== null && state.frames.find(cue => at >= cue.at && at < cue.at + cue.durationMs);
    const rgb = frame && lightAt(frame, at - frame.at, state.group, reduced.matches);
    light = rgb?.some(Boolean) ? `rgb(${rgb.join(",")})` : null;
  }
  const level = Number(el("level").value) / 100;
  lamp.classList.toggle("scheduled", Boolean(scheduled));
  lamp.classList.toggle("dark", !light || !level);
  lamp.style.backgroundColor = light && level ? light : lightView ? "#000000" : "#0b0c16";
  lamp.style.opacity = light && level ? level : 1;
  document.body.classList.toggle("lit", Boolean(light && level));
}
function tick() {
  raf = 0;
  renderLamp();
  if (active && !document.hidden && state?.frames?.length) raf = requestAnimationFrame(tick);
}
function setLightView(value) {
  lightView = Boolean(value && active && state?.online && state.mode !== "blackout");
  document.body.classList.toggle("light-view", lightView);
  el("light-view").setAttribute("aria-pressed", String(lightView));
  el("light-view").textContent = lightView ? "操作を表示" : "ライト表示";
  el("light-view").disabled = !active || !state?.online || state.mode === "blackout";
  renderLamp();
}
function render() {
  if (lightView && (!state?.online || state.mode === "blackout")) setLightView(false);
  else el("light-view").disabled = !active || !state?.online || state.mode === "blackout";
  renderLamp();
  if (!raf && state?.frames?.length && !document.hidden) raf = requestAnimationFrame(tick);
  el("mute").textContent = muted ? "点灯への参加を再開" : "自分だけ消灯";
  el("mode").textContent = "LIVE  /  " + code;
  let title = "接続しています", detail = "接続を確認するまで、画面は消灯します。";
  if (state && !state.online) { title = "主催者を待っています"; detail = "主催者が接続すると、色を受け取れるようになります。"; }
  if (state?.online) {
    title = state.light === "off" && state.mode !== "auto" && !state.frames?.length ? "開演を待っています" : "演出に参加中"; detail = "いつでも自分だけ消灯できます。";
  }
  if (state?.mode === "blackout") { title = "演出は停止中です"; detail = "画面は消灯したままです。"; }
  if (muted) detail = "自分の画面は消灯中です。";
  if (el("title").textContent !== title) el("title").textContent = title;
  if (el("detail").textContent !== detail) el("detail").textContent = detail;
}
function dark() {
  clearTimeout(lease); clearInterval(clockTimer); cancelAnimationFrame(raf); raf = 0;
  state = null; clock = new ShowClock(); render();
}
function disconnect() {
  clearTimeout(retry); retry = undefined; reconnect.interrupted();
  if (ws) { const old = ws; ws = null; old.close(); }
  dark();
}
function leave(message) {
  active = false; disconnect(); el("show").hidden = true; el("entry").hidden = false; el("hint").textContent = message;
}
function scheduleRetry() {
  disconnect(); // Discard state and darken immediately, before waiting to reconnect.
  if (active && !document.hidden) retry = setTimeout(connect, reconnect.nextDelay());
}
function connect() {
  if (!active || document.hidden) return;
  disconnect();
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/live");
  ws = socket;
  lease = setTimeout(scheduleRetry, 5000);
  const ping = () => { if (socket === ws && socket.readyState === 1) socket.send(JSON.stringify({ type: "clock", sentAt: now() })); };
  socket.onopen = () => {
    if (socket !== ws) return;
    socket.send(JSON.stringify({ type: "join", role: "audience", code, id, group: el("group").value }));
    ping();
    clockTimer = setInterval(ping, 800);
  };
  socket.onmessage = event => {
    if (socket !== ws || !active || document.hidden) return;
    let next;
    try { next = JSON.parse(event.data); } catch { return; }
    if (next.type === "clock") {
      clock.addSample(next.sentAt, now(), next.serverAt);
      return;
    }
    if (next.type !== "state") return;
    received = now(); reconnect.received(received); state = next; render(); clearTimeout(lease);
    lease = setTimeout(scheduleRetry, 1100);
  };
  socket.onclose = event => {
    if (socket !== ws) return;
    ws = null;
    if (event.code === 4003) { leave("イベントコードを確認してください。"); return; }
    scheduleRetry();
  };
}
el("join").onsubmit = event => {
  event.preventDefault(); code = el("code").value.trim(); active = true; reconnect.reset();
  muted = sessionStorage.getItem("mute-" + code) === "yes";
  el("room").textContent = "EVENT  /  " + code + " · " + el("group").value; el("show").hidden = false; el("entry").hidden = true; connect();
};
el("exit").onclick = () => leave("イベントから退出しました。");
el("mute").onclick = () => {
  muted = !muted; sessionStorage.setItem("mute-" + code, muted ? "yes" : "no"); render();
};
el("level").oninput = render;
el("light-view").onclick = () => setLightView(!lightView);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && lightView) {
    setLightView(false); el("light-view").focus();
  }
});
document.addEventListener("visibilitychange", () => { if (document.hidden) disconnect(); else connect(); });
window.addEventListener("pagehide", disconnect);
window.addEventListener("pageshow", event => { if (event.persisted) connect(); });
