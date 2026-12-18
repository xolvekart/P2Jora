// P2Jora online room test: local signaling server + 3 app instances
// (host, guest, stranger) in separate browser contexts. Proves:
// online room create (8-char code/QR/link) -> guest joins by code ->
// same matching code both UIs -> host Allow -> chat both ways ->
// photo auto-receive + checksum byte-identical -> lock blocks stranger ->
// wrong PIN blocked / right PIN reaches approval / Deny keeps out ->
// signaling down shows honest error. Screenshots in
// ../app/screenshots/online/.
//
// Run: node test-online.mjs
import { chromium } from '/home/hatch/workspace/p2jora-test/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..', 'app');
const shots = path.join(appDir, 'screenshots', 'online');
fs.mkdirSync(shots, { recursive: true });
const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const SIG = 'http://127.0.0.1:8787';
const checks = [];
const ok = (name, cond, extra = '') => {
  checks.push([name, !!cond, extra]);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const digits = (t) => t.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');

// VM sandbox blocks UDP sends, so direct ICE cannot connect here.
// A test-only TURN-over-TCP relay (test-turn.mjs) carries the media
// path locally and proves the signaling TURN config at the same time.
// Real browsers on real networks use direct P2P first, TURN as fallback.
const turn = spawn('node', ['test-turn.mjs'], { cwd: here,
  env: { ...process.env, TURN_PORT: '3478', TURN_SECRET: 'local-test-only-secret' }, stdio: ['ignore', 'pipe', 'pipe'] });
turn.stderr.on('data', (d) => process.stderr.write(`[turn] ${d}`));
const sig = spawn('node', ['server.mjs'], { cwd: here,
  env: { ...process.env, PORT: '8787',
    TURN_URLS: 'turn:127.0.0.1:3478?transport=tcp',
    TURN_SECRET: 'local-test-only-secret' },
  stdio: ['ignore', 'pipe', 'pipe'] });
sig.stderr.on('data', (d) => process.stderr.write(`[signaling] ${d}`));
const instances = [
  { port: 8987, name: 'Online-Host' },
  { port: 8988, name: 'Online-Guest' },
  { port: 8989, name: 'Online-Stranger' },
];
const procs = instances.map(({ port, name }) => spawn('node', ['server.mjs'], {
  cwd: appDir,
  env: { ...process.env, PORT: String(port), P2JORA_NAME: name,
    P2JORA_DATA: `/tmp/p2jora-online-${port}` },
  stdio: ['ignore', 'pipe', 'pipe'],
}));
for (const p of procs) p.stderr.on('data', (d) => process.stderr.write(`[app] ${d}`));
await new Promise((r) => setTimeout(r, 1800));

const health = await (await fetch(`${SIG}/health`)).json();
ok('signaling health endpoint', health.ok === true, JSON.stringify(health));
const cfg = await (await fetch(`${SIG}/api/config`)).json();
ok('ICE config has STUN + ephemeral TURN credential (from env secret)',
  JSON.stringify(cfg).includes('stun:') &&
  JSON.stringify(cfg).includes('turn:127.0.0.1:3478') &&
  /"username":"\d+:p2jora"/.test(JSON.stringify(cfg)));

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
const errors = [];
async function page(port, w = 1280, h = 900) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  p.on('console', (m) => {
    // Expected network noise from the signaling-down step (SSE cut +
    // refused fetch) is not an app error.
    if (m.type() === 'error' &&
        !/ERR_INCOMPLETE_CHUNKED_ENCODING|ERR_CONNECTION_REFUSED/.test(m.text())) {
      errors.push(m.text());
    }
  });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(`http://127.0.0.1:${port}/?signal=${encodeURIComponent(SIG)}`,
    { waitUntil: 'load' });
  return p;
}

