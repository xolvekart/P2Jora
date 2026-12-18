// Desktop binary test: copy p2jora-linux ALONE into an empty folder, run
// two instances of that single file (host + guest), and drive the real
// HTTP API: UI load, room create, discovery, join + matching code +
// host approval, chat both ways, QR endpoint.
//   node test-desktop.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const alone = fs.mkdtempSync(path.join(os.tmpdir(), 'p2jora-alone-'));
const bin = path.join(alone, 'p2jora-linux');
fs.copyFileSync(path.join(here, 'p2jora-linux'), bin);
fs.chmodSync(bin, 0o755);
console.log(`binary alone in: ${alone} (files: ${fs.readdirSync(alone).join(', ')})`);

let passed = 0, failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  ok ? passed++ : failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startInstance(port, name) {
  const proc = spawn(bin, [], {
    cwd: alone,
    env: { ...process.env, PORT: String(port), P2JORA_NAME: name,
      P2JORA_NO_OPEN: '1', P2JORA_DATA: path.join(alone, `data-${port}`) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  return { proc, port, name, out: () => out, events: [] };
}

async function waitState(inst, pred, label, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const s = await (await fetch(`http://127.0.0.1:${inst.port}/api/state`)).json();
      if (pred(s)) return s;
    } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`timeout: ${label}\n${inst.out()}`);
}
async function action(inst, body) {
  const r = await fetch(`http://127.0.0.1:${inst.port}/api/action`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`action ${body.action}: ${j.error}`);
  return j.state;
}
function listenEvents(inst) {
  fetch(`http://127.0.0.1:${inst.port}/api/events`).then(async (res) => {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (line.startsWith('data: ')) {
          try { inst.events.push(JSON.parse(line.slice(6))); } catch { /* ping */ }
        }
      }
    }
  }).catch(() => {});
}
const coreEvent = (inst, type) =>
  inst.events.find((e) => e.type === 'core' && e.event?.type === type)?.event;
async function waitEvent(inst, type, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const ev = coreEvent(inst, type);
    if (ev) return ev;
    await sleep(200);
  }
  throw new Error(`timeout waiting event ${type} on ${inst.name}`);
}

const host = startInstance(8977, 'Desktop-Host');
const guest = startInstance(8978, 'Desktop-Guest');
try {
  const hs = await waitState(host, (s) => s.me?.name === 'Desktop-Host', 'host up');
  check('host binary starts alone, state API answers', true, `device ${hs.me.name}`);
  check('console banner shows LAN address + firewall note',
    host.out().includes('P2Jora is running') && host.out().includes('Firewall'),
    host.out().split('\n').filter((l) => l.includes('Other PCs')).join(' ') || 'no LAN ip line');

  const html = await (await fetch(`http://127.0.0.1:${host.port}/`)).text();
  check('UI loads from embedded index.html', html.includes('P2Jora') && html.length > 20000,
    `${html.length} bytes`);

  listenEvents(host); listenEvents(guest);
  await waitState(guest, (s) => s.me?.name === 'Desktop-Guest', 'guest up');

  const created = await action(host, { action: 'create-room' });
  check('host creates room in 1 action', !!created.code, `code ${created.code}`);

  const qr = await (await fetch(
    `http://127.0.0.1:${host.port}/api/qr.svg?text=${encodeURIComponent(created.shareLink)}`)).text();
  check('real QR SVG generated', qr.startsWith('<svg') && qr.includes('<path'),
    `${qr.length} bytes`);

  await action(guest, { action: 'discover' });
  const seen = await waitState(guest, (s) => s.nearby.length > 0, 'guest discovery');
  check('guest discovers host room (no code/scan)', true,
    seen.nearby.map((r) => r.roomName).join(', '));

  await action(guest, { action: 'join', roomId: seen.nearby[0].roomId });
  const guestPending = await waitEvent(guest, 'join-pending');
  const hostRequest = await waitEvent(host, 'join-request');
  check('matching code identical on both',
    guestPending.matchingCode === hostRequest.matchingCode,
    `guest ${guestPending.matchingCode} = host ${hostRequest.matchingCode}`);

  await action(host, { action: 'approve', guestId: hostRequest.guestId });
  const joined = await waitState(guest, (s) => s.inRoom, 'guest joined');
  check('guest in room after host Allow', joined.members.length === 2,
    joined.members.map((m) => m.name).join(' + '));

  await action(host, { action: 'chat', text: 'Assalamu alaikum, desktop theke' });
  const chat1 = await waitEvent(guest, 'chat');
  check('message host -> guest', chat1.text.includes('desktop theke'), chat1.text);
  await action(guest, { action: 'chat', text: 'Wa alaikum assalam, peyechi' });
  const t0 = Date.now();
  let chat2 = null;
  while (Date.now() - t0 < 10000 && !chat2) {
    chat2 = host.events.find((e) => e.type === 'core' &&
      e.event?.type === 'chat' && e.event.text.includes('peyechi'))?.event;
    if (!chat2) await sleep(200);
  }
  check('message guest -> host', !!chat2, chat2?.text || 'not received');
} catch (e) {
  check('flow completed without exception', false, String(e.message || e));
} finally {
  host.proc.kill(); guest.proc.kill();
  await sleep(500);
}
console.log(`\nSUMMARY: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
