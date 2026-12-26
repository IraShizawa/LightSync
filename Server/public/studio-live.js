import { currentSelection, songPosition, selectRelativeSong } from "./studio.js";
import { normalizeProgram } from "./live-engine.js";

const $ = id => document.getElementById(id);
let ws, state, tick, lease, origins = [], colorWS = null;
const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
const status = text => { if ($("live-status").textContent !== text) $("live-status").textContent = text; };
const labels = { idle: "待機中", auto: "曲を再生中", manual: "手動操作中", blackout: "緊急消灯中" };
const send = message => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };

function showLink() {
  const origin = $("invite-base").value;
  const group = $("invite-group").value;
  const code = state?.code;
  $("invite-section").hidden = !code || !origin;
  if (!code || !origin) return;
  const link = origin + "/?code=" + code + "&group=" + group;
  if ($("invite-link").getAttribute("href") === link) return;
  $("invite-link").href = link;
  $("invite-link").textContent = link;
  const query = new URLSearchParams({ base: origin, group, code });
  $("invite-img").src = "/invite.svg?" + query;
  $("invite-note").textContent = origin.includes("127.0.0.1")
    ? "このQRは同じコンピュータでのみ利用できます。スマホはLAN用URLを使ってください。"
    : origin.startsWith("https://")
      ? "このQRはインターネット経由（Wi-Fi・4G/5G）で参加するエリア " + group + " 用です。"
      : "このQRは同じWi-Fiで参加するエリア " + group + " 用です。";
}

function render() {
  const connected = Boolean(state);
  $("studio-key").disabled = Boolean(ws);
  $("live-connect").disabled = Boolean(ws);
  $("live-disconnect").disabled = !ws;
  $("live-panel").hidden = !connected;
  $("quick-blackout").hidden = !connected;
  $("quick-live-state").hidden = !connected;
  if (!connected) { colorWS = null; $("invite-section").hidden = true; return; }
  const blackout = state.mode === "blackout";
  $("quick-live-state").textContent = (labels[state.mode] ?? labels.idle) + " · " + state.connected + " 台";
  $("live-state").textContent = (labels[state.mode] ?? labels.idle) + " · 客席 " + state.connected + " 台" +
    (state.sectionCounts ? ` (A ${state.sectionCounts.A} / B ${state.sectionCounts.B} / C ${state.sectionCounts.C})` : "");
  $("live-latency").textContent = Number.isFinite(colorWS) ? `往復 ${Math.round(colorWS)} ms（このStudioのみ）` : "往復時間を計測中";
  $("live-arm").hidden = !blackout;
  $("live-stop").disabled = blackout;
  const wait = Math.max(0, (state.readyAt ?? 0) - state.serverAt);
  const cooling = wait > 0;
  $("live-ready").hidden = blackout || !cooling;
  if (cooling) $("live-ready").textContent = `安全のため色の切替まであと ${(Math.ceil(wait / 100) / 10).toFixed(1)} 秒`;
  $("live-manual").disabled = blackout || cooling;
  $("live-blackout").disabled = blackout;
  $("quick-blackout").disabled = blackout;
  const current = currentSelection();
  const valid = normalizeProgram(current.song);
  const { index, total } = songPosition();
  $("live-previous").disabled = index <= 0;
  $("live-next").disabled = index >= total - 1;
  const active = state.playback;
  $("live-playing").hidden = !active;
  if (active) {
    const offset = state.serverAt - active.startsAt;
    const sec = Math.floor(Math.min(active.durationMs, Math.max(0, offset)) / 1000);
    $("live-playing").textContent = offset < 0
      ? `開始待ち：${active.name || "曲名未設定"}`
      : `再生中：${active.name || "曲名未設定"} · ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  }
  $("live-play").disabled = blackout || cooling || !valid;
  const hint = valid ? `選択中：${index + 1}/${total}曲目 · ${current.eventName} / ${current.song.name}` :
    "曲に重なる演出がなく、各演出が1.6秒以上になるように調整してください。";
  if ($("live-program").textContent !== hint) $("live-program").textContent = hint;
  showLink();
}

function disconnect(reason) {
  clearTimeout(lease); clearInterval(tick);
  const previous = ws; ws = null;
  previous?.close();
  state = null; render(); status(reason);
}

$("live-join").addEventListener("submit", event => {
  event.preventDefault();
  if (ws) return;
  const key = $("studio-key").value.trim();
  $("studio-key").value = "";
  if (!key) { status("主催者専用のStudioキーを入力してください。"); return; }
  const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/live");
  ws = socket;
  render();
  status("接続中…");
  lease = setTimeout(() => disconnect("Studioへの接続がタイムアウトしました。"), 4000);
  socket.onopen = () => {
    if (socket !== ws) return;
    send({ type: "join", role: "studio", key, id });
    tick = setInterval(() => {
      send({ type: "ping" });
      send({ type: "clock", sentAt: Math.round(performance.now()) });
    }, 300);
  };
  socket.onmessage = event => {
    if (socket !== ws) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === "state") {
      if (!state) status("接続済み。まだ配信していません。");
      state = message;
      clearTimeout(lease);
      lease = setTimeout(() => disconnect("通信が途切れました。客席の消灯を確認してから接続し直してください。"), 1100);
      render();
    } else if (message.type === "clock" && Number.isSafeInteger(message.sentAt)) {
      colorWS = Math.max(0, performance.now() - message.sentAt);
    } else if (message.type === "notice") status(message.message);
  };
  socket.onclose = event => {
    if (socket !== ws) return;
    disconnect(event.code === 4003 ? "Studioキーを確認してください。" :
      event.code === 4009 ? "別のStudioが操作中です。" : "接続が切れました。");
  };
});

$("live-previous").onclick = () => selectRelativeSong(-1);
$("live-next").onclick = () => selectRelativeSong(1);
$("live-disconnect").onclick = () => disconnect("Studioを切断しました。");
$("live-play").onclick = () => {
  const { song } = currentSelection();
  if (state?.mode === "blackout" || !normalizeProgram(song)) return;
  status("選択した曲を送信しました。配信状態を確認してください。");
  send({ type: "play", program: song });
};
$("live-manual").onclick = () => {
  status("手動演出を送信しました。配信状態を確認してください。");
  send({ type: "manual", color: $("manual-color").value, level: Number($("manual-level").value) / 100 });
};
$("live-stop").onclick = () => { send({ type: "stop" }); status("停止を送信しました。"); };
$("quick-blackout").onclick = () => $("live-blackout").click();
$("live-blackout").onclick = () => { send({ type: "blackout" }); status("緊急消灯を送信しました。"); };
$("live-arm").onclick = () => { send({ type: "arm" }); status("解除を送信しました。演出は自動で再開しません。"); };
$("invite-base").onchange = $("invite-group").onchange = showLink;
document.addEventListener("lightsync:selection", render);
window.addEventListener("pagehide", () => disconnect("Studioを切断しました。"));
fetch("/local-config").then(response => { if (!response.ok) throw new Error(); return response.json(); }).then(info => {
  origins = [...info.origins].reverse();
  $("invite-base").replaceChildren(...origins.map(origin => new Option(origin, origin)));
  showLink();
}).catch(() => status("参加リンクの設定を読めません。サーバーの接続を確認してください。"));
render();
