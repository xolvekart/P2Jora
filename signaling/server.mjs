// P2Jora signaling server — introduction only.
//
// It creates online rooms (random 8-character codes), lets a guest who
// knows the code find the host, and relays WebRTC offer/answer/ICE
// messages between the two browsers. Chat and files NEVER pass through
// here: they travel peer-to-peer over the WebRTC data channel (DTLS
// encrypted). This server stores nothing on disk, logs no payloads, and
// has no endpoint that lists rooms or members.
//
// Zero dependencies (Node built-ins only) — no missing-module crash.
// Transport: HTTP POST + Server-Sent Events, so no WebSocket library.
//
// Env:
//   PORT              listen port (default 8787; Render sets this)
//   ALLOWED_ORIGINS   comma-separated CORS origins (default "*")
//   STUN_URLS         comma-separated (default Google public STUN)
//   TURN_URLS         comma-separated TURN urls (optional)
//   TURN_SECRET       coturn static-auth-secret: ephemeral credentials
//                     are minted per request (preferred)
//   TURN_USERNAME / TURN_PASSWORD   static TURN credentials (fallback;
//                     anyone can read them from /api/config — prefer
//                     TURN_SECRET with your own coturn)
//   METERED_APP_NAME + METERED_API_KEY   Metered Open Relay TURN
//                     (free tier): iceServers are fetched server-side
//                     from the Metered API and cached; the API key
//                     never reaches clients. Takes priority over the
//                     TURN_* env above; on any Metered failure the
//                     server falls back to TURN_* / STUN-only config.
//   METERED_API_BASE  override Metered API origin (tests only; default
//                     https://<METERED_APP_NAME>.metered.live)
//   ROOM_TTL_MS       idle room lifetime (default 2 hours)
import http from 'node:http';
import crypto from 'node:crypto';
import { qrSvg } from './qr.mjs';

const PORT = Number(process.env.PORT || 8787);
const ALLOWED = (process.env.ALLOWED_ORIGINS || '*')
  .split(',').map((s) => s.trim()).filter(Boolean);
const ROOM_TTL_MS = Number(process.env.ROOM_TTL_MS || 2 * 60 * 60 * 1000);
const MAX_GUESTS = 8;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 chars, no 0/O/1/I/L

const rooms = new Map();   // code -> {code, hostId, clients:Map, createdAt, lastSeen}
const clients = new Map(); // clientId -> {id, token, code, role, name, res}

function newCode() {
  for (;;) {
    const code = Array.from({ length: 8 },
      () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
    if (!rooms.has(code)) return code;
  }
}
const newId = () => crypto.randomUUID();
const newToken = () => crypto.randomBytes(24).toString('base64url');

// ---- rate limiting: per-IP token buckets (join guessing + abuse) ----
const buckets = new Map();
function rateOk(ip, kind, limit, windowMs) {
  const key = `${kind}:${ip}`;
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
  b.count += 1;
  return b.count <= limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now - b.start > 10 * 60 * 1000) buckets.delete(k);
  for (const [code, room] of rooms) {
    if (now - room.lastSeen > ROOM_TTL_MS) closeRoom(code, 'expired');
  }
}, 60 * 1000).unref();

