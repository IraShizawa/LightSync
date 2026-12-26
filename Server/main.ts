import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { runtimeConfig, matchesSecret } from "./runtime-config.ts";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode";
import { Show } from "./session.ts";
import { CloudMetrics } from "./cloud-metrics.ts";

const config = runtimeConfig(process.argv.slice(2), process.env);
const code = config.eventCode;
const key = config.studioKey;
const publicHost = config.publicOrigin ? new URL(config.publicOrigin).host : null;
const show = new Show();
const sockets = new WebSocketServer({
  noServer: true, maxPayload: 96 * 1024,
  // A peer that fails to finish a closing handshake must not reserve a cloud slot for 30 seconds.
  ...(config.cloud ? { closeTimeout: 1000 } : {}),
});
const wallStart = Date.now();
const monotonicStart = performance.now();
const time = () => Math.round(wallStart + performance.now() - monotonicStart);
type Peer = { role: "studio" | "audience"; id: string; group: string; lastClock?: number };
const peers = new Map<WebSocket, Peer>();
const metrics = config.cloud ? new CloudMetrics() : null;
let studio: WebSocket | null = null;
let studioSeen = 0;
const files = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "text/javascript"]], ["/style.css", ["style.css", "text/css"]]]);
for (const [name, mime] of [
  ["studio.html", "text/html"], ["studio.css", "text/css"], ["studio.js", "text/javascript"],
  ["show-plan.js", "text/javascript"], ["studio-live.js", "text/javascript"], ["live-engine.js", "text/javascript"], ["show-clock.js", "text/javascript"], ["reconnect.js", "text/javascript"]
]) files.set("/" + name, [name, mime]);
const origins: string[] = [];
const cache = new Map<string, string>();
const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url ?? "/", "http://localhost"); } catch { res.writeHead(400).end(); return; }
  // Health checks expose no show data, including when the proxy probes over HTTP.
  if (req.method === "GET" && url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" }).end("ok");
    return;
  }
  if (config.cloud && req.headers.host !== publicHost) { metrics?.count("httpHostRejected"); res.writeHead(421).end(); return; }
  if (config.cloud) {
    res.setHeader("Strict-Transport-Security", "max-age=86400");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
  if (req.method === "GET" && url.pathname === "/local-config") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ origins, mode: config.cloud ? "cloud" : "lan" }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/invite.svg") {
    const base = url.searchParams.get("base") ?? "";
    const group = url.searchParams.get("group") ?? "A";
    if (!origins.includes(base) || !["A", "B", "C"].includes(group) ||
        (config.cloud && !matchesSecret(url.searchParams.get("code"), code))) { metrics?.count("qrRejected"); res.writeHead(400).end(); return; }
    const invite = base + "/?code=" + code + "&group=" + group;
    try {
      if (!cache.has(invite)) cache.set(invite, await QRCode.toString(invite, { type: "svg", margin: 4, errorCorrectionLevel: "M" }));
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; sandbox" }).end(cache.get(invite));
    } catch { res.writeHead(500).end(); }
    return;
  }
  const file = files.get((req.url ?? "").split("?")[0]);
  if (!file || req.method !== "GET") { res.writeHead(404).end(); return; }
  try {
    const data = await readFile(new URL("public/" + file[0], import.meta.url));
    res.writeHead(200, { "Content-Type": file[1] + "; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" }).end(data);
  } catch { res.writeHead(500).end(); }
});
server.on("upgrade", (request, socket, head) => {
  // The configured public origin, never untrusted X-Forwarded-* headers, is the browser trust boundary.
  // Native iOS has no Origin header; it still has to authenticate with the event or Studio key.
  const allowedOrigin = config.publicOrigin ?? "http://" + request.headers.host;
  if (request.url !== "/live" || (config.cloud && request.headers.host !== publicHost) ||
      (request.headers.origin !== undefined && request.headers.origin !== allowedOrigin)) { metrics?.count("upgradeRejected"); socket.destroy(); return; }
  if (config.cloud && (sockets.clients.size - peers.size >= config.maxPending ||
      sockets.clients.size >= config.maxAudience + config.maxPending + 1)) {
    metrics?.count("upgradeCapacityRejected");
    socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"); return;
  }
  sockets.handleUpgrade(request, socket, head, ws => sockets.emit("connection", ws));
});

