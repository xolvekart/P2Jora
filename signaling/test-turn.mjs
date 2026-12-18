// TEST-ONLY minimal TURN-over-TCP relay.
//
// Why this exists: the build VM's sandbox blocks UDP sends (EPERM), so
// two browsers on this machine cannot do a direct WebRTC ICE check.
// A TURN relay over TCP lets the local test prove the full online flow
// (and the TURN config path in the signaling server) anyway.
// This is NOT a production TURN server: it does not verify credentials
// and only relays between allocations on itself. Production: coturn
// with TURN_SECRET (see README.md).
import net from 'node:net';
import crypto from 'node:crypto';

const PORT = Number(process.env.TURN_PORT || 3478);
const MAGIC = 0x2112a442;
let nextRelayPort = 50000;
const allocations = new Map(); // relayPort -> client

function attr(type, value) {
  const pad = (4 - (value.length % 4)) % 4;
  const b = Buffer.alloc(4 + value.length + pad);
  b.writeUInt16BE(type, 0);
  b.writeUInt16BE(value.length, 2);
  value.copy(b, 4);
  return b;
}
function xorAddress(ip, port) {
  const b = Buffer.alloc(8);
  b[1] = 1;
  b.writeUInt16BE(port ^ 0x2112, 2);
  const parts = ip.split('.').map(Number);
  const magic = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
  for (let i = 0; i < 4; i++) b[4 + i] = parts[i] ^ magic[i];
  return b;
}
function decodeXorAddress(v) {
  const port = v.readUInt16BE(2) ^ 0x2112;
  const magic = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
  const ip = [0, 1, 2, 3].map((i) => v[4 + i] ^ magic[i]).join('.');
  return { ip, port };
}
function stun(type, txn, attrs) {
  const body = Buffer.concat(attrs);
  const b = Buffer.alloc(20 + body.length);
  b.writeUInt16BE(type, 0);
  b.writeUInt16BE(body.length, 2);
  b.writeUInt32BE(MAGIC, 4);
  txn.copy(b, 8);
  body.copy(b, 20);
  return b;
}
// Long-term credential integrity: Chromium rejects Allocate success
// without MESSAGE-INTEGRITY. Key = MD5(username:realm:password), where
// password is the ephemeral credential the signaling server minted
// from TURN_SECRET (same secret passed to this test relay).
function signedStun(type, txn, attrs, username) {
  const password = process.env.TURN_SECRET
    ? crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64')
    : (process.env.TURN_PASSWORD || 'test');
  const key = crypto.createHash('md5')
    .update(`${username}:p2jora-test:${password}`).digest();
  const body = Buffer.concat(attrs);
  const head = Buffer.alloc(20);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(body.length + 24, 2); // includes MI attr, not fingerprint
  head.writeUInt32BE(MAGIC, 4);
  txn.copy(head, 8);
  const mac = crypto.createHmac('sha1', key)
    .update(Buffer.concat([head, body])).digest();
  return Buffer.concat([head, body, attr(0x0008, mac)]);
}
function parseAttrs(msg) {
  const out = new Map();
  let off = 20;
  while (off + 4 <= msg.length) {
    const type = msg.readUInt16BE(off);
    const len = msg.readUInt16BE(off + 2);
    if (!out.has(type)) out.set(type, []);
    out.get(type).push(msg.subarray(off + 4, off + 4 + len));
    off += 4 + len + ((4 - (len % 4)) % 4);
  }
  return out;
}
function deliver(fromClient, peerPort, data) {
  const target = allocations.get(peerPort);
  if (!target) return;
  // ChannelData if the target bound a channel for the sender.
  for (const [channel, p] of target.channels) {
    if (p === fromClient.relayPort) {
      const pad = (4 - (data.length % 4)) % 4;
      const b = Buffer.alloc(4 + data.length + pad);
      b.writeUInt16BE(channel, 0);
      b.writeUInt16BE(data.length, 2);
      data.copy(b, 4);
      target.socket.write(b);
      return;
    }
  }
  const txn = Buffer.alloc(12);
  target.socket.write(stun(0x0017, txn, [
    attr(0x0012, xorAddress('127.0.0.1', fromClient.relayPort)),
    attr(0x0013, data),
  ]));
}