function cors(req, res) {
  const origin = req.headers.origin;
  if (ALLOWED.includes('*')) res.setHeader('access-control-allow-origin', '*');
  else if (origin && ALLOWED.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
  }
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
}
function json(req, res, status, obj) {
  cors(req, res);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req, limit = 128 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > limit) { reject(new Error('too-large')); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('bad-json')); }
    });
    req.on('error', reject);
  });
}
const ipOf = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  || req.socket.remoteAddress || 'unknown';
const cleanName = (n) => String(n || 'Device').replace(/[<>&"']/g, '').slice(0, 40) || 'Device';

// Static config from env: STUN always, plus own coturn TURN if set.
function staticIceServers() {
  const stun = (process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302')
    .split(',').map((s) => s.trim()).filter(Boolean);
  const servers = [{ urls: stun }];
  const turnUrls = (process.env.TURN_URLS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (turnUrls.length && process.env.TURN_SECRET) {
    // coturn REST/ephemeral credentials (use-auth-secret).
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:p2jora`;
    const credential = crypto.createHmac('sha1', process.env.TURN_SECRET)
      .update(username).digest('base64');
    servers.push({ urls: turnUrls, username, credential });
  } else if (turnUrls.length && process.env.TURN_USERNAME && process.env.TURN_PASSWORD) {
    servers.push({ urls: turnUrls,
      username: process.env.TURN_USERNAME, credential: process.env.TURN_PASSWORD });
  }
  return servers;
}

const meteredConfigured = () =>
  !!(process.env.METERED_APP_NAME && process.env.METERED_API_KEY);
const turnConfigured = () => meteredConfigured() ||
  !!(process.env.TURN_URLS &&
    (process.env.TURN_SECRET || process.env.TURN_USERNAME));

// Metered Open Relay: fetch iceServers server-side (the API key stays
// on this server), cache for an hour, dedupe concurrent fetches, and
// never let a Metered outage break rooms — stale cache first, then
// the static TURN_*/STUN config. Failures are also remembered for a
// minute so a down API is not hammered on every request.
const METERED_CACHE_MS = 60 * 60 * 1000;
const METERED_FAIL_MS = 60 * 1000;
const METERED_TIMEOUT_MS = 3000;
let meteredCache = null;      // { servers, fetchedAt }
let meteredInflight = null;   // Promise<servers|null>
let meteredFailedAt = 0;

function sanitizeIceServers(data) {
  if (!Array.isArray(data)) return null;
  const out = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
      .filter((u) => typeof u === 'string' && /^(stun|turn|turns):/.test(u));
    if (!urls.length) continue;
    // Whitelist fields only — nothing else from the API response (and
    // never the API key) can leak to clients.
    const clean = { urls: urls.length === 1 ? urls[0] : urls };
    if (typeof entry.username === 'string') clean.username = entry.username;
    if (typeof entry.credential === 'string') clean.credential = entry.credential;
    out.push(clean);
  }
  return out.length ? out : null;
}

async function fetchMeteredIceServers() {
  const base = (process.env.METERED_API_BASE ||
    `https://${process.env.METERED_APP_NAME}.metered.live`).replace(/\/+$/, '');
  const url = `${base}/api/v1/turn/credentials?apiKey=${
    encodeURIComponent(process.env.METERED_API_KEY)}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(METERED_TIMEOUT_MS),
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`metered-http-${res.status}`);
  const servers = sanitizeIceServers(await res.json());
  if (!servers) throw new Error('metered-bad-response');
  return servers;
}

async function iceServers() {
  // Priority: Metered Open Relay > own TURN env > STUN only.
  if (!meteredConfigured()) return staticIceServers();
  const now = Date.now();
  if (meteredCache && now - meteredCache.fetchedAt < METERED_CACHE_MS) {
    return meteredCache.servers;
  }
  if (!meteredInflight && now - meteredFailedAt >= METERED_FAIL_MS) {
    meteredInflight = fetchMeteredIceServers()
      .then((servers) => {
        meteredCache = { servers, fetchedAt: Date.now() };
        return servers;
      })
      .catch(() => { meteredFailedAt = Date.now(); return null; })
      .finally(() => { meteredInflight = null; });
  }
  const fresh = meteredInflight ? await meteredInflight : null;
  // Fresh Metered config, else stale cache, else static fallback.
  return fresh || meteredCache?.servers || staticIceServers();
}

function send(client, obj) {
  if (client?.res && !client.res.writableEnded) {
    client.res.write(`data: ${JSON.stringify(obj)}\n\n`);
  }
}
function authClient(body) {
  const c = clients.get(body.clientId);
  if (!c || !body.token) return null;
  const a = Buffer.from(c.token); const b = Buffer.from(String(body.token));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return c;
}
function removeClient(client, reason) {
  clients.delete(client.id);
  const room = rooms.get(client.code);
  try { client.res?.end(); } catch { /* noop */ }
  if (!room) return;
  room.clients.delete(client.id);
  if (client.role === 'host') {
    for (const other of room.clients.values()) send(other, { type: 'room-closed', reason });
    for (const other of room.clients.values()) { clients.delete(other.id); try { other.res?.end(); } catch { /* noop */ } }
    rooms.delete(client.code);
  } else {
    const host = room.clients.get(room.hostId);
    send(host, { type: 'guest-left', guestId: client.id });
  }
}
function closeRoom(code, reason) {
  const room = rooms.get(code);
  if (!room) return;
  for (const c of [...room.clients.values()]) {
    send(c, { type: 'room-closed', reason });
    clients.delete(c.id);
    try { c.res?.end(); } catch { /* noop */ }
  }
  rooms.delete(code);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ip = ipOf(req);
  try {
    if (req.method === 'OPTIONS') { cors(req, res); res.writeHead(204); return res.end(); }

    if (url.pathname === '/health') {
      return json(req, res, 200, { ok: true, service: 'p2jora-signaling',
        rooms: rooms.size, turnConfigured: turnConfigured() });
    }
    if (url.pathname === '/api/config') {
      return json(req, res, 200, { iceServers: await iceServers() });
    }
    if (url.pathname === '/api/qr.svg') {
      const text = url.searchParams.get('text') || '';
      if (!text || text.length > 512) return json(req, res, 400, { error: 'text-required' });
      cors(req, res);
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
      return res.end(qrSvg(text));
    }

    if (url.pathname === '/api/rooms' && req.method === 'POST') {
      if (!rateOk(ip, 'create', 30, 10 * 60 * 1000)) {
        return json(req, res, 429, { error: 'rate-limited' });
      }
      const body = await readBody(req);
      const code = newCode();
      const host = { id: newId(), token: newToken(), code, role: 'host',
        name: cleanName(body.name), res: null };
      rooms.set(code, { code, hostId: host.id,
        clients: new Map([[host.id, host]]),
        createdAt: Date.now(), lastSeen: Date.now() });
      clients.set(host.id, host);
      return json(req, res, 200, { code, clientId: host.id, token: host.token,
        iceServers: await iceServers() });
    }

    if (url.pathname === '/api/join' && req.method === 'POST') {
      // Tight limit: online codes are 8 random chars, but guessing must
      // still be slow. Generic error either way — no room enumeration.
      if (!rateOk(ip, 'join', 20, 10 * 60 * 1000)) {
        return json(req, res, 429, { error: 'rate-limited' });
      }
      const body = await readBody(req);
      const code = String(body.code || '').toUpperCase().replace(/[^A-Z2-9]/g, '');
      const room = rooms.get(code);
      if (!room || code.length !== 8) {
        return json(req, res, 404, { error: 'room-not-found' });
      }
      if (room.clients.size - 1 >= MAX_GUESTS) {
        return json(req, res, 409, { error: 'room-full' });
      }
      const guest = { id: newId(), token: newToken(), code, role: 'guest',
        name: cleanName(body.name), res: null };
      room.clients.set(guest.id, guest);
      room.lastSeen = Date.now();
      clients.set(guest.id, guest);
      send(room.clients.get(room.hostId),
        { type: 'guest-arriving', guestId: guest.id, name: guest.name });
      return json(req, res, 200, { code, clientId: guest.id, token: guest.token,
        hostId: room.hostId, iceServers: await iceServers() });
    }

    if (url.pathname === '/api/events' && req.method === 'GET') {
      const client = authClient({ clientId: url.searchParams.get('clientId'),
        token: url.searchParams.get('token') });
      if (!client) return json(req, res, 401, { error: 'unauthorized' });
      cors(req, res);
      res.writeHead(200, { 'content-type': 'text/event-stream',
        'cache-control': 'no-store', connection: 'keep-alive',
        'x-accel-buffering': 'no' });
      res.write(`data: ${JSON.stringify({ type: 'ready', role: client.role })}\n\n`);
      client.res = res;
      const room = rooms.get(client.code);
      if (room) room.lastSeen = Date.now();
      // A guest may have joined before the host's stream was up.
      if (client.role === 'host' && room) {
        for (const other of room.clients.values()) {
          if (other.role === 'guest') {
            send(client, { type: 'guest-arriving', guestId: other.id, name: other.name });
          }
        }
      }
      const ping = setInterval(() => {
        if (!res.writableEnded) res.write(': ping\n\n');
        const r = rooms.get(client.code);
        if (r) r.lastSeen = Date.now();
      }, 25000);
      req.on('close', () => {
        clearInterval(ping);
        if (client.res === res) removeClient(client, 'disconnected');
      });
      return;
    }

    if (url.pathname === '/api/signal' && req.method === 'POST') {
      if (!rateOk(ip, 'signal', 600, 60 * 1000)) {
        return json(req, res, 429, { error: 'rate-limited' });
      }
      const body = await readBody(req);
      const from = authClient(body);
      if (!from) return json(req, res, 401, { error: 'unauthorized' });
      const room = rooms.get(from.code);
      const to = room?.clients.get(body.to);
      if (!to || to.id === from.id) return json(req, res, 404, { error: 'peer-not-found' });
      // Only WebRTC negotiation shapes pass through; payload is relayed
      // verbatim to the one addressed peer in the same room, never stored.
      const data = body.data;
      if (!data || !['offer', 'answer', 'ice'].includes(data.kind)) {
        return json(req, res, 400, { error: 'bad-signal' });
      }
      room.lastSeen = Date.now();
      send(to, { type: 'signal', from: from.id, data });
      return json(req, res, 200, { ok: true });
    }

    if (url.pathname === '/api/leave' && req.method === 'POST') {
      const body = await readBody(req);
      const client = authClient(body);
      if (client) removeClient(client, 'left');
      return json(req, res, 200, { ok: true });
    }

    return json(req, res, 404, { error: 'not-found' });
  } catch (e) {
    const msg = String(e.message || e);
    return json(req, res, msg === 'too-large' ? 413 : 400, { error: msg });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`P2Jora signaling: http://127.0.0.1:${PORT}/health ` +
    `(rooms in memory only, chat/files never pass through here)`);
});
