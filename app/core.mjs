// P2Jora app core — offline LAN room logic (adapted from the proven PoC
// in ../poc/core.mjs; the PoC itself is unchanged). Adds for the app:
// room code + optional PIN, lock toggle, leave/room-closed, real file
// accept decisions, and byte-accurate progress events.
// No external dependencies: only Node built-ins (net, dgram, crypto, fs, os).
//
// What this proves:
//   1. Discovery  — host announces a room; nearby devices list it without
//                   typing a code or scanning anything.
//   2. Join       — guest taps join; both screens derive the SAME 4-digit
//                   matching code from an ECDH key exchange; the host must
//                   approve before the guest becomes a member. Deny and
//                   room-lock both block joining.
//   3. Messages   — encrypted room chat, relayed by the host (star topology).
//   4. Files      — offer -> receiver accept -> chunked encrypted transfer
//                   -> SHA-256 verification on the receiving side.
//
// Discovery transports:
//   - UDP multicast + broadcast (the real LAN path; needs a real network).
//   - TCP probe scan (fallback; also what the VM test uses, because this
//     sandbox blocks UDP sends with EPERM — see README).
// Both feed the same room-list logic above them.

import net from 'node:net';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export const DISCOVERY_PORT = 47474; // UDP announce/listen + first TCP probe port
export const PROBE_PORT_RANGE = 64;  // TCP probe scans DISCOVERY_PORT..+63 (lab: 30-50 PCs, port conflicts)
const SCAN_GRACE_MS = 4000;   // broadcast-কে আগে সুযোগ, তারপর subnet fallback
const SCAN_EVERY_MS = 20000;  // fallback scan-এর মাঝে বিরতি (network ঝড় নয়)
const MAX_OUT_STREAMS = 8;    // একসাথে সর্বোচ্চ outgoing file stream
const RELAY_BUFFER_LIMIT = 4 * 1024 * 1024; // ধীর member-এর জন্য সর্বোচ্চ buffer
const MULTICAST_GROUP = '239.255.42.99';
const CHUNK_SIZE = 64 * 1024;

// ---------- framing: [4B total][2B header len][header JSON][payload] ----------
function encodeFrame(header, payload = Buffer.alloc(0)) {
  const h = Buffer.from(JSON.stringify(header), 'utf8');
  const frame = Buffer.alloc(4 + 2 + h.length + payload.length);
  frame.writeUInt32BE(2 + h.length + payload.length, 0);
  frame.writeUInt16BE(h.length, 4);
  h.copy(frame, 6);
  payload.copy(frame, 6 + h.length);
  return frame;
}

class Connection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      for (;;) {
        if (this.buf.length < 4) break;
        const total = this.buf.readUInt32BE(0);
        if (this.buf.length < 4 + total) break;
        const hLen = this.buf.readUInt16BE(4);
        const header = JSON.parse(this.buf.subarray(6, 6 + hLen).toString('utf8'));
        const payload = this.buf.subarray(6 + hLen, 4 + total);
        this.buf = this.buf.subarray(4 + total);
        this.emit('frame', header, Buffer.from(payload));
      }
    });
    socket.on('close', () => this.emit('close'));
    socket.on('error', (e) => this.emit('sockerror', e));
  }
  send(header, payload) {
    if (this.socket.destroyed) return false;
    this.socket.write(encodeFrame(header, payload));
    return true;
  }
  // ধীর receiver-এর socket buffer ফুলে গেলে relay drop করার সিদ্ধান্তের জন্য
  get buffered() { return this.socket.writableLength; }
  async sendAndDrain(header, payload) {
    if (!this.send(header, payload)) {
      await new Promise((res) => this.socket.once('drain', res));
    }
  }
  close() { this.socket.destroy(); }
}

