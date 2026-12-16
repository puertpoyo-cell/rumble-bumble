// 럼블범블 room relay. One Durable Object per room code; it forwards every message to everyone else in the room
// (like Supabase broadcast with self:false) and keeps a tiny presence list. No game logic and no storage.
// Also /lb/<board>: global ranking for the 연합 작전 missions (Board, one SQLite Durable Object).
// Also /st: anonymous 대난투/땅따먹기 match log for balance + aggregated win rates (Stats, one SQLite Durable Object, 12/16).
// Wire format (JSON text frames):
//   client -> server  {"e":"st","p":{...}}     broadcast event, forwarded as-is to the other sockets
//                     {"t":"track","m":{...}}  presence meta for this socket (role: host/player)
//   server -> client  {"e":...,"p":...}        broadcast from someone else
//                     {"t":"pres","s":{key:[meta],...}}  presence state after every join/leave/track
//                     {"t":"err","m":"..."}    error, the socket is closed after it
import { DurableObject } from "cloudflare:workers";

// 12/15 app: capacitor://localhost = iOS app, https://localhost = Android app
const ORIGINS = [/^https:\/\/puertpoyo-cell\.github\.io$/, /^capacitor:\/\/localhost$/, /^https:\/\/localhost$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];
const MAX_SOCKETS = 24;      // room max is 12 players; leaves room for host panel + reconnect overlap
const MAX_BYTES = 32 * 1024; // per message
const MAX_RATE = 80;         // messages per socket per second (game sends 10-15)

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/room\/([A-Za-z0-9]{3,12})$/);
    if (url.pathname === "/" || url.pathname === "/health") return new Response("rumble-bumble relay ok");
    const lb = url.pathname.match(/^\/lb\/([a-z0-9]{2,12})$/);
    if (lb) return leaderboard(req, env, lb[1]);
    if (url.pathname === "/st") return matchStats(req, env);
    if (!m) return new Response("not found", { status: 404 });
    const origin = req.headers.get("Origin") || "";
    if (origin && !ORIGINS.some((r) => r.test(origin))) return new Response("forbidden", { status: 403 });
    if (req.headers.get("Upgrade") !== "websocket") return new Response("websocket only", { status: 426 });
    const id = env.ROOM.idFromName(m[1].toUpperCase());
    return env.ROOM.get(id).fetch(req);
  },
};

