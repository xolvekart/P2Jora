// P2Jora two-browser proof: two separate browser contexts (separate
// profile/storage, like two devices) + a third stranger context, driven
// through the real UI. Screenshots per step in screenshots/two-browser/.
// Run: node test-two-browser.mjs
import { chromium } from '/home/hatch/workspace/p2jora-test/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'screenshots', 'two-browser');
fs.mkdirSync(shots, { recursive: true });
const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
const checks = [];
const ok = (name, cond, extra = '') => {
  checks.push([name, !!cond, extra]);
  console.log(`[${elapsed()}] ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const digits = (t) => t.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');

const instances = [
  { port: 8987, name: 'Browser1-Host' },
  { port: 8988, name: 'Browser2-Guest' },
  { port: 8989, name: 'Browser3-Stranger' },
];
const procs = instances.map(({ port, name }) => spawn('node', ['server.mjs'], {
  cwd: here,
  env: { ...process.env, PORT: String(port), P2JORA_NAME: name,
    P2JORA_DATA: `/tmp/p2jora-two-browser-${port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
}));
for (const p of procs) p.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
await new Promise((r) => setTimeout(r, 1500));

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
const errors = [];
async function page(port) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`port${port}: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`port${port}: ${String(e)}`));
  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  return p;
}
const shot = (p, name) => p.screenshot({ path: path.join(shots, name) });

try {
  const host = await page(8987);
  const guest = await page(8988);

  // 1. Host: 1 tap room create; code + QR + share link visible.
  ok('Browser1 host: create button visible on entry', await host.locator('#createBtn').isVisible());
  await host.click('#createBtn');
  await host.waitForSelector('#roomView:not([hidden])');
  const code = (await host.locator('#roomCode').innerText()).trim();
  const shareLink = await host.locator('#shareLink').inputValue();
  await host.waitForFunction(() => {
    const img = document.getElementById('qrImg');
    return img && img.complete && img.naturalWidth > 0;
  });
  ok('Browser1: room created in 1 tap, code+QR+share link shown',
    /^[A-Z2-9]{6}$/.test(code) && shareLink.includes('join=' + code),
    `code=${code} link=${shareLink}`);
  await shot(host, '01-host-room-created.png');

  // 2. Guest sees room in radar node, no code typed, no scan.
  await guest.waitForSelector('[data-room]', { timeout: 15000 });
  const nearbyText = await guest.locator('#nearby').innerText();
  ok('Browser2 guest: host room in radar node (no code/scan)',
    nearbyText.includes('Browser1-Host'), nearbyText.split('\n').join(' | '));
  await shot(guest, '02-guest-nearby-list.png');

  // 3. Guest joins; same 4-digit matching code on both browsers.
  await guest.click('[data-room]');
  await guest.waitForSelector('#waiting:not([hidden])', { timeout: 10000 });
  await host.waitForSelector('#approval:not([hidden])', { timeout: 10000 });
  const guestCode = digits(await guest.locator('#waitCode').innerText());
  const hostCode = digits(await host.locator('#apCode').innerText());
  ok('matching code identical in both browsers',
    guestCode.length === 4 && guestCode === hostCode,
    `guest=${guestCode} host=${hostCode}`);
  await shot(guest, '03a-guest-matching-code.png');
  await shot(host, '03b-host-approval.png');

  // 4. Host Allows; guest enters; device lists update both sides.
  await host.click('#allowBtn');
  await guest.waitForSelector('#roomView:not([hidden])', { timeout: 10000 });
  await host.waitForFunction(() =>
    document.getElementById('devices').innerText.includes('Browser2-Guest'));
  ok('host Allow: guest in room, host device list updated', true);
  ok('guest device list shows host',
    (await guest.locator('#devices').innerText()).includes('Browser1-Host'));
  await shot(host, '04a-host-both-in-room.png');
  await shot(guest, '04b-guest-both-in-room.png');

  // 5. Messages both ways.
  await host.fill('#msgInput', 'Host theke message: file pathao');
  await host.click('#sendForm button');
  await guest.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('Host theke message'));
  ok('message host -> guest delivered', true);
  await guest.fill('#msgInput', 'Guest theke message: pathacchi');
  await guest.click('#sendForm button');
  await host.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('Guest theke message'));
  ok('message guest -> host delivered', true);
  await shot(host, '05a-host-messages.png');
  await shot(guest, '05b-guest-messages.png');

  // 6. File: guest sends a photo file, host auto-receive (no approval), progress,
  //    checksum + download byte-identical.
  const photo = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crypto.randomBytes(4 * 1024 * 1024),
  ]);
  const photoSha = crypto.createHash('sha256').update(photo).digest('hex');
  await guest.setInputFiles('#fileInput',
    { name: 'photo-two-browser.png', mimeType: 'image/png', buffer: photo });
  await host.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('photo-two-browser.png'),
    null, { timeout: 10000 });
  ok('host auto-receives file, no approval prompt',
    await host.evaluate(() => !document.getElementById('fileOffer')));
  await shot(host, '06-host-file-auto-receive.png');
  await shot(host, '07a-host-transfer-progress.png').catch(() => {});
  await host.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('checksum মিলেছে'),
    null, { timeout: 30000 });
  ok('file received, UI reports checksum match',
    true, `photo-two-browser.png ${photo.length} bytes sha256=${photoSha.slice(0, 16)}…`);
  const dlHref = await host.locator('#xfers a').first().getAttribute('href');
  const dl = await fetch(`http://127.0.0.1:8987${dlHref}`);
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  ok('downloaded file byte-identical (SHA-256)',
    crypto.createHash('sha256').update(dlBuf).digest('hex') === photoSha,
    `${dlBuf.length} bytes`);
  await guest.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('পাঠানো হয়ে গেছে'));
  ok('guest UI shows transfer complete', true);
  await shot(host, '07b-host-transfer-complete.png');
  await shot(guest, '07c-guest-transfer-complete.png');

  // 7. Room lock blocks a third browser context.
  const stranger = await page(8989);
  await host.click('#roomMenuBtn');
  await host.click('#lockSw');
  await host.waitForFunction(() =>
    document.getElementById('lockSw').getAttribute('aria-checked') === 'true');
  ok('room lock turned on by host', true);
  await stranger.waitForSelector('[data-room]', { timeout: 15000 });
  await shot(stranger, '08a-stranger-sees-locked-room.png');
  await stranger.click('[data-room]');
  await stranger.waitForTimeout(3000);
  ok('locked room: third browser cannot join, no approval prompt on host',
    await stranger.locator('#roomView').isHidden() &&
    await host.locator('#approval').isHidden());
  await shot(stranger, '08b-stranger-blocked-by-lock.png');
  await shot(host, '08c-host-lock-on.png');
} finally {
  await browser.close().catch(() => {});
  for (const p of procs) p.kill();
}

const fail = checks.filter(([, pass]) => !pass).length;
console.log('console/page errors:', errors.length ? errors : 'none');
console.log(`SUMMARY: ${checks.length - fail}/${checks.length} passed, total ${elapsed()}`);
process.exit(fail || errors.length ? 1 : 0);