// ---------- crypto helpers ----------
function newKeyPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return ecdh;
}
function sharedSecret(ecdh, otherPubB64) {
  return ecdh.computeSecret(Buffer.from(otherPubB64, 'base64'));
}
// Both sides derive the same 4-digit code from the shared secret, so the
// host can eyeball that the request on screen is the device in front of them.
function matchingCode(secret, roomId, guestId) {
  const mac = crypto.createHmac('sha256', secret).update(`${roomId}:${guestId}`).digest();
  return String(mac.readUInt32BE(0) % 10000).padStart(4, '0');
}
function sessionKey(secret, roomId) {
  return Buffer.from(crypto.hkdfSync('sha256', secret, roomId, 'p2jora-session-v1', 32));
}
function encrypt(key, plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}
function decrypt(key, blob) {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]);
}
export function sha256File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// ---------- network helpers ----------
function interfaceBroadcasts() {
  const out = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const ip = i.address.split('.').map(Number);
      const mask = i.netmask.split('.').map(Number);
      out.push(ip.map((o, idx) => (o & mask[idx]) | (~mask[idx] & 255)).join('.'));
    }
  }
  return out;
}
function subnetHosts() {
  // /24 scan targets from each real interface (TCP-probe fallback on a LAN).
  const out = [];
  const seen = new Set();
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const base = i.address.split('.').slice(0, 3).join('.');
      for (let n = 1; n < 255; n++) {
        const addr = `${base}.${n}`;
        if (addr !== i.address && !seen.has(addr)) { seen.add(addr); out.push(addr); }
      }
    }
  }
  return out;
}

// ---------- peer ----------
export class Peer extends EventEmitter {
  constructor({ name, outputDir }) {
    super();
    this.id = crypto.randomUUID().slice(0, 8);
    this.name = name;
    this.outputDir = outputDir;
    fs.mkdirSync(outputDir, { recursive: true });
    this.server = null;
    this.port = null;
    this.room = null;          // host side: {id,name,locked,ecdh}
    this.members = new Map();  // host side: guestId -> {name,conn,key}
    this.pending = new Map();  // host side: guestId -> {name,conn,key,code}
    this.hostLink = null;      // guest side: {conn,key,room,members}
    this.discovered = new Map(); // roomId -> announce info
    this.incomingFiles = new Map();
    this.pendingOffers = new Map(); // fileId -> respond(accept)
    this.outgoingFiles = new Map();
    this.udp = null;
    this.announceTimer = null;
    this.startedAt = Date.now();
    this.lastScanAt = 0;
    this.scanning = false;
    this.droppedRelay = new Set(); // fileId:target — ধীর member, এই file তার জন্য বাদ
    this.outStreams = 0;
    this.outWaiters = [];
  }

  emitEvent(type, data = {}) { this.emit('event', { type, ...data }); }