function send(ws: WebSocket, message: object) {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 32768) ws.send(JSON.stringify(message));
}
function broadcast() {
  const now = time();
  if (studio && now - studioSeen > 1200) {
    metrics?.count("studioTimeouts");
    const expired = studio;
    studio = null;
    peers.delete(expired);
    show.stop(now);
    expired.close(4000, "studio timeout");
  }
  show.settle(now);
  const connected = new Set([...peers.values()].filter(p => p.role === "audience").map(p => p.id)).size;
  const audiences = [...peers.values()].filter(p => p.role === "audience");
  const sectionCounts = Object.fromEntries(["A", "B", "C"].map(group =>
    [group, new Set(audiences.filter(p => p.group === group).map(p => p.id)).size]));
  const frames = new Map(["A", "B", "C"].map(group => [group, show.frames(group, now)]));
  for (const [ws, peer] of peers) {
    send(ws, { type: "state", code, light: show.light, mode: show.mode, serverAt: now,
      connected, online: studio !== null, group: peer.group, frames: frames.get(peer.group),
      ...(peer.role === "studio" ? { sectionCounts, playback: show.playback(), readyAt: show.readyAt() } : {}) });
  }
}
sockets.on("connection", ws => {
  // Per-connection budget for untrusted messages, before parsing JSON. Normal audience clock
  // traffic is well below this; authenticated Studio's emergency commands are not rate blocked.
  const burst = 32, refillPerMs = 20 / 1000;
  let tokens = burst, lastRefill = performance.now();
  const authTimer = setTimeout(() => { if (!peers.has(ws) && ws.readyState === WebSocket.OPEN) { metrics?.count("authTimeouts"); ws.close(4003, "join timeout"); } }, 4000);
  ws.on("error", () => ws.terminate());
  ws.on("close", closeCode => {
    clearTimeout(authTimer);
    const hadPeer = peers.delete(ws);
    if (hadPeer && closeCode === 1006) metrics?.count("abnormalPeerClosures");
    if (studio === ws) { metrics?.count("studioDisconnects"); studio = null; show.stop(time()); }
    if (hadPeer) broadcast();
  });
  ws.on("message", raw => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (config.cloud && ws !== studio) {
      const now = performance.now();
      tokens = Math.min(burst, tokens + (now - lastRefill) * refillPerMs);
      lastRefill = now;
      if (tokens < 1) { metrics?.count("rateRejected"); ws.close(1008, "message rate"); return; }
      tokens -= 1;
    }
    if (raw.length > 2048 && ws !== studio) { metrics?.count("invalidMessages"); ws.close(1009); return; }
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { metrics?.count("invalidMessages"); ws.close(1007); return; }
    if (!msg || typeof msg !== "object") { metrics?.count("invalidMessages"); ws.close(1007); return; }
    const peer = peers.get(ws);
    const now = time();
    if (!peer) {
      if (msg.type !== "join" || !["studio", "audience"].includes(msg.role) ||
          (msg.role === "studio" ? !matchesSecret(msg.key, key) : !matchesSecret(msg.code, code)) ||
          typeof msg.id !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(msg.id)) {
        metrics?.count("authRejected");
        ws.close(4003, "invalid credentials"); return;
      }
      if (msg.role === "audience" && config.cloud &&
          [...peers.values()].filter(p => p.role === "audience").length >= config.maxAudience) {
        metrics?.count("audienceCapacityRejected");
        ws.close(1013, "audience capacity"); return;
      }
      if (msg.role === "studio" && studio) { metrics?.count("studioBusyRejected"); ws.close(4009, "studio in use"); return; }
      if (msg.role === "studio") { studio = ws; studioSeen = now; }
      peers.set(ws, { role: msg.role, id: msg.id, group: ["A", "B", "C"].includes(msg.group) ? msg.group : "A" });
      metrics?.count(msg.role === "studio" ? "studioJoins" : "audienceJoins");
      clearTimeout(authTimer); broadcast(); return;
    }
    if (ws === studio && msg.type === "ping") { studioSeen = now; return; }
    if (msg.type === "clock" && Number.isSafeInteger(msg.sentAt) && msg.sentAt >= 0) {
      if (!config.cloud || now - (peer.lastClock ?? -Infinity) >= 100) {
        peer.lastClock = now;
        send(ws, { type: "clock", sentAt: msg.sentAt, serverAt: now });
      }
      return;
    }
    if (ws !== studio) return;
    let accepted = true;
    switch (msg.type) {
      case "stop": show.stop(now); break;
      case "blackout": metrics?.count("blackouts"); show.emergency(now); break;
      case "arm": show.arm(now); break;
      case "manual": accepted = show.manual(msg.color, msg.level, now); break;
      case "play": accepted = show.play(msg.program, now); break;
      case "cue": accepted = ["purple", "mint"].includes(msg.color) && show.cue(msg.color, now); break;
      default: return;
    }
    if (!accepted) send(ws, { type: "notice", message: "演出を開始できません。緊急消灯、切替間隔（1.6秒）、重なりや短すぎるキューを確認してください。" });
    broadcast();
  });
});
setInterval(broadcast, 350).unref();
const lan = config.lan;
server.listen(config.port, config.host, () => {
  const port = server.address().port;
  if (config.publicOrigin) {
    origins.push(config.publicOrigin);
    // Credentials are supplied privately via runtime secrets, never printed to shared cloud logs.
    console.log("LightSync cloud listener ready on port " + port);
    console.log("Studio: " + config.publicOrigin + "/studio.html");
    console.log("Audience: share the authenticated Studio's QR or participation link. Configure Studio key privately.");
    // Keep diagnostics in this process's restricted stdout, never a public HTTP endpoint.
    setInterval(() => {
      const audienceSockets = [...peers.values()].filter(p => p.role === "audience").length;
      console.log(JSON.stringify(metrics!.snapshot({
        audienceSockets, pendingSockets: Math.max(0, sockets.clients.size - peers.size),
        studioOnline: studio !== null, mode: show.mode,
      })));
    }, config.metricsIntervalMs).unref();
    return;
  }
  const hosts = ["127.0.0.1"];
  if (lan) for (const networks of Object.values(networkInterfaces())) {
    for (const address of networks ?? []) if (address.family === "IPv4" && !address.internal) hosts.push(address.address);
  }
  origins.push(...hosts.map(host => `http://${host}:${port}`));
  const localURL = `http://127.0.0.1:${port}`;
  const deviceURLs = hosts.slice(1).map(host => `http://${host}:${port}`);
  console.log("\nLightSync | 接続ガイド");
  console.log(`\n1. 主催者（演出を作る／配信する）: ${localURL}/studio.html`);
  console.log("   iOSで手動の色を送る場合は Xcodeで LightSyncStudio を起動");
  if (!lan) console.log("   別のスマホを接続するには、npm run lan で起動し直してください。");
  else if (deviceURLs.length === 0) console.log("   LANのIPv4アドレスが見つかりません。MacのWi-Fi接続を確認してください。");
  for (const url of deviceURLs) console.log(`   サーバーURL: ${url}（同じWi-Fiの端末用）`);
  console.log(`   サーバーURL: ${localURL}（Mac内だけのテスト用）`);
  console.log(`   Studioキー（主催者専用）: ${key}`);
  console.log("   サーバーURLとStudioキーを入力して「主催者として接続」。キーは観客に共有しないでください。");
  console.log("\n2. 観客（色を受け取る）: Studioの「参加用QR」または参加リンクを開く");
  for (const url of deviceURLs) console.log(`   参加リンク: ${url}/?code=${code}（同じWi-Fiの端末用）`);
  console.log(`   参加リンク: ${localURL}/?code=${code}（Mac内だけのテスト用）`);
  console.log(`   イベントコード（観客用・6桁）: ${code}`);
  console.log("   ブラウザは参加リンクを開くとコードが入力済み。「参加する」を押してください。");
  console.log("   観客用iOSアプリには、上のサーバーURLと6桁のイベントコードを入力します。\n");
});
