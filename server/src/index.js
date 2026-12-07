// 럼블범블 room relay. One Durable Object per room code; it forwards every message to everyone else in the room
// (like Supabase broadcast with self:false) and keeps a tiny presence list. No game logic and no storage.
// Wire format (JSON text frames):
//   client -> server  {"e":"st","p":{...}}     broadcast event, forwarded as-is to the other sockets
//                     {"t":"track","m":{...}}  presence meta for this socket (role: host/player)
//   server -> client  {"e":...,"p":...}        broadcast from someone else
//                     {"t":"pres","s":{key:[meta],...}}  presence state after every join/leave/track
//                     {"t":"err","m":"..."}    error, the socket is closed after it
import { DurableObject } from "cloudflare:workers";

const ORIGINS = [/^https:\/\/puertpoyo-cell\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const MAX_SOCKETS = 24;      // room max is 12 players; leaves room for host panel + reconnect overlap
const MAX_BYTES = 32 * 1024; // per message
const MAX_RATE = 80;         // messages per socket per second (game sends 10-15)

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/room\/([A-Za-z0-9]{3,12})$/);
    if (url.pathname === "/" || url.pathname === "/health") return new Response("rumble-bumble relay ok");
    if (!m) return new Response("not found", { status: 404 });
    const origin = req.headers.get("Origin") || "";
    if (origin && !ORIGINS.some((r) => r.test(origin))) return new Response("forbidden", { status: 403 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const id = env.ROOM.idFromName(m[1].toUpperCase());
    return env.ROOM.get(id).fetch(req);
  },
};

export class Room extends DurableObject {
  async fetch(req) {
    const url = new URL(req.url);
    const key = (url.searchParams.get("k") || "").slice(0, 40) || crypto.randomUUID();
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response("room full", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ k: key, m: null });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, msg) {
    if (typeof msg !== "string" || msg.length > MAX_BYTES) return;
    // per-socket rate window kept in memory (it resets if the object hibernates, which only happens when idle)
    this.rate = this.rate || new WeakMap();
    const sec = Math.floor(Date.now() / 1000), r = this.rate.get(ws) || { t: sec, n: 0 };
    if (r.t !== sec) { r.t = sec; r.n = 0 }
    r.n++; this.rate.set(ws, r);
    if (r.n > MAX_RATE) return;
    if (msg.charCodeAt(2) === 116 /* {"t" */) {
      let d; try { d = JSON.parse(msg) } catch (e) { return }
      if (d.t === "track") { const a = ws.deserializeAttachment() || {}; a.m = d.m && typeof d.m === "object" ? d.m : {}; ws.serializeAttachment(a); this.pres(); }
      else if (d.t === "ping") ws.send('{"t":"pong"}');
      return;
    }
    for (const o of this.ctx.getWebSockets()) if (o !== ws) try { o.send(msg) } catch (e) {}
  }
  async webSocketClose(ws) { try { ws.close() } catch (e) {} this.pres(ws) }
  async webSocketError(ws) { this.pres(ws) }
  pres(gone) {
    const s = {};
    const all = this.ctx.getWebSockets().filter((o) => o !== gone);
    for (const o of all) { const a = o.deserializeAttachment() || {}; if (a.m) (s[a.k] = s[a.k] || []).push(a.m) }
    const out = JSON.stringify({ t: "pres", s });
    for (const o of all) try { o.send(out) } catch (e) {}
  }
}
