import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { randomBytes, randomInt } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import QRCode from "qrcode";
import { Show } from "./session.ts";

const code = String(randomInt(100000, 1000000));
const key = randomBytes(12).toString("base64url");
const show = new Show();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 96 * 1024 });
const wallStart = Date.now();
const monotonicStart = performance.now();
const time = () => Math.round(wallStart + performance.now() - monotonicStart);
type Peer = { role: "studio" | "audience"; id: string; group: string };
const peers = new Map<WebSocket, Peer>();
let studio: WebSocket | null = null;
let studioSeen = 0;
const files = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "text/javascript"]], ["/style.css", ["style.css", "text/css"]]]);
for (const [name, mime] of [
  ["studio.html", "text/html"], ["studio.css", "text/css"], ["studio.js", "text/javascript"],
  ["show-plan.js", "text/javascript"], ["studio-live.js", "text/javascript"], ["live-engine.js", "text/javascript"], ["show-clock.js", "text/javascript"]
]) files.set("/" + name, [name, mime]);
const origins: string[] = [];
const cache = new Map<string, string>();
const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url ?? "/", "http://localhost"); } catch { res.writeHead(400).end(); return; }
  if (req.method === "GET" && url.pathname === "/local-config") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({ origins }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/invite.svg") {
    const base = url.searchParams.get("base") ?? "";
    const group = url.searchParams.get("group") ?? "A";
    if (!origins.includes(base) || !["A", "B", "C"].includes(group)) { res.writeHead(400).end(); return; }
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
  if (request.url !== "/live" || (request.headers.origin && request.headers.origin !== "http://" + request.headers.host)) { socket.destroy(); return; }
  sockets.handleUpgrade(request, socket, head, ws => sockets.emit("connection", ws));
});

function send(ws: WebSocket, message: object) {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 32768) ws.send(JSON.stringify(message));
}
function broadcast() {
  const now = time();
  if (studio && now - studioSeen > 1200) {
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
  const authTimer = setTimeout(() => { if (!peers.has(ws)) ws.close(4003, "join timeout"); }, 4000);
  ws.on("error", () => ws.terminate());
  ws.on("close", () => {
    clearTimeout(authTimer);
    peers.delete(ws);
    if (studio === ws) { studio = null; show.stop(time()); }
    broadcast();
  });
  ws.on("message", raw => {
    if (raw.length > 2048 && ws !== studio) { ws.close(1009); return; }
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { ws.close(1007); return; }
    if (!msg || typeof msg !== "object") { ws.close(1007); return; }
    const peer = peers.get(ws);
    const now = time();
    if (!peer) {
      if (msg.type !== "join" || !["studio", "audience"].includes(msg.role) ||
          (msg.role === "studio" ? msg.key !== key : msg.code !== code) ||
          typeof msg.id !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(msg.id)) {
        ws.close(4003, "invalid credentials"); return;
      }
      if (msg.role === "studio" && studio) { ws.close(4009, "studio in use"); return; }
      if (msg.role === "studio") { studio = ws; studioSeen = now; }
      peers.set(ws, { role: msg.role, id: msg.id, group: ["A", "B", "C"].includes(msg.group) ? msg.group : "A" });
      clearTimeout(authTimer); broadcast(); return;
    }
    if (ws === studio && msg.type === "ping") { studioSeen = now; return; }
    if (msg.type === "clock" && Number.isSafeInteger(msg.sentAt) && msg.sentAt >= 0) {
      send(ws, { type: "clock", sentAt: msg.sentAt, serverAt: now }); return;
    }
    if (ws !== studio) return;
    let accepted = true;
    switch (msg.type) {
      case "stop": show.stop(now); break;
      case "blackout": show.emergency(now); break;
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
const lan = process.argv.includes("--lan");
server.listen(Number(process.env.PORT || 8787), lan ? "0.0.0.0" : "127.0.0.1", () => {
  const port = server.address().port;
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