const server = net.createServer((socket) => {
  const client = { socket, relayPort: null, channels: new Map(), buf: Buffer.alloc(0) };
  socket.on('data', (d) => {
    client.buf = Buffer.concat([client.buf, d]);
    for (;;) {
      if (client.buf.length < 4) break;
      const first = client.buf.readUInt16BE(0);
      if ((first & 0xc000) === 0x4000) { // ChannelData
        const len = client.buf.readUInt16BE(2);
        const total = 4 + len + ((4 - (len % 4)) % 4);
        if (client.buf.length < total) break;
        const data = client.buf.subarray(4, 4 + len);
        const peerPort = client.channels.get(first);
        if (peerPort) deliver(client, peerPort, Buffer.from(data));
        client.buf = client.buf.subarray(total);
      } else { // STUN
        const len = client.buf.readUInt16BE(2);
        const total = 20 + len;
        if (client.buf.length < total) break;
        handle(client, client.buf.subarray(0, total));
        client.buf = client.buf.subarray(total);
      }
    }
  });
  const cleanup = () => {
    if (client.relayPort) allocations.delete(client.relayPort);
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

function handle(client, msg) {
  const type = msg.readUInt16BE(0);
  const txn = msg.subarray(8, 20);
  const attrs = parseAttrs(msg);
  if(process.env.TURN_DEBUG)console.log('turn req',type.toString(16),'relay',client.relayPort,'attrs',[...attrs.keys()].map(k=>k.toString(16)));
  const authed = attrs.has(0x0006) && attrs.has(0x0008); // USERNAME + MI
  const username = attrs.get(0x0006)?.[0]?.toString() || '';
  const needAuth = (errType) => {
    const err = Buffer.alloc(4);
    err[2] = 4; err[3] = 1; // 401
    client.socket.write(stun(errType, txn, [
      attr(0x0009, Buffer.concat([err, Buffer.from('Unauthorized')])),
      attr(0x0014, Buffer.from('p2jora-test')),
      attr(0x0015, Buffer.from('p2joratestnonce')),
      attr(0x8022, Buffer.from('p2jora-test-turn')),
    ]));
  };
  switch (type) {
    case 0x0003: { // Allocate
      if (!authed) return needAuth(0x0113);
      if (!client.relayPort) {
        client.relayPort = nextRelayPort++;
        allocations.set(client.relayPort, client);
      }
      const life = Buffer.alloc(4); life.writeUInt32BE(600, 0);
      client.socket.write(signedStun(0x0103, txn, [
        attr(0x0016, xorAddress('127.0.0.1', client.relayPort)),
        attr(0x0020, xorAddress('127.0.0.1', client.socket.remotePort || 0)),
        attr(0x000d, life),
        attr(0x8022, Buffer.from('p2jora-test-turn')),
      ], username));
      break;
    }
    case 0x0004: { // Refresh
      if (!authed) return needAuth(0x0114);
      const life = Buffer.alloc(4); life.writeUInt32BE(600, 0);
      client.socket.write(signedStun(0x0104, txn, [attr(0x000d, life)], username));
      break;
    }
    case 0x0008: // CreatePermission
      if (!authed) return needAuth(0x0118);
      client.socket.write(signedStun(0x0108, txn, [], username));
      break;
    case 0x0009: { // ChannelBind
      if (!authed) return needAuth(0x0119);
      const ch = attrs.get(0x000c)?.[0]?.readUInt16BE(0);
      const peer = attrs.get(0x0012)?.[0];
      if (ch && peer) client.channels.set(ch, decodeXorAddress(peer).port);
      client.socket.write(signedStun(0x0109, txn, [], username));
      break;
    }
    case 0x0016: { // Send indication
      const peer = attrs.get(0x0012)?.[0];
      const data = attrs.get(0x0013)?.[0];
      if (peer && data) deliver(client, decodeXorAddress(peer).port, Buffer.from(data));
      break;
    }
    default:
      break; // ignore Binding etc.
  }
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`test TURN (TCP) relay on 127.0.0.1:${PORT}`);
});
