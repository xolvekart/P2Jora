// Automated proof: 3 devices in one offline room + 1 stranger kept out.
// Spawns real processes (host + 2 guests + stranger) on this machine and
// drives the full flow over real sockets. Prints PASS/FAIL per step.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { sha256File } from './core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outRoot = path.join(here, 'test-output');
fs.rmSync(outRoot, { recursive: true, force: true });

let passed = 0, failed = 0;
function check(label, cond, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${label}${detail ? ' — ' + detail : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

class Device {
  constructor(name) {
    this.name = name;
    this.events = [];
    this.waiters = [];
    this.proc = spawn('node', [path.join(here, 'run-node.mjs'), name, path.join(outRoot, name)],
      { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    this.proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const e = JSON.parse(line);
        this.events.push(e);
        this.waiters = this.waiters.filter((w) => !w(e));
      }
    });
  }
  send(cmd) { this.proc.stdin.write(JSON.stringify(cmd) + '\n'); }
  waitFor(type, pred = () => true, timeoutMs = 10000) {
    const hit = this.events.find((e) => e.type === type && pred(e));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name}: timeout waiting for ${type}`)), timeoutMs);
      this.waiters.push((e) => {
        if (e.type === type && pred(e)) { clearTimeout(timer); resolve(e); return true; }
        return false;
      });
    });
  }
  async quit() { try { this.send({ cmd: 'quit' }); } catch { /* noop */ } }
}

const t0 = Date.now();
const host = new Device('LabPC-Host');
const guest1 = new Device('LabPC-2');
const guest2 = new Device('Phone-Guest');
const stranger = new Device('Stranger-PC');
const devices = [host, guest1, guest2, stranger];

try {
  const ready = await Promise.all(devices.map((d) => d.waitFor('ready')));
  console.log(`\n== 4 devices started (ports ${ready.map((r) => r.port).join(', ')}) ==`);

  console.log('\n== Step 1: host opens a room, guests discover it (no code, no scan) ==');
  host.send({ cmd: 'create-room', roomName: 'Lab Room' });
  const created = await host.waitFor('room-created');
  const roomId = created.room.roomId;
  guest1.send({ cmd: 'discover' });
  const disc = await guest1.waitFor('discovered');
  const udpErr = host.events.find((e) => e.type === 'discovery-udp-error');
  console.log(`  note: UDP announce in this VM -> ${udpErr ? udpErr.message : 'no error reported'} (discovery proven via TCP probe)`);
  check('guest1 discovers the room', disc.rooms.some((r) => r.roomId === roomId),
    `rooms seen: ${disc.rooms.map((r) => r.roomName).join(', ')}`);

  console.log('\n== Step 2: join with matching code + host approval ==');
  guest1.send({ cmd: 'join', roomId });
  const [pending, request] = await Promise.all([
    guest1.waitFor('join-pending'),
    host.waitFor('join-request', (e) => e.deviceName === 'LabPC-2'),
  ]);
  check('matching code identical on both screens', pending.matchingCode === request.matchingCode,
    `code ${pending.matchingCode}`);
  host.send({ cmd: 'approve', guestId: request.guestId });
  const joined1 = await guest1.waitFor('joined');
  check('guest1 joined after approval', joined1.members.length === 2,
    `members: ${joined1.members.map((m) => m.name).join(', ')}`);

  console.log('\n== Step 3: stranger is denied by host ==');
  stranger.send({ cmd: 'discover' });
  await stranger.waitFor('discovered');
  stranger.send({ cmd: 'join', roomId });
  const sReq = await host.waitFor('join-request', (e) => e.deviceName === 'Stranger-PC');
  host.send({ cmd: 'deny', guestId: sReq.guestId });
  const sDenied = await stranger.waitFor('join-denied');
  check('stranger join denied', sDenied.reason === 'denied-by-host');

  console.log('\n== Step 4: third device joins (3 in room) ==');
  guest2.send({ cmd: 'discover' });
  await guest2.waitFor('discovered');
  guest2.send({ cmd: 'join', roomId });
  const g2Req = await host.waitFor('join-request', (e) => e.deviceName === 'Phone-Guest');
  host.send({ cmd: 'approve', guestId: g2Req.guestId });
  const joined2 = await guest2.waitFor('joined');
  check('guest2 joined, 3 members total', joined2.members.length === 3,
    `members: ${joined2.members.map((m) => m.name).join(', ')}`);
  const hostId = joined2.members.find((m) => m.host).id;
  const guest1Id = joined2.members.find((m) => m.name === 'LabPC-2').id;
  const guest2Id = joined2.members.find((m) => m.name === 'Phone-Guest').id;

  console.log('\n== Step 5: room lock blocks new joins ==');
  host.send({ cmd: 'lock' });
  await host.waitFor('room-locked');
  stranger.send({ cmd: 'discover' });
  await stranger.waitFor('discovered', () => true);
  stranger.events = stranger.events.filter((e) => e.type !== 'join-denied');
  stranger.send({ cmd: 'join', roomId });
  const lockedDenied = await stranger.waitFor('join-denied');
  check('locked room rejects join', lockedDenied.reason === 'locked');

  console.log('\n== Step 6: encrypted room messages, all directions ==');
  guest1.send({ cmd: 'chat', text: 'Assalamu alaikum, file ta pathacchi' });
  const [hostGot, g2Got] = await Promise.all([
    host.waitFor('chat', (e) => e.from === guest1Id),
    guest2.waitFor('chat', (e) => e.from === guest1Id),
  ]);
  check('guest1 message reached host + guest2', hostGot.text === g2Got.text, `"${hostGot.text}"`);
  host.send({ cmd: 'chat', text: 'Peyechi, ekhon boro file ta nao' });
  const g1Got = await guest1.waitFor('chat', (e) => e.from === hostId);
  check('host message reached guest1', g1Got.text.includes('boro file'));
  guest2.send({ cmd: 'chat', text: 'Phone thekeo message jay' });
  const hostGot2 = await host.waitFor('chat', (e) => e.from === guest2Id);
  check('guest2 message reached host', hostGot2.text.includes('Phone'));

  console.log('\n== Step 7: photo/image file guest1 -> host ==');
  const photoSrc = path.resolve(here, '../../p2jora-test/landing.png');
  const photoSha = await sha256File(photoSrc);
  const photoSize = fs.statSync(photoSrc).size;
  guest1.send({ cmd: 'send-file', path: photoSrc, to: hostId });
  const photoRx = await host.waitFor('file-received', (e) => e.name === 'landing.png', 20000);
  check('photo received intact', photoRx.ok && photoRx.sha256 === photoSha,
    `${photoSize} bytes, sha256 match, ${photoRx.ms} ms`);

  console.log('\n== Step 8: big file (8 MB) host -> guest2 ==');
  const bigPath = path.join(outRoot, 'big-test.bin');
  fs.mkdirSync(outRoot, { recursive: true });
  fs.writeFileSync(bigPath, crypto.randomBytes(8 * 1024 * 1024));
  const bigSha = await sha256File(bigPath);
  host.send({ cmd: 'send-file', path: bigPath, to: guest2Id });
  const bigRx = await guest2.waitFor('file-received', (e) => e.name === 'big-test.bin', 30000);
  check('8 MB file received intact', bigRx.ok && bigRx.sha256 === bigSha,
    `${bigRx.size} bytes in ${bigRx.ms} ms (${(bigRx.size / 1048576 / (bigRx.ms / 1000)).toFixed(1)} MB/s on loopback)`);

  console.log('\n== Step 9: file guest2 -> guest1 (relayed through host) ==');
  const notePath = path.join(outRoot, 'note.txt');
  fs.writeFileSync(notePath, 'P2Jora offline relay test\n'.repeat(500));
  const noteSha = await sha256File(notePath);
  guest2.send({ cmd: 'send-file', path: notePath, to: guest1Id });
  const noteRx = await guest1.waitFor('file-received', (e) => e.name === 'note.txt', 20000);
  check('relayed file received intact', noteRx.ok && noteRx.sha256 === noteSha, `${noteRx.size} bytes`);
} catch (e) {
  failed++;
  console.log(`\n  FAIL  unexpected error: ${e.message}`);
} finally {
  for (const d of devices) await d.quit();
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
  console.log(`\n== SUMMARY: ${passed} passed, ${failed} failed, total ${((Date.now() - t0) / 1000).toFixed(1)}s ==`);
}
