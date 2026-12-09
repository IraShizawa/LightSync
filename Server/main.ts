import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { randomBytes, randomInt } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { Show } from "./session.ts";

const code = String(randomInt(100000, 1000000));
const key = randomBytes(12).toString("base64url");
const show = new Show();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 2048 });
type Peer = { role: "studio" | "audience"; id: string };
const peers = new Map<WebSocket, Peer>();
let studio: WebSocket | null = null;
let studioSeen = 0;
const files = new Map([["/", ["index.html", "text/html"]], ["/app.js", ["app.js", "text/javascript"]], ["/style.css", ["style.css", "text/css"]]]);
const server = createServer(async (req, res) => {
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
  const now = Date.now();
  if (studio && now - studioSeen > 1200) {
    const expired = studio;
    studio = null;
    peers.delete(expired);
    show.stop(now);
    expired.close(4000, "studio timeout");
  }
  const connected = new Set([...peers.values()].filter(p => p.role === "audience").map(p => p.id)).size;
  for (const ws of peers.keys()) {
    send(ws, { type: "state", code, light: show.light, connected, online: studio !== null });
  }
}
sockets.on("connection", ws => {
  const authTimer = setTimeout(() => { if (!peers.has(ws)) ws.close(4003, "join timeout"); }, 4000);
  ws.on("error", () => ws.terminate());
  ws.on("close", () => {
    clearTimeout(authTimer);
    peers.delete(ws);
    if (studio === ws) { studio = null; show.stop(Date.now()); }
    broadcast();
  });
  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { ws.close(1007); return; }
    if (!msg || typeof msg !== "object") { ws.close(1007); return; }
    const peer = peers.get(ws);
    const now = Date.now();
    if (!peer) {
      if (msg.type !== "join" || !["studio", "audience"].includes(msg.role) ||
          (msg.role === "studio" ? msg.key !== key : msg.code !== code) ||
          typeof msg.id !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(msg.id)) {
        ws.close(4003, "invalid credentials"); return;
      }
      if (msg.role === "studio" && studio) { ws.close(4009, "studio in use"); return; }
      if (msg.role === "studio") { studio = ws; studioSeen = now; }
      peers.set(ws, { role: msg.role, id: msg.id });
      clearTimeout(authTimer); broadcast(); return;
    }
    if (ws === studio && msg.type === "ping") { studioSeen = now; return; }
    if (ws !== studio) return;
    let accepted = true;
    switch (msg.type) {
      case "stop": show.stop(now); break;
      case "cue": accepted = ["purple", "mint"].includes(msg.color) && show.cue(msg.color, now); break;
      default: return;
    }
    if (!accepted) send(ws, { type: "notice", message: "色の切替直後です。少し待ってください。" });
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
  const localURL = `http://127.0.0.1:${port}`;
  const deviceURLs = hosts.slice(1).map(host => `http://${host}:${port}`);
  console.log("\nLightSync | 接続ガイド");
  console.log("\n1. 主催者（色を送る）: Xcodeで LightSyncStudio を起動");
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