  async start() {
    // TCP server: control + transfer. Bind the first free port in probe range.
    for (let p = DISCOVERY_PORT; p < DISCOVERY_PORT + PROBE_PORT_RANGE; p++) {
      try {
        await new Promise((resolve, reject) => {
          this.server = net.createServer((s) => this.#onConnection(new Connection(s)));
          this.server.once('error', reject);
          this.server.listen(p, '0.0.0.0', resolve);
        });
        this.port = p;
        break;
      } catch { this.server = null; }
    }
    if (!this.port) throw new Error('no free port in probe range');
    this.#startUdp();
    this.emitEvent('ready', { id: this.id, name: this.name, port: this.port });
  }

  #startUdp() {
    // Real-LAN discovery listener. In sandboxes that block UDP this errors;
    // we surface it as an event instead of crashing — TCP probe still works.
    try {
      this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.udp.on('message', (msg, rinfo) => {
        try {
          const a = JSON.parse(msg.toString('utf8'));
          if (a.kind === 'p2jora-query' && a.fromId !== this.id && this.room) {
            // Broadcast আটকালে guest unicast query পাঠায়, host সরাসরি উত্তর দেয়
            try { this.udp.send(Buffer.from(JSON.stringify(this.#announceInfo())), rinfo.port, rinfo.address); } catch { /* noop */ }
          } else if (a.kind === 'p2jora-announce' && a.hostId !== this.id) {
            a.address = rinfo.address;
            a.lastSeen = Date.now();
            this.discovered.set(a.roomId, a);
            this.emitEvent('room-seen', { room: a, via: 'udp' });
          }
        } catch { /* ignore junk */ }
      });
      this.udp.on('error', (e) => this.emitEvent('discovery-udp-error', { message: e.message }));
      this.udp.bind(DISCOVERY_PORT, () => {
        try { this.udp.addMembership(MULTICAST_GROUP); } catch { /* best effort */ }
        try { this.udp.setBroadcast(true); } catch { /* best effort */ }
      });
    } catch (e) {
      this.emitEvent('discovery-udp-error', { message: e.message });
    }
  }

  #announce() {
    if (!this.room || !this.udp) return;
    const payload = Buffer.from(JSON.stringify(this.#announceInfo()));
    const targets = [MULTICAST_GROUP, '255.255.255.255', ...interfaceBroadcasts()];
    for (const t of targets) {
      this.udp.send(payload, DISCOVERY_PORT, t, (e) => {
        if (e && !this._udpErrReported) {
          this._udpErrReported = true;
          this.emitEvent('discovery-udp-error', { message: e.message, target: t });
        }
      });
    }
  }

  #announceInfo() {
    return {
      kind: 'p2jora-announce',
      roomId: this.room.id,
      roomName: this.room.name,
      hostId: this.id,
      hostName: this.name,
      hostPubKey: this.room.ecdh.getPublicKey().toString('base64'),
      port: this.port,
      locked: this.room.locked,
      code: this.room.code,
      pinRequired: !!this.room.pin,
      memberCount: this.members.size + 1,
      httpPort: this.httpPort ?? null,
    };
  }

  createRoom(roomName, { code = null, pin = null } = {}) {
    const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const roomCode = code ?? Array.from({ length: 6 },
      () => chars[crypto.randomInt(chars.length)]).join('');
    this.room = { id: crypto.randomUUID().slice(0, 8), name: roomName,
      locked: false, pin: pin || null, code: roomCode, ecdh: newKeyPair() };
    this.#announce();
    this.announceTimer = setInterval(() => this.#announce(), 2000);
    this.emitEvent('room-created', { room: this.#announceInfo() });
    return this.room;
  }

  lockRoom(locked = true) {
    if (!this.room) return;
    this.room.locked = !!locked;
    this.#announce();
    this.emitEvent(this.room.locked ? 'room-locked' : 'room-unlocked',
      { roomId: this.room.id, locked: this.room.locked });
  }

  setPin(pin) {
    if (!this.room) return;
    this.room.pin = pin || null;
    this.#announce();
    this.emitEvent('room-pin-changed', { pinRequired: !!this.room.pin });
  }

  // Leave whatever room we are in. Host: tell members and close the room.
  // Guest: tell the host and disconnect.
  leaveRoom() {
    if (this.room) {
      for (const m of this.members.values()) {
        try { m.conn.send({ type: 'room-closed' }); } catch { /* noop */ }
        m.conn.close();
      }
      for (const p of this.pending.values()) p.conn.close();
      this.members.clear(); this.pending.clear();
      clearInterval(this.announceTimer);
      const roomId = this.room.id;
      this.room = null;
      this.emitEvent('room-closed', { roomId, byHost: true });
    } else if (this.hostLink) {
      try { this.hostLink.conn.send({ type: 'member-left' }); } catch { /* noop */ }
      this.hostLink.conn.close();
      this.hostLink = null;
      this.emitEvent('left-room', {});
    }
  }

  // Find nearby rooms: UDP announces already collected + TCP probe scan.
  // Broadcast-এ কিছু না পেলে (lab router/switch broadcast আটকালে) কয়েক
  // সেকেন্ড পর নিজে থেকে subnet fallback: আগে UDP unicast query (হালকা),
  // তারপর TCP probe। ২০ সেকেন্ডে একবারের বেশি নয়, room-এ থাকলে নয়।
  async discover({ scanLan = false } = {}) {
    const idle = !this.room && !this.hostLink;
    if (!scanLan && idle && this.discovered.size === 0 &&
        Date.now() - this.startedAt > SCAN_GRACE_MS &&
        Date.now() - this.lastScanAt > SCAN_EVERY_MS) scanLan = true;
    if (scanLan && idle && !this.scanning) {
      this.scanning = true;
      this.lastScanAt = Date.now();
      try { await this.#scanSubnet(); } finally { this.scanning = false; }
    }
    const targets = [];
    for (let p = DISCOVERY_PORT; p < DISCOVERY_PORT + PROBE_PORT_RANGE; p++) {
      if (p !== this.port) targets.push(['127.0.0.1', p]);
    }
    await this.#probeAll(targets);
    const cutoff = Date.now() - 12000;
    for (const [id, r] of this.discovered) {
      if ((r.lastSeen ?? 0) < cutoff) this.discovered.delete(id);
    }
    const rooms = [...this.discovered.values()];
    this.emitEvent('discovered', { rooms });
    return rooms;
  }

  async #probeAll(targets, concurrency = 32) {
    let i = 0;
    const worker = async () => {
      while (i < targets.length) {
        const [addr, port] = targets[i++];
        await this.#probe(addr, port);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  }

  async #scanSubnet() {
    const hosts = subnetHosts();
    if (!hosts.length) return;
    this.emitEvent('discovery-scan', { hosts: hosts.length });
    // 1) UDP unicast query — broadcast আটকালেও unicast সাধারণত যায়,
    //    host-এর TCP port যেটাই হোক announce-এ সেটা থাকে।
    if (this.udp) {
      const q = Buffer.from(JSON.stringify({ kind: 'p2jora-query', fromId: this.id }));
      for (let i = 0; i < hosts.length; i += 32) {
        for (const addr of hosts.slice(i, i + 32)) {
          try { this.udp.send(q, DISCOVERY_PORT, addr); } catch { /* noop */ }
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 600));
      if (this.discovered.size) return;
    }
    // 2) TCP probe fallback — শুধু প্রথম port, সীমিত concurrency।
    await this.#probeAll(hosts.map((a) => [a, DISCOVERY_PORT]));
  }

  // User code টাইপ করেছে মানে room আছেই — তখন সব probe port খোঁজা যায়।
  async #scanAllPorts(wanted) {
    const hosts = subnetHosts();
    for (let p = DISCOVERY_PORT; p < DISCOVERY_PORT + PROBE_PORT_RANGE; p++) {
      if ([...this.discovered.values()].some((r) => r.code === wanted)) return;
      await this.#probeAll(hosts.map((a) => [a, p]));
    }
  }

  #probe(addr, port) {
    return new Promise((resolve) => {
      const socket = net.connect(port, addr);
      const timer = setTimeout(() => { socket.destroy(); resolve(); }, 300);
      socket.once('error', () => { clearTimeout(timer); resolve(); });
      socket.once('connect', () => {
        const conn = new Connection(socket);
        conn.once('frame', (header) => {
          clearTimeout(timer);
          if (header.type === 'probe-reply' && header.room && header.room.hostId !== this.id) {
            const info = { ...header.room, address: addr, lastSeen: Date.now() };
            this.discovered.set(info.roomId, info);
            this.emitEvent('room-seen', { room: info, via: 'tcp-probe' });
          }
          conn.close();
          resolve();
        });
        conn.send({ type: 'probe', fromId: this.id });
      });
    });
  }

  // ----- guest side -----
  async joinByCode(code, { pin = null } = {}) {
    await this.discover();
    const wanted = String(code).trim().toUpperCase();
    let info = [...this.discovered.values()].find((r) => r.code === wanted);
    if (!info) { // broadcast মিস হলে subnet fallback, তারপর সব port
      await this.discover({ scanLan: true });
      info = [...this.discovered.values()].find((r) => r.code === wanted);
    }
    if (!info) {
      await this.#scanAllPorts(wanted);
      info = [...this.discovered.values()].find((r) => r.code === wanted);
    }
    if (!info) throw new Error('room-code-not-found');
    return this.join(info.roomId, { pin });
  }

  async join(roomId, { pin = null } = {}) {
    const info = this.discovered.get(roomId);
    if (!info) throw new Error(`room ${roomId} not discovered`);
    const ecdh = newKeyPair();
    const secret = sharedSecret(ecdh, info.hostPubKey);
    const code = matchingCode(secret, info.roomId, this.id);
    const key = sessionKey(secret, info.roomId);
    const socket = net.connect(info.port, info.address ?? '127.0.0.1');
    await new Promise((res, rej) => { socket.once('connect', res); socket.once('error', rej); });
    const conn = new Connection(socket);
    this.hostLink = { conn, key, room: info, members: [], approved: false };
    conn.on('frame', (h, p) => this.#onGuestFrame(h, p));
    conn.on('close', () => this.emitEvent('host-disconnected', {}));
    this.emitEvent('join-pending', { roomId, matchingCode: code });
    conn.send({ type: 'join-request', guestId: this.id, deviceName: this.name,
      pubKey: ecdh.getPublicKey().toString('base64'), pin: pin || null });
  }

  #onGuestFrame(h, payload) {
    const link = this.hostLink;
    switch (h.type) {
      case 'join-accepted':
        link.approved = true;
        link.members = h.members;
        this.emitEvent('joined', { roomId: h.roomId, roomName: h.roomName, members: h.members });
        break;
      case 'join-denied':
        this.emitEvent('join-denied', { reason: h.reason });
        link.conn.close();
        this.hostLink = null;
        break;
      case 'member-joined':
        link.members.push({ id: h.member.id, name: h.member.name });
        this.emitEvent('member-joined', { member: h.member });
        break;
      case 'member-left':
        link.members = link.members.filter((m) => m.id !== h.memberId);
        this.emitEvent('member-left', { memberId: h.memberId, name: h.name });
        break;
      case 'room-closed':
        this.emitEvent('room-closed', { byHost: true });
        link.conn.close();
        this.hostLink = null;
        break;
      case 'chat': {
        const text = decrypt(link.key, payload).toString('utf8');
        this.emitEvent('chat', { from: h.from, name: h.name, text });
        break;
      }
      case 'file-offer': this.#onFileOffer(h, (accept) =>
        link.conn.send({ type: accept ? 'file-accept' : 'file-reject', fileId: h.fileId, to: h.from })); break;
      case 'file-accept': this.#startFileStream(h.fileId); break;
      case 'file-reject': this.emitEvent('file-rejected', { fileId: h.fileId }); break;
      case 'file-chunk': this.#onFileChunk(h, decrypt(link.key, payload)); break;
      case 'file-done': this.#onFileDone(h); break;
    }
  }

  // ----- host side -----
  #onConnection(conn) {
    conn.on('close', () => {
      // Guest হঠাৎ বন্ধ হলে stale member list-এ রেখো না (lab-এ PC বন্ধ হয়)
      for (const [id, m] of this.members) {
        if (m.conn !== conn) continue;
        this.members.delete(id);
        for (const other of this.members.values()) {
          other.conn.send({ type: 'member-left', memberId: id, name: m.name });
        }
        this.emitEvent('member-left', { memberId: id, name: m.name });
      }
      for (const [id, m] of this.pending) if (m.conn === conn) this.pending.delete(id);
    });
    conn.on('frame', (h, payload) => {
      if (h.type === 'probe') {
        conn.send({ type: 'probe-reply', room: this.room ? this.#announceInfo() : null });
        return;
      }
      if (h.type === 'join-request') return this.#onJoinRequest(conn, h);
      // Everything below must come from an approved member.
      const member = [...this.members.entries()].find(([, m]) => m.conn === conn);
      if (!member) return;
      const [guestId, m] = member;
      if (h.type === 'member-left') {
        this.members.delete(guestId);
        for (const other of this.members.values()) {
          other.conn.send({ type: 'member-left', memberId: guestId, name: m.name });
        }
        this.emitEvent('member-left', { memberId: guestId, name: m.name });
        return;
      }
      this.#onMemberFrame(guestId, m, h, payload);
    });
  }

  #onJoinRequest(conn, h) {
    if (!this.room) return conn.send({ type: 'join-denied', reason: 'no-room' });
    if (this.room.locked) return conn.send({ type: 'join-denied', reason: 'locked' });
    if (this.room.pin && h.pin !== this.room.pin) {
      this.emitEvent('join-pin-rejected', { guestId: h.guestId, deviceName: h.deviceName });
      return conn.send({ type: 'join-denied', reason: 'pin' });
    }
    const secret = sharedSecret(this.room.ecdh, h.pubKey);
    const code = matchingCode(secret, this.room.id, h.guestId);
    const key = sessionKey(secret, this.room.id);
    this.pending.set(h.guestId, { name: h.deviceName, conn, key, code });
    this.emitEvent('join-request', { guestId: h.guestId, deviceName: h.deviceName, matchingCode: code });
  }

  approve(guestId) {
    const p = this.pending.get(guestId);
    if (!p) return false;
    this.pending.delete(guestId);
    this.members.set(guestId, p);
    const memberList = [{ id: this.id, name: this.name, host: true },
      ...[...this.members.entries()].map(([id, m]) => ({ id, name: m.name }))];
    p.conn.send({ type: 'join-accepted', roomId: this.room.id, roomName: this.room.name, members: memberList });
    for (const [id, m] of this.members) {
      if (id !== guestId) m.conn.send({ type: 'member-joined', member: { id: guestId, name: p.name } });
    }
    this.emitEvent('member-approved', { guestId, deviceName: p.name, memberCount: this.members.size + 1 });
    return true;
  }

  deny(guestId) {
    const p = this.pending.get(guestId);
    if (!p) return false;
    this.pending.delete(guestId);
    p.conn.send({ type: 'join-denied', reason: 'denied-by-host' });
    this.emitEvent('member-denied', { guestId, deviceName: p.name });
    return true;
  }

  #onMemberFrame(guestId, m, h, payload) {
    switch (h.type) {
      case 'chat': {
        const text = decrypt(m.key, payload).toString('utf8');
        this.emitEvent('chat', { from: guestId, name: m.name, text });
        for (const [id, other] of this.members) {
          if (id !== guestId) other.conn.send({ type: 'chat', from: guestId, name: m.name }, encrypt(other.key, Buffer.from(text)));
        }
        break;
      }
      case 'file-offer': this.#relayFileOffer(guestId, m.name, h); break;
      case 'file-accept': case 'file-reject': {
        const out = this.outgoingFiles.get(h.fileId);
        if (out && out.to === guestId) { // host is the sender
          if (h.type === 'file-accept') this.#startFileStream(h.fileId);
          else this.emitEvent('file-rejected', { fileId: h.fileId });
        } else { // relay back to the sending member
          const sender = this.members.get(h.to);
          sender?.conn.send({ type: h.type, fileId: h.fileId });
        }
        break;
      }
      case 'file-chunk': case 'file-done': {
        const plain = h.type === 'file-chunk' ? decrypt(m.key, payload) : null;
        if (h.to === this.id) { // host is the receiver
          if (h.type === 'file-chunk') this.#onFileChunk(h, plain);
          else this.#onFileDone(h);
        } else { // relay to target member, re-encrypted with their key
          const target = this.members.get(h.to);
          if (!target) break;
          const dropKey = `${h.fileId}:${h.to}`;
          if (h.type === 'file-chunk') {
            if (this.droppedRelay.has(dropKey)) break;
            if (target.conn.buffered > RELAY_BUFFER_LIMIT) {
              // ধীর member-এর জন্য এই file বাদ — বাকি ৪৯ জন আটকাবে না,
              // host-এর RAM-ও ফুলবে না। Receiver checksum mismatch দেখবে।
              this.droppedRelay.add(dropKey);
              this.emitEvent('file-relay-dropped', { fileId: h.fileId, to: h.to });
              break;
            }
            target.conn.send({ type: 'file-chunk', fileId: h.fileId }, encrypt(target.key, plain));
          } else {
            this.droppedRelay.delete(dropKey);
            target.conn.send({ type: 'file-done', fileId: h.fileId });
          }
        }
        break;
      }
    }
  }

  #relayFileOffer(fromId, fromName, h) {
    const offer = { ...h, from: fromId, fromName };
    if (h.to === this.id) {
      this.#onFileOffer(offer, (accept) => {
        const sender = this.members.get(fromId);
        sender?.conn.send({ type: accept ? 'file-accept' : 'file-reject', fileId: h.fileId, to: fromId });
      });
    } else {
      this.members.get(h.to)?.conn.send(offer);
    }
  }

  // ----- chat + files (both roles) -----
  sendChat(text) {
    if (this.room) { // host
      for (const m of this.members.values()) {
        m.conn.send({ type: 'chat', from: this.id, name: this.name }, encrypt(m.key, Buffer.from(text)));
      }
    } else if (this.hostLink) {
      this.hostLink.conn.send({ type: 'chat' }, encrypt(this.hostLink.key, Buffer.from(text)));
    }
    this.emitEvent('chat-sent', { text });
  }

  async sendFile(filePath, to) {
    const stat = fs.statSync(filePath);
    const sha256 = await sha256File(filePath);
    const fileId = crypto.randomUUID().slice(0, 8);
    this.outgoingFiles.set(fileId, { path: filePath, to, size: stat.size, startedAt: null });
    const offer = { type: 'file-offer', fileId, name: path.basename(filePath), size: stat.size, sha256, to };
    if (this.room) this.members.get(to)?.conn.send({ ...offer, from: this.id, fromName: this.name });
    else this.hostLink.conn.send(offer);
    this.emitEvent('file-offer-sent', { fileId, name: offer.name, size: stat.size, sha256, to });
    return fileId;
  }

  #onFileOffer(h, respond) {
    // Real accept prompt: nothing is written until the user accepts.
    this.pendingOffers.set(h.fileId, { offer: h, respond });
    this.emitEvent('file-offer', { fileId: h.fileId, name: h.name, size: h.size, from: h.from, fromName: h.fromName });
    setTimeout(() => {
      if (this.pendingOffers.delete(h.fileId)) {
        respond(false);
        this.emitEvent('file-rejected', { fileId: h.fileId, reason: 'timeout' });
      }
    }, 120000).unref?.();
  }

  acceptFile(fileId) {
    const p = this.pendingOffers.get(fileId);
    if (!p) return false;
    this.pendingOffers.delete(fileId);
    const h = p.offer;
    const safe = path.basename(h.name).replace(/[\/:*?"<>|]/g, '_') || 'file';
    let dest = path.join(this.outputDir, safe);
    if (fs.existsSync(dest)) {
      const ext = path.extname(safe);
      dest = path.join(this.outputDir,
        `${safe.slice(0, safe.length - ext.length)}-${Date.now()}${ext}`);
    }
    this.incomingFiles.set(fileId, {
      name: h.name, size: h.size, sha256: h.sha256, dest,
      stream: fs.createWriteStream(dest), received: 0, startedAt: Date.now(),
    });
    p.respond(true);
    this.emitEvent('file-accepted', { fileId });
    return true;
  }

  rejectFile(fileId) {
    const p = this.pendingOffers.get(fileId);
    if (!p) return false;
    this.pendingOffers.delete(fileId);
    p.respond(false);
    this.emitEvent('file-rejected', { fileId });
    return true;
  }

  async #startFileStream(fileId) {
    const out = this.outgoingFiles.get(fileId);
    if (!out || out.streaming) return;
    out.streaming = true;
    // ৫০ জনে একসাথে ৫০টা stream নয় — host CPU/NIC-এর উপর চাপ সীমিত
    if (this.outStreams >= MAX_OUT_STREAMS) {
      await new Promise((res) => this.outWaiters.push(res));
    }
    this.outStreams++;
    try { await this.#streamFile(fileId, out); }
    finally {
      this.outStreams--;
      this.outWaiters.shift()?.();
    }
  }

  async #streamFile(fileId, out) {
    out.startedAt = Date.now();
    out.sent = 0;
    const sendChunk = async (chunk) => {
      if (this.room) {
        const m = this.members.get(out.to);
        await m.conn.sendAndDrain({ type: 'file-chunk', fileId }, encrypt(m.key, chunk));
      } else {
        await this.hostLink.conn.sendAndDrain(
          { type: 'file-chunk', fileId, to: out.to }, encrypt(this.hostLink.key, chunk));
      }
    };
    let lastEmit = 0;
    for await (const chunk of fs.createReadStream(out.path, { highWaterMark: CHUNK_SIZE })) {
      await sendChunk(chunk);
      out.sent += chunk.length;
      if (Date.now() - lastEmit > 250 || out.sent >= out.size) {
        lastEmit = Date.now();
        this.emitEvent('file-progress', { fileId, direction: 'out',
          done: out.sent, total: out.size });
      }
    }
    if (this.room) this.members.get(out.to)?.conn.send({ type: 'file-done', fileId });
    else this.hostLink.conn.send({ type: 'file-done', fileId, to: out.to });
    this.emitEvent('file-sent', { fileId, size: out.size, ms: Date.now() - out.startedAt });
  }

  #onFileChunk(h, plain) {
    const inc = this.incomingFiles.get(h.fileId);
    if (!inc) return;
    if (!inc.stream.write(plain)) { /* disk ধীর হলেও RAM-এ জমবে না বেশি: chunk ছোট */ }
    inc.received += plain.length;
    if (Date.now() - (inc.lastEmit ?? 0) > 250 || inc.received >= inc.size) {
      inc.lastEmit = Date.now();
      this.emitEvent('file-progress', { fileId: h.fileId, direction: 'in',
        done: inc.received, total: inc.size });
    }
  }

  #onFileDone(h) {
    const inc = this.incomingFiles.get(h.fileId);
    if (!inc) return;
    inc.stream.end(async () => {
      const sha256 = await sha256File(inc.dest);
      this.emitEvent('file-received', {
        fileId: h.fileId, name: inc.name, size: inc.received, expectedSize: inc.size,
        sha256, expectedSha256: inc.sha256, ok: sha256 === inc.sha256 && inc.received === inc.size,
        ms: Date.now() - inc.startedAt, path: inc.dest,
      });
      this.incomingFiles.delete(h.fileId);
    });
  }

  async stop() {
    clearInterval(this.announceTimer);
    try { this.udp?.close(); } catch { /* noop */ }
    for (const m of this.members.values()) m.conn.close();
    for (const p of this.pending.values()) p.conn.close();
    this.hostLink?.conn.close();
    await new Promise((res) => (this.server ? this.server.close(res) : res()));
  }
}
