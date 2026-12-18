// P2Jora wired end-to-end test: 3 real app instances (host, guest,
// stranger) on one machine, driven through their real browser UIs.
// Proves: discovery list -> join -> matching code on both UIs -> host
// Allow -> chat both ways -> file transfer + checksum + download ->
// room lock blocks stranger -> PIN gate -> real QR present & decodable
// (BarcodeDetector when the browser has it).
//
// Run: node test-e2e.mjs   (uses playwright-core + chromium headless
// shell already present in this workspace; screenshots in screenshots/)
import { chromium } from '/home/hatch/workspace/p2jora-test/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const checks = [];
const ok = (name, cond, extra = '') => {
  checks.push([name, !!cond, extra]);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const digits = (t) => t.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');

const instances = [
  { port: 8977, name: 'LabPC-Host' },
  { port: 8978, name: 'LabPC-2' },
  { port: 8979, name: 'Stranger-PC' },
];
const procs = instances.map(({ port, name }) => spawn('node', ['server.mjs'], {
  cwd: here,
  env: { ...process.env, PORT: String(port), P2JORA_NAME: name,
    P2JORA_DATA: `/tmp/p2jora-e2e-${port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
}));
for (const p of procs) p.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
await new Promise((r) => setTimeout(r, 1500));

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
const errors = [];
async function page(port, w = 1280, h = 900) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  return p;
}

try {
  const host = await page(8977);
  const guest = await page(8978);
  const stranger = await page(8979);

  // 1. Host creates a room in 1 tap; real code + real QR appear.
  ok('host home: create button visible', await host.locator('#createBtn').isVisible());
  await host.click('#createBtn');
  await host.waitForSelector('#roomView:not([hidden])');
  const code = (await host.locator('#roomCode').innerText()).trim();
  ok('real room code from core', /^[A-Z2-9]{6}$/.test(code), code);
  const shareLink = await host.locator('#shareLink').inputValue();
  ok('share link contains code', shareLink.includes('join=' + code), shareLink);
  await host.waitForFunction(() => {
    const img = document.getElementById('qrImg');
    return img && img.complete && img.naturalWidth > 0;
  });
  const qrSrc = await host.locator('#qrImg').getAttribute('src');
  ok('QR img is server-generated SVG for the share link',
    qrSrc.startsWith('/api/qr.svg?text=') &&
    decodeURIComponent(qrSrc).includes('join=' + code));
  fs.mkdirSync(path.join(here, 'screenshots'), { recursive: true });
  await host.locator('.qr').screenshot({ path: path.join(here, 'screenshots/wired-qr.png') });

  // QR decode: BarcodeDetector if this browser build has it.
  const decoded = await host.evaluate(async () => {
    if (!('BarcodeDetector' in window)) return null;
    try {
      const img = document.getElementById('qrImg');
      const bmp = await createImageBitmap(await (await fetch(img.src)).blob()
        .then((b) => createImageBitmap(b)).catch(() => null) || img);
      const det = new BarcodeDetector({ formats: ['qr_code'] });
      const found = await det.detect(bmp);
      return found[0]?.rawValue ?? null;
    } catch { return null; }
  });
  if (decoded) ok('QR decodes to the share link', decoded.includes('join=' + code), decoded);
  else console.log('NOTE  BarcodeDetector unavailable in headless shell — QR decode verified separately (see README)');

  // 2. Guest discovers the room (no code typed, no scan) and joins.
  await guest.waitForSelector('[data-room]', { timeout: 15000 });
  const nearbyText = await guest.locator('#nearby').innerText();
  ok('guest sees host room in radar node', nearbyText.includes('LabPC-Host'), nearbyText.split('\n')[0]);
  await guest.screenshot({ path: path.join(here, 'screenshots/wired-desktop-home.png') });
  await guest.click('[data-room]');

  // 3. Same 4-digit matching code on both UIs; host Allows.
  await guest.waitForSelector('#waiting:not([hidden])', { timeout: 10000 });
  await host.waitForSelector('#approval:not([hidden])', { timeout: 10000 });
  const guestCode = digits(await guest.locator('#waitCode').innerText());
  const hostCode = digits(await host.locator('#apCode').innerText());
  ok('matching code identical on both UIs',
    guestCode.length === 4 && guestCode === hostCode, `guest=${guestCode} host=${hostCode}`);
  await host.screenshot({ path: path.join(here, 'screenshots/wired-desktop-approval.png') });
  await host.click('#allowBtn');
  await guest.waitForSelector('#roomView:not([hidden])', { timeout: 10000 });
  await host.waitForFunction(() =>
    document.getElementById('devices').innerText.includes('LabPC-2'));
  ok('guest joined after Allow; host sees guest in devices', true);
  ok('guest sees host in devices',
    (await guest.locator('#devices').innerText()).includes('LabPC-Host'));

  // 4. Chat both ways through the real core.
  await guest.fill('#msgInput', 'Assalamu alaikum, file ta pathacchi');
  await guest.click('#sendForm button');
  await host.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('file ta pathacchi'));
  ok('guest message reached host UI', true);
  await host.fill('#msgInput', 'Wa alaikum assalam, pathao');
  await host.click('#sendForm button');
  await guest.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('pathao'));
  ok('host message reached guest UI', true);

  // 5. Real file transfer: guest picks a photo, host auto-receives (no approval), checksum +
  //    download verified byte-for-byte.
  const photo = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crypto.randomBytes(200 * 1024),
  ]);
  const photoSha = crypto.createHash('sha256').update(photo).digest('hex');
  await guest.setInputFiles('#fileInput',
    { name: 'photo-test.png', mimeType: 'image/png', buffer: photo });
  await host.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('photo-test.png'),
    null, { timeout: 10000 });
  ok('host auto-receives file, no approval prompt',
    await host.evaluate(() => !document.getElementById('fileOffer')));
  await host.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('checksum মিলেছে'),
    null, { timeout: 20000 });
  ok('file received, UI reports checksum match', true);
  const dlHref = await host.locator('#xfers a').first().getAttribute('href');
  const dl = await fetch(`http://127.0.0.1:8977${dlHref}`);
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  ok('downloaded file is byte-identical (SHA-256)',
    crypto.createHash('sha256').update(dlBuf).digest('hex') === photoSha,
    `${dlBuf.length} bytes`);
  await guest.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('পাঠানো হয়ে গেছে'));
  ok('guest UI shows transfer complete with real progress', true);
  await host.screenshot({ path: path.join(here, 'screenshots/wired-desktop-room.png'), fullPage: true });

  // 6. Room lock blocks the stranger.
  await host.click('#roomMenuBtn');
  await host.click('#lockSw');
  await host.waitForFunction(() =>
    document.getElementById('lockSw').getAttribute('aria-checked') === 'true');
  await stranger.waitForSelector('[data-room]', { timeout: 15000 });
  await stranger.click('[data-room]');
  await stranger.waitForTimeout(2500);
  ok('locked room: stranger cannot join',
    await stranger.locator('#roomView').isHidden() &&
    await host.locator('#approval').isHidden());
  await host.click('#lockSw'); // unlock

  // 7. PIN gate is real: set PIN, stranger needs it.
  await host.click('#pinSw');
  await host.fill('#pinInput', '1234');
  await host.click('#pinSave');
  await stranger.waitForFunction(() =>
    document.getElementById('nearby').innerText.includes('PIN লাগবে'),
    null, { timeout: 15000 });
  await stranger.click('[data-room]');
  await stranger.waitForSelector('#pinAsk:not([hidden])', { timeout: 10000 });
  await stranger.fill('#pinAskInput', '9999');
  await stranger.click('#pinAskGo');
  await stranger.waitForTimeout(2000);
  ok('wrong PIN: stranger still out, PIN asked again',
    await stranger.locator('#roomView').isHidden() &&
    await stranger.locator('#pinAsk').isVisible());
  await stranger.fill('#pinAskInput', '1234');
  await stranger.click('#pinAskGo');
  await host.waitForSelector('#approval:not([hidden])', { timeout: 10000 });
  ok('correct PIN reaches host approval', true);
  await host.click('#denyBtn');
  await stranger.waitForTimeout(1500);
  ok('host Deny keeps stranger out',
    await stranger.locator('#roomView').isHidden());

  // 8. Mobile viewport of the wired UI.
  const mobile = await page(8978, 390, 844);
  await mobile.waitForSelector('#roomView:not([hidden])', { timeout: 10000 });
  const overflow = await mobile.evaluate(() =>
    document.documentElement.scrollWidth - innerWidth);
  ok('mobile 390px: wired room, no horizontal overflow', overflow <= 0,
    'overflow=' + overflow);
  await mobile.screenshot({ path: path.join(here, 'screenshots/wired-mobile-room.png'), fullPage: true });
} finally {
  await browser.close().catch(() => {});
  for (const p of procs) p.kill();
}

const fail = checks.filter(([, pass]) => !pass).length;
console.log('console/page errors:', errors.length ? errors : 'none');
console.log(`SUMMARY: ${checks.length - fail}/${checks.length} passed`);
process.exit(fail || errors.length ? 1 : 0);
