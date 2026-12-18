// P2Jora app server — one of these runs on EVERY device.
//
//   browser UI  <--HTTP/SSE-->  this server  <--LAN (core)-->  other devices
//
// It serves the single-file frontend, runs one core Peer (discovery, room,
// approval, encrypted chat, chunked file transfer), and bridges the two:
// UI actions arrive as POST /api/action, core events go back over
// Server-Sent Events (GET /api/events). No external dependencies.
//
// Later this same server + UI is what goes inside the Tauri desktop shell
// (and Capacitor on mobile); the browser form talks to a local instance.
//
// Env: PORT (HTTP, default 8977), P2JORA_NAME (device name),
//      P2JORA_DATA (downloads/uploads dir, default ./data-<PORT>)
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Peer } from './core.mjs';
import { qrSvg } from './qr.mjs';
import indexHtml from './index.html' with { type: 'text' };
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8977);
const cleanName = (n) => {
  const t = String(n || '').trim().replace(/^[^A-Za-z0-9\u0980-\u09FF]+/, '').trim();
  if (!t) return 'আমার PC';
  if (/^(DESKTOP|LAPTOP|WIN)-[A-Z0-9]{6,}$/.test(t)) return 'আমার PC';
  if (/^[A-Z0-9]{7,}$/.test(t) && !/[AEIOU]/.test(t)) return 'আমার PC';
  return t;
};
const NAME = cleanName(process.env.P2JORA_NAME || os.hostname());
// Portable: keep downloads next to the .exe (pendrive-friendly). When run
// uncompiled with node/bun, keep them next to the source instead. If the
// folder is read-only, fall back to the OS temp folder.
const exeName = path.basename(process.execPath).toLowerCase();
const baseDir = exeName.startsWith('p2jora') ? path.dirname(process.execPath) : here;
let DATA = process.env.P2JORA_DATA || path.join(baseDir, 'P2Jora-data');
let DOWNLOADS = path.join(DATA, 'downloads');
let UPLOADS = path.join(DATA, 'uploads');
try {
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  fs.mkdirSync(UPLOADS, { recursive: true });
} catch {
  DATA = path.join(os.tmpdir(), 'P2Jora-data');
  DOWNLOADS = path.join(DATA, 'downloads');
  UPLOADS = path.join(DATA, 'uploads');
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  fs.mkdirSync(UPLOADS, { recursive: true });
}

const peer = new Peer({ name: NAME, outputDir: DOWNLOADS });
peer.httpPort = PORT;
const sseClients = new Set();
const receivedFiles = new Map(); // fileId -> {path,name}
let lastUdpError = null;

function lanIp() {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return '127.0.0.1';
}

function membersList() {
  if (peer.room) {
    return [{ id: peer.id, name: peer.name, host: true, me: true },
      ...[...peer.members.entries()].map(([id, m]) => ({ id, name: m.name }))];
  }
  if (peer.hostLink) {
    return peer.hostLink.members.map((m) => ({ ...m, me: m.id === peer.id }));
  }
  return [];
}

function state() {
  const inRoom = !!(peer.room || peer.hostLink?.approved);
  const joinPending = !!(peer.hostLink && !peer.hostLink.approved);
  const code = peer.room?.code ?? peer.hostLink?.room?.code ?? null;
  const roomName = peer.room?.name ?? peer.hostLink?.room?.roomName ?? null;
  return {
    me: { id: peer.id, name: peer.name },
    inRoom,
    joinPending,
    isHost: !!peer.room,
    roomName,
    code,
    locked: peer.room ? peer.room.locked : null,
    pinRequired: peer.room ? !!peer.room.pin : null,
    // Local share link: opens this device's P2Jora page with the code
    // prefilled. The public online link (p2jora.app/r/CODE) comes with
    // the online signaling step — not built yet.
    shareLink: !code ? null
      : peer.room ? `http://${lanIp()}:${PORT}/?join=${code}`
      : peer.hostLink?.room?.httpPort
        ? `http://${peer.hostLink.room.address ?? lanIp()}:${peer.hostLink.room.httpPort}/?join=${code}`
        : null,
    members: membersList(),
    nearby: inRoom ? [] : [...peer.discovered.values()]
      .filter((r) => r.hostId !== peer.id)
      .map((r) => ({
        roomId: r.roomId, roomName: r.roomName, hostName: r.hostName,
        code: r.code, locked: r.locked, pinRequired: r.pinRequired,
        memberCount: r.memberCount,
      })),
    udpError: lastUdpError,
  };
}

function broadcast(type, data = {}) {
  const line = `data: ${JSON.stringify({ type, ...data })}\n\n`;
  for (const res of sseClients) res.write(line);
}
function broadcastState() { broadcast('state', { state: state() }); }

peer.on('event', (ev) => {
  if (ev.type === 'discovery-udp-error') lastUdpError = ev.message;
  if (ev.type === 'file-received' && ev.ok) {
    receivedFiles.set(ev.fileId, { path: ev.path, name: ev.name });
    ev = { ...ev, downloadUrl: `/api/download/${ev.fileId}` };
  }
  broadcast('core', { event: ev });
  broadcastState();
});