try {
  const host = await page(8987);
  const guest = await page(8988);
  const stranger = await page(8989);

  // 1. Host creates online room in 1 tap.
  if(await host.locator('#onlinePanel').isHidden()) await host.click('#onlineToggle');
  await host.click('#createOnlineBtn');
  await host.waitForSelector('#roomView:not([hidden])', { timeout: 15000 });
  const codeShown = (await host.locator('#roomCode').innerText()).trim();
  const code = codeShown.replace('-', '');
  ok('online room code is 8 random chars (grouped XXXX-XXXX)',
    /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(codeShown), codeShown);
  ok('room mode badge says Online',
    (await host.locator('#roomMode').innerText()).includes('Online'));
  const shareLink = await host.locator('#shareLink').inputValue();
  ok('share link contains online code', shareLink.includes('online=' + code), shareLink);
  await host.waitForFunction(() => {
    const img = document.getElementById('qrImg');
    return img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 10000 });
  const qrSrc = await host.locator('#qrImg').getAttribute('src');
  ok('QR served by signaling for the share link',
    qrSrc.startsWith(SIG + '/api/qr.svg?text=') &&
    decodeURIComponent(qrSrc).includes('online=' + code));
  await host.screenshot({ path: path.join(shots, '01-online-room-created.png'), fullPage: true });

  // 2. Guest joins by typing the code.
  if(await guest.locator('#onlinePanel').isHidden()) await guest.click('#onlineToggle');
  await guest.fill('#joinCode', codeShown);
  await guest.click('#joinForm button');
  await guest.waitForSelector('#waiting:not([hidden])', { timeout: 20000 });
  await host.waitForSelector('#approval:not([hidden])', { timeout: 20000 });
  // matching code appears once DTLS fingerprints are known
  await guest.waitForFunction(() =>
    /[০-৯]{4}/.test(document.getElementById('waitCode').innerText),
    null, { timeout: 20000 });
  const guestCode = digits(await guest.locator('#waitCode').innerText());
  const hostCode = digits(await host.locator('#apCode').innerText());
  ok('matching code identical on both UIs (DTLS fingerprint derived)',
    guestCode.length === 4 && guestCode === hostCode,
    `guest=${guestCode} host=${hostCode}`);
  await guest.screenshot({ path: path.join(shots, '02-guest-waiting.png') });
  await host.screenshot({ path: path.join(shots, '03-host-approval.png') });
  await host.click('#allowBtn');
  await guest.waitForSelector('#roomView:not([hidden])', { timeout: 15000 });
  await host.waitForFunction(() =>
    document.getElementById('devices').innerText.includes('Online-Guest'));
  ok('guest joined after Allow; both see each other',
    (await guest.locator('#devices').innerText()).includes('Online-Host'));

  // 3. Chat both ways over the data channel.
  await guest.fill('#msgInput', 'Online theke salam, photo pathacchi');
  await guest.click('#sendForm button');
  await host.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('photo pathacchi'),
    null, { timeout: 15000 });
  ok('guest online message reached host', true);
  await host.fill('#msgInput', 'Peyechi, pathao');
  await host.click('#sendForm button');
  await guest.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('Peyechi'),
    null, { timeout: 15000 });
  ok('host online message reached guest', true);

  // 4. Photo guest -> host auto-receive, no approval + checksum + download.
  const photo = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crypto.randomBytes(512 * 1024),
  ]);
  const photoSha = crypto.createHash('sha256').update(photo).digest('hex');
  await guest.setInputFiles('#fileInput',
    { name: 'photo-online.png', mimeType: 'image/png', buffer: photo });
  await host.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('photo-online.png'),
    null, { timeout: 15000 });
  ok('host auto-receives online file, no approval prompt',
    await host.evaluate(() => !document.getElementById('fileOffer')));
  await host.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('checksum মিলেছে'),
    null, { timeout: 30000 });
  ok('online file received, UI reports checksum match', true);
  const dlBuf = await host.evaluate(async () => {
    const a = document.querySelector('#xfers a');
    const buf = await (await fetch(a.href)).arrayBuffer();
    return [...new Uint8Array(buf)];
  });
  ok('downloaded online file is byte-identical (SHA-256)',
    crypto.createHash('sha256').update(Buffer.from(dlBuf)).digest('hex') === photoSha,
    `${dlBuf.length} bytes`);
  await guest.waitForFunction(() =>
    document.getElementById('xfers').innerText.includes('পাঠানো হয়ে গেছে'),
    null, { timeout: 15000 });
  ok('guest UI shows online transfer complete', true);
  await host.screenshot({ path: path.join(shots, '04-host-transfer-complete.png'), fullPage: true });

  // 5. Lock blocks stranger (no approval prompt reaches host).
  await host.click('#roomMenuBtn');
  await host.click('#lockSw');
  await host.waitForFunction(() =>
    document.getElementById('lockSw').getAttribute('aria-checked') === 'true');
  if(await stranger.locator('#onlinePanel').isHidden()) await stranger.click('#onlineToggle');
  await stranger.fill('#joinCode', code);
  await stranger.click('#joinForm button');
  await stranger.waitForTimeout(6000);
  ok('locked online room: stranger cannot join, no host prompt',
    await stranger.locator('#roomView').isHidden() &&
    await host.locator('#approval').isHidden());
  await host.click('#lockSw'); // unlock

  // 6. PIN gate online.
  await host.click('#pinSw');
  await host.fill('#pinInput', '1234');
  await host.click('#pinSave');
  if(await stranger.locator('#onlinePanel').isHidden()) await stranger.click('#onlineToggle');
  await stranger.fill('#joinCode', code);
  await stranger.click('#joinForm button');
  await stranger.waitForSelector('#pinAsk:not([hidden])', { timeout: 20000 });
  ok('PIN room: stranger asked for PIN', true);
  await stranger.fill('#pinAskInput', '9999');
  await stranger.click('#pinAskGo');
  await stranger.waitForTimeout(6000);
  ok('wrong PIN: stranger still out, PIN asked again',
    await stranger.locator('#roomView').isHidden() &&
    await stranger.locator('#pinAsk').isVisible() &&
    await host.locator('#approval').isHidden());
  await stranger.fill('#pinAskInput', '1234');
  await stranger.click('#pinAskGo');
  await host.waitForSelector('#approval:not([hidden])', { timeout: 20000 });
  ok('correct PIN reaches host approval', true);
  await host.click('#denyBtn');
  await stranger.waitForTimeout(3000);
  ok('host Deny keeps stranger out',
    await stranger.locator('#roomView').isHidden());

  // 7. Mobile viewport online room (guest page, 390px).
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.waitForTimeout(500);
  const overflow = await guest.evaluate(() =>
    document.documentElement.scrollWidth - innerWidth);
  ok('mobile 390px: online room, no horizontal overflow', overflow <= 0,
    'overflow=' + overflow);
  await guest.screenshot({ path: path.join(shots, '05-mobile-online-room.png'), fullPage: true });

  // 8. Signaling down: honest error, LAN still offered.
  sig.kill();
  await new Promise((r) => setTimeout(r, 800));
  const down = await page(8989);
  await down.evaluate(() => localStorage.setItem('p2jora-signaling', 'http://127.0.0.1:8787'));
  await down.goto('http://127.0.0.1:8989/?signal=' + encodeURIComponent(SIG),
    { waitUntil: 'load' });
  if(await down.locator('#onlinePanel').isHidden()) await down.click('#onlineToggle');
  await down.click('#createOnlineBtn');
  await down.waitForFunction(() =>
    document.getElementById('onlineStatus').innerText.includes('পৌঁছানো যাচ্ছে না'),
    null, { timeout: 25000 });
  ok('signaling down: honest error shown, no fake room',
    await down.locator('#roomView').isHidden());
  await down.screenshot({ path: path.join(shots, '06-signaling-down.png'), fullPage: true });
} finally {
  await browser.close().catch(() => {});
  for (const p of procs) p.kill();
  sig.kill(); turn.kill();
}

const fail = checks.filter(([, pass]) => !pass).length;
console.log('console/page errors:', errors.length ? errors : 'none');
console.log(`SUMMARY: ${checks.length - fail}/${checks.length} passed`);
process.exit(fail || errors.length ? 1 : 0);