// ---- global ranking (12/12, 연합 작전) ----------------------------------------------------------------
// GET  /lb/<board>?pid=..&lv=..      -> {top:[{n,s,u,t,l}], me:{rank,s}|null, name, ren}
// 12/16: lv = the player's account level (shown as a badge in the list); kept per player, refreshed on every call
// POST /lb/<board> {pid,n,s,u,t}     -> same, after keeping the player's best score on that board
// POST /lb/<board> {pid,n,rn:1}      -> rename only
// Stores only a random device id (pid), the ranking name, score, ride and play seconds. The name is set at the
// first registration and can be changed any time (Han 12/12; ren counts the changes).
const BOARDS = { def: 300000, atk: 300000, mbear: 300000, mhippo: 300000, mworm: 300000 }; // 12/13 Han "괴수도 랭킹시스템": one board per 괴수 사냥 monster
function cors(req) {
  const o = req.headers.get("Origin") || "";
  return ORIGINS.some((r) => r.test(o)) ? { "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" } : {};
}
async function leaderboard(req, env, board) {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (!BOARDS[board]) return new Response("no board", { status: 404, headers: h });
  if (req.method !== "GET" && req.method !== "POST") return new Response("method", { status: 405, headers: h });
  const stub = env.BOARD.get(env.BOARD.idFromName("global"));
  const r = await stub.fetch(new Request(req.url, { method: req.method, body: req.method === "POST" ? await req.text() : undefined, headers: { "x-ip": req.headers.get("CF-Connecting-IP") || "" } }));
  return new Response(r.body, { status: r.status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
const PID = /^[A-Za-z0-9_-]{16,40}$/;
const cleanName = (n) => String(n || "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 16);
export class Board extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS pl (pid TEXT PRIMARY KEY, n TEXT, ren INTEGER DEFAULT 0)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS sc (b TEXT, pid TEXT, s INTEGER, u TEXT, t INTEGER, ts INTEGER, PRIMARY KEY (b, pid))");
    this.sql.exec("CREATE INDEX IF NOT EXISTS sc_rank ON sc (b, s DESC)");
    try { this.sql.exec("ALTER TABLE pl ADD COLUMN lv INTEGER DEFAULT 0") } catch (e) { } // 12/16 level badge (already there after the first run)
    this.hits = new Map();
  }
  view(b, pid) {
    const top = this.sql.exec("SELECT pl.n AS n, sc.s AS s, sc.u AS u, sc.t AS t, pl.lv AS l FROM sc JOIN pl ON pl.pid = sc.pid WHERE sc.b = ? ORDER BY sc.s DESC, sc.ts ASC LIMIT 50", b).toArray();
    let me = null, name = null, ren = 0;
    if (pid && PID.test(pid)) {
      const p = this.sql.exec("SELECT n, ren FROM pl WHERE pid = ?", pid).toArray()[0];
      if (p) { name = p.n; ren = p.ren }
      const m = this.sql.exec("SELECT s FROM sc WHERE b = ? AND pid = ?", b, pid).toArray()[0];
      if (m) me = { s: m.s, rank: this.sql.exec("SELECT COUNT(*) AS c FROM sc WHERE b = ? AND s > ?", b, m.s).one().c + 1 };
    }
    const total = this.sql.exec("SELECT COUNT(*) AS c FROM sc WHERE b = ?", b).one().c;
    return { top, me, name, ren, total };
  }
  async fetch(req) {
    const url = new URL(req.url), b = url.pathname.split("/")[2];
    const setLv = (pid, v) => { v = Math.floor(+v); if (PID.test(pid) && v >= 1 && v <= 999) this.sql.exec("UPDATE pl SET lv = ? WHERE pid = ?", v, pid) };
    if (req.method === "GET") { const gp = url.searchParams.get("pid") || ""; setLv(gp, url.searchParams.get("lv")); return Response.json(this.view(b, gp)) }
    const ip = req.headers.get("x-ip") || "?", now = Date.now(), w = this.hits.get(ip) || [];
    const recent = w.filter((x) => now - x < 60000); recent.push(now); this.hits.set(ip, recent);
    if (recent.length > 20) return Response.json({ err: "slow down" }, { status: 429 });
    let d; try { d = JSON.parse(await req.text()) } catch (e) { return Response.json({ err: "bad json" }, { status: 400 }) }
    const pid = String(d.pid || ""), n = cleanName(d.n), s = Math.floor(+d.s), t = Math.floor(+d.t), u = String(d.u || "").replace(/[^a-z]/g, "").slice(0, 10);
    if (d.rn) { // rename only
      if (!PID.test(pid) || !n) return Response.json({ err: "invalid" }, { status: 400 });
      const p0 = this.sql.exec("SELECT n, ren FROM pl WHERE pid = ?", pid).toArray()[0];
      if (!p0) this.sql.exec("INSERT INTO pl (pid, n, ren) VALUES (?, ?, 0)", pid, n);
      else if (p0.n !== n) this.sql.exec("UPDATE pl SET n = ?, ren = ren + 1 WHERE pid = ?", n, pid);
      setLv(pid, d.lv);
      return Response.json(this.view(b, pid));
    }
    if (!PID.test(pid) || !n || !(s >= 0 && s <= BOARDS[b]) || !(t >= 10 && t <= 7200)) return Response.json({ err: "invalid" }, { status: 400 });
    const p = this.sql.exec("SELECT n, ren FROM pl WHERE pid = ?", pid).toArray()[0];
    if (!p) this.sql.exec("INSERT INTO pl (pid, n, ren) VALUES (?, ?, 0)", pid, n);
    else if (p.n !== n) this.sql.exec("UPDATE pl SET n = ?, ren = ren + 1 WHERE pid = ?", n, pid);
    setLv(pid, d.lv);
    const old = this.sql.exec("SELECT s FROM sc WHERE b = ? AND pid = ?", b, pid).toArray()[0];
    if (!old) this.sql.exec("INSERT INTO sc (b, pid, s, u, t, ts) VALUES (?, ?, ?, ?, ?, ?)", b, pid, s, u, t, now);
    else if (s > old.s) this.sql.exec("UPDATE sc SET s = ?, u = ?, t = ?, ts = ? WHERE b = ? AND pid = ?", s, u, t, now, b, pid);
    return Response.json({ ...this.view(b, pid), best: !old || s > old.s });
  }
}

// ---- match log for balance (12/16 Han "대난투·땅따먹기 결과 로그 남겨서 승률 보기") ---------------------------------
// POST /st {v,md,mp,mu,lv,du,dr,p:[{u,d,h,k,x,s,r,w}]}  one finished 대난투/땅따먹기 match, sent by the solo player or host
// GET  /st?days=30                                      -> {days, n, maps:[...], rows:[...]} aggregated per mode/map/solo-multi/bot level/human/ride/pilot
// Anonymous on purpose: no device id, no name, no IP stored (IP only kept in memory for 1 minute as a rate limit).
// md: ffa | koth | flag, mp: map key, mu: 0 solo / 1 multi, lv: solo bot level 0 일반 / 1 고수 (-1 multi), du: seconds,
// per tank: u ride, d pilot, h 1 human / 0 bot, k kills, x deaths, s score, r rank (1 = best), w 1 = won (FFA #1, team win)
const KEY = /^[a-z]{1,12}$/, MODES = { ffa: 1, koth: 1, flag: 1 };
async function matchStats(req, env) {
  const h = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  if (req.method !== "GET" && req.method !== "POST") return new Response("method", { status: 405, headers: h });
  const stub = env.STATS.get(env.STATS.idFromName("global"));
  const r = await stub.fetch(new Request(req.url, { method: req.method, body: req.method === "POST" ? await req.text() : undefined, headers: { "x-ip": req.headers.get("CF-Connecting-IP") || "" } }));
  return new Response(r.body, { status: r.status, headers: { ...h, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
export class Stats extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS m (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, md TEXT, mp TEXT, mu INTEGER, lv INTEGER, du INTEGER, n INTEGER, dr INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS m_ts ON m (ts)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS p (mid INTEGER, u TEXT, d TEXT, h INTEGER, k INTEGER, x INTEGER, s INTEGER, r INTEGER, w INTEGER)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS p_mid ON p (mid)");
    this.hits = new Map();
  }
  async fetch(req) {
    const url = new URL(req.url), now = Date.now();
    if (req.method === "GET") {
      const days = Math.max(1, Math.min(3650, Math.floor(+url.searchParams.get("days") || 30))), since = now - days * 86400000;
      const rows = this.sql.exec(`SELECT m.md AS md, m.mp AS mp, m.mu AS mu, m.lv AS lv, p.h AS h, p.u AS u, p.d AS d, COUNT(*) AS g, SUM(p.w) AS w,
        SUM(p.k) AS k, SUM(p.x) AS x, SUM(CASE WHEN m.n > 1 THEN CAST(p.r - 1 AS REAL) / (m.n - 1) ELSE 0 END) AS rp,
        SUM(CASE WHEN m.md = 'ffa' THEN 1.0 / m.n ELSE 0.5 END) AS ew
        FROM p JOIN m ON m.id = p.mid WHERE m.ts >= ? GROUP BY m.md, m.mp, m.mu, m.lv, p.h, p.u, p.d`, since).toArray();
      const maps = this.sql.exec("SELECT md, mp, mu, COUNT(*) AS n, AVG(du) AS du, AVG(n) AS pl FROM m WHERE ts >= ? GROUP BY md, mp, mu", since).toArray();
      const last = this.sql.exec("SELECT MAX(ts) AS t FROM m").one().t;
      return Response.json({ days, n: maps.reduce((a, b) => a + b.n, 0), last, maps, rows });
    }
    const ip = req.headers.get("x-ip") || "?", w = this.hits.get(ip) || [];
    const recent = w.filter((x) => now - x < 60000); recent.push(now); this.hits.set(ip, recent);
    if (this.hits.size > 5000) this.hits.clear();
    if (recent.length > 12) return Response.json({ err: "slow down" }, { status: 429 });
    let d; try { d = JSON.parse(await req.text()) } catch (e) { return Response.json({ err: "bad json" }, { status: 400 }) }
    const int = (v, lo, hi) => { v = Math.round(+v); return Number.isFinite(v) && v >= lo && v <= hi ? v : null };
    const md = String(d.md || ""), mp = String(d.mp || ""), mu = int(d.mu, 0, 1), lv = int(d.lv, -1, 1), du = int(d.du, 30, 1800), dr = d.dr ? 1 : 0;
    const ps = Array.isArray(d.p) ? d.p : [];
    if (!MODES[md] || !KEY.test(mp) || mu === null || lv === null || du === null || ps.length < 2 || ps.length > 16) return Response.json({ err: "invalid" }, { status: 400 });
    const rows = [];
    for (const q of ps) {
      const u = String(q.u || ""), dv = String(q.d || ""), k = int(q.k, 0, 200), x = int(q.x, 0, 200), s = int(q.s, -500, 5000), r = int(q.r, 1, 16);
      if (!KEY.test(u) || !KEY.test(dv) || k === null || x === null || s === null || r === null) return Response.json({ err: "invalid" }, { status: 400 });
      rows.push([u, dv, q.h ? 1 : 0, k, x, s, r, q.w ? 1 : 0]);
    }
    if (!rows.some((q) => q[2])) return Response.json({ err: "no human" }, { status: 400 });
    this.sql.exec("INSERT INTO m (ts, md, mp, mu, lv, du, n, dr) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", now, md, mp, mu, lv, du, rows.length, dr);
    const mid = this.sql.exec("SELECT last_insert_rowid() AS i").one().i;
    for (const q of rows) this.sql.exec("INSERT INTO p (mid, u, d, h, k, x, s, r, w) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", mid, ...q);
    return Response.json({ ok: 1 });
  }
}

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
