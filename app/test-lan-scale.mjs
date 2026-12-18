// LAN scale test — computer lab simulation: 1 host + N guests (default 30)
// একই machine-এ simulated instance, internet নেই, শুধু localhost TCP probe
// discovery (VM-তে UDP broadcast প্রমাণ হয় না, সেটা আসল lab test-এ বাকি)।
// যাচাই: সবাই join (host approval), member list, host text সবার কাছে,
// guest text সবার কাছে, host file সবার কাছে checksum সহ,
// guest file সবার কাছে (host relay) checksum সহ।
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Peer } from './core.mjs';

const N = Number(process.argv[2] || 30);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p2jora-scale-'));
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  cond ? pass++ : fail++;
};
const waitFor = (peer, type, pred = () => true, ms = 60000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`timeout ${type} on ${peer.name}`)), ms);
  const on = (ev) => { if (ev.type === type && pred(ev)) { clearTimeout(t); peer.off('event', on); resolve(ev); } };
  peer.on('event', on);
});

const peers = [];
try {
  const host = new Peer({ name: 'LabHost', outputDir: path.join(tmp, 'host') });
  peers.push(host);
  await host.start();
  host.createRoom('Lab Room');
  const guests = [];
  for (let i = 1; i <= N; i++) {
    const g = new Peer({ name: `LabPC-${i}`, outputDir: path.join(tmp, `g${i}`) });
    peers.push(g); guests.push(g);
    await g.start();
  }
  check(`${N + 1}টা instance start (port range)`, peers.every((p) => p.port), `ports ${peers[0].port}..${peers[N].port}`);

  // সব guest একসাথে discover + join, host একে একে approve (আসল lab-এর মতোই)
  const t0 = Date.now();
  const approvals = [];
  host.on('event', (ev) => { if (ev.type === 'join-request') approvals.push(ev); });
  // আসল UI প্রতি ৩ সেকেন্ডে discover করে — test-ও retry করে, ১০ জন করে batch
  const joinOne = async (g) => {
    let room = null;
    for (let i = 0; i < 8 && !room; i++) {
      const rooms = await g.discover();
      room = rooms.find((r) => r.hostId === host.id);
      if (!room) await new Promise((r) => setTimeout(r, 300));
    }
    if (!room) throw new Error(`${g.name} room পায়নি`);
    const joined = waitFor(g, 'joined');
    await g.join(room.roomId);
    return joined;
  };
  const joinPromises = (async () => {
    for (let i = 0; i < guests.length; i += 10) {
      await Promise.all(guests.slice(i, i + 10).map(joinOne));
    }
  })();
  // approval গুলো আসতে থাকলে approve করো
  const approveLoop = (async () => {
    let approved = 0;
    while (approved < N) {
      while (approvals.length) { host.approve(approvals.shift().guestId); approved++; }
      await new Promise((r) => setTimeout(r, 20));
    }
  })();
  await Promise.all([joinPromises, approveLoop]);
  check(`সব ${N} guest join (host approval সহ)`, host.members.size === N,
    `${Date.now() - t0}ms, memberCount=${host.members.size + 1}`);
  check('শেষ guest-এর member list পূর্ণ',
    guests[N - 1].hostLink.members.length === N + 1,
    `${guests[N - 1].hostLink.members.length} জন`);

  // Host text -> সবাই
  const hostText = guests.map((g) => waitFor(g, 'chat', (ev) => ev.text === 'lab-text-host'));
  host.sendChat('lab-text-host');
  await Promise.all(hostText);
  check(`host text ${N} জনের কাছে`, true);

  // Guest-1 text -> host + বাকি সব guest (relay)
  const guestText = [waitFor(host, 'chat', (ev) => ev.text === 'lab-text-guest'),
    ...guests.slice(1).map((g) => waitFor(g, 'chat', (ev) => ev.text === 'lab-text-guest'))];
  guests[0].sendChat('lab-text-guest');
  await Promise.all(guestText);
  check(`guest text host + ${N - 1} guest-এর কাছে (relay)`, true);

  // File: host -> সবাই, তারপর guest-1 -> সবাই (relay)
  const data = crypto.randomBytes(512 * 1024);
  const src = path.join(tmp, 'lab-file.bin');
  fs.writeFileSync(src, data);
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  for (const p of peers) p.on('event', (ev) => { if (ev.type === 'file-offer') p.acceptFile(ev.fileId); });

  let t = Date.now();
  const hostFile = guests.map((g) => waitFor(g, 'file-received', (ev) => ev.name === 'lab-file.bin', 120000));
  for (const id of host.members.keys()) await host.sendFile(src, id);
  const hostGot = await Promise.all(hostFile);
  check(`host file ${N} জনের কাছে checksum সহ`,
    hostGot.every((ev) => ev.ok && ev.sha256 === sha), `${Date.now() - t}ms`);

  t = Date.now();
  const guestFile = [waitFor(host, 'file-received', (ev) => ev.name === 'lab-file.bin', 120000),
    ...guests.slice(1).map((g) => waitFor(g, 'file-received', (ev) => ev.name === 'lab-file.bin', 120000))];
  const targets = [host.id, ...guests.slice(1).map((g) => g.id)];
  for (const id of targets) await guests[0].sendFile(src, id);
  const guestGot = await Promise.all(guestFile);
  check(`guest file host + ${N - 1} জনের কাছে checksum সহ (relay)`,
    guestGot.every((ev) => ev.ok && ev.sha256 === sha), `${Date.now() - t}ms`);

  // একজন guest হঠাৎ বন্ধ হলে host-এর list থেকে সরে যাবে
  const left = waitFor(host, 'member-left', (ev) => ev.memberId === guests[N - 1].id, 10000);
  await guests[N - 1].stop();
  await left;
  check('guest বন্ধ হলে member list থেকে সরে যায়', host.members.size === N - 1);
} catch (e) {
  check('scale flow', false, e.message);
} finally {
  for (const p of peers) { try { await p.stop(); } catch { /* noop */ } }
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`SUMMARY: ${pass}/${pass + fail} passed (${N} guests + 1 host)`);
process.exit(fail ? 1 : 0);