// Keep the nearby-room list fresh while we are not in a room. Discovery is
// UDP announce (real LAN) + TCP probe fallback (what this VM can prove).
setInterval(async () => {
  if (!peer.room && !peer.hostLink) {
    try { await peer.discover(); } catch { /* best effort */ }
    broadcastState();
  }
}, 3000).unref();

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > limit) { reject(new Error('too-large')); req.destroy(); return; }
      chunks.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleAction(body) {
  switch (body.action) {
    case 'create-room': {
      if (peer.room || peer.hostLink) throw new Error('already-in-room');
      peer.createRoom(body.roomName || `${peer.name}-এর room`);
      break;
    }
    case 'discover': await peer.discover(); break;
    case 'join': await peer.join(body.roomId, { pin: body.pin || null }); break;
    case 'join-code': await peer.joinByCode(body.code, { pin: body.pin || null }); break;
    case 'approve': peer.approve(body.guestId); break;
    case 'deny': peer.deny(body.guestId); break;
    case 'lock': peer.lockRoom(!!body.locked); break;
    case 'set-pin': peer.setPin(body.pin || null); break;
    case 'chat': peer.sendChat(String(body.text || '').slice(0, 4000)); break;
    case 'set-name': {
      const n = String(body.name || '').trim().slice(0, 40);
      if (n) peer.name = n;
      break;
    }
    case 'leave': peer.leaveRoom(); break;
    case 'accept-file': peer.acceptFile(body.fileId); break;
    case 'reject-file': peer.rejectFile(body.fileId); break;
    default: throw new Error('unknown-action');
  }
  broadcastState();
  return state();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = indexHtml;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store' });
      return res.end(html);
    }
    if (url.pathname === '/api/state') return json(res, 200, state());
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream',
        'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify({ type: 'state', state: state() })}\n\n`);
      sseClients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }
    if (url.pathname === '/api/qr.svg') {
      const text = url.searchParams.get('text') || '';
      if (!text) return json(res, 400, { error: 'text-required' });
      res.writeHead(200, { 'content-type': 'image/svg+xml',
        'cache-control': 'no-store' });
      return res.end(qrSvg(text));
    }
    if (url.pathname === '/api/action' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      return json(res, 200, { ok: true, state: await handleAction(body) });
    }
    if (url.pathname === '/api/upload' && req.method === 'POST') {
      // Raw file body from the browser; stream to disk, then core sends it
      // chunked+encrypted to every other room member.
      const name = path.basename(url.searchParams.get('name') || 'file');
      const dir = path.join(UPLOADS, String(Date.now()));
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, name);
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(dest);
        req.pipe(ws);
        ws.on('finish', resolve); ws.on('error', reject); req.on('error', reject);
      });
      const targets = membersList().filter((m) => !m.me);
      if (!targets.length) return json(res, 400, { error: 'no-members' });
      const fileIds = [];
      for (const t of targets) fileIds.push(await peer.sendFile(dest, t.id));
      return json(res, 200, { ok: true, fileIds, name,
        size: fs.statSync(dest).size });
    }
    if (url.pathname.startsWith('/api/download/')) {
      const fileId = url.pathname.split('/').pop();
      const f = receivedFiles.get(fileId);
      if (!f || !fs.existsSync(f.path)) return json(res, 404, { error: 'not-found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${encodeURIComponent(f.name)}"` });
      return fs.createReadStream(f.path).pipe(res);
    }
    return json(res, 404, { error: 'not-found' });
  } catch (e) {
    return json(res, 400, { error: String(e.message || e) });
  }
});

await peer.start();

// Double-click friendly: if the port is busy, take the next free one.
function listen(port, triesLeft) {
  const onError = (e) => {
    if (e.code === 'EADDRINUSE' && triesLeft > 0) {
      console.log(`Port ${port} is busy, trying ${port + 1} ...`);
      listen(port + 1, triesLeft - 1);
    } else {
      console.error('P2Jora could not start:', e.message);
      process.exit(1);
    }
  };
  server.once('error', onError);
  server.listen(port, '0.0.0.0', () => {
    server.removeListener('error', onError);
    peer.httpPort = port;
    const ips = [];
    for (const ifaces of Object.values(os.networkInterfaces())) {
      for (const i of ifaces ?? []) {
        if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
      }
    }
    console.log('');
    console.log('==============================================');
    console.log('  P2Jora is running (offline LAN mode)');
    console.log(`  Device name : ${NAME}`);
    console.log(`  This PC     : http://127.0.0.1:${port}/`);
    for (const ip of ips) console.log(`  Other PCs   : http://${ip}:${port}/`);
    console.log('');
    console.log('  Internet is NOT needed. PCs must be on the');
    console.log('  same LAN cable / router / Wi-Fi network.');
    console.log('  If Windows Firewall asks, click Allow');
    console.log('  (Private network) or other PCs cannot join.');
    console.log('  To stop P2Jora, close this window.');
    console.log('==============================================');
    console.log('');
    if (!process.env.P2JORA_NO_OPEN) {
      const url = `http://127.0.0.1:${port}/`;
      try {
        if (process.platform === 'win32') {
          spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
        }
      } catch { /* browser auto-open is best effort */ }
    }
    peer.discover().then(broadcastState).catch(() => {});
  });
}
listen(PORT, 20);
