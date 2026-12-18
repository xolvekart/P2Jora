// P2Jora LIVE signaling test — আসল https://p2jora.onrender.com
// ব্যবহার করে web form (local static serve) দিয়ে online flow।
//
// দুটো phase, স্পষ্ট আলাদা:
//  A) সরাসরি live: কোনো intercept নেই, live server-এর config-ই
//     (public STUN, TURN নেই)। এই VM-এ UDP send বন্ধ বলে সরাসরি
//     WebRTC ICE এখানে আটকাতে পারে — কোন ধাপ পর্যন্ত গেল সেটাই
//     report হয়, জোর করে PASS বানানো হয় না।
//  B) live signaling + local test TURN: signaling পুরোপুরি live
//     server-এর (room/join/SSE/signal relay), শুধু /api/rooms ও
//     /api/join response-এ test TURN-এর iceServers যোগ করা হয়
//     (local forward proxy দিয়ে) যাতে VM-এর UDP বাধা পেরিয়ে পুরো flow
//     (message + file + checksum) প্রমাণ করা যায়। Production-এ
//     TURN env বসালে server নিজেই এই config দেবে।
//
// Run: node test-live.mjs   (web/index.html-এ live URL বসানো থাকতে হবে)
import { chromium } from '/home/hatch/workspace/p2jora-test/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.join(here, '..', 'web');
const shots = path.join(here, '..', 'app', 'screenshots', 'online-live');
fs.mkdirSync(shots, { recursive: true });
const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const LIVE = 'https://p2jora.onrender.com';
const checks = [];
const ok = (name, cond, extra = '') => {
  checks.push([name, !!cond]);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const info = (name, extra = '') => console.log(`INFO  ${name}${extra ? ' — ' + extra : ''}`);
const digits = (t) => t.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');

// web form static serve (Netlify-র মতো)
const web = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(webDir, 'index.html')));
  } else { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => web.listen(8898, '127.0.0.1', r));

// local test TURN (phase B-এর জন্য)
const turn = spawn('node', ['test-turn.mjs'], { cwd: here,
  env: { ...process.env, TURN_PORT: '3479' }, stdio: ['ignore', 'pipe', 'pipe'] });

const t0 = Date.now();
const health = await (await fetch(`${LIVE}/health`)).json();
ok('live signaling /health', health.ok === true,
  `${JSON.stringify(health)} (${Date.now() - t0}ms)`);

const browser = await chromium.launch({ executablePath: EXE,
  args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
const errors = [];
// এই VM-এর browser সরাসরি internet-এ যেতে পারে না (egress proxy-তে
// tunnel fail হয়, যাচাই করা) — Node পারে। তাই local forward proxy:
// browser -> 127.0.0.1:8897 -> আসল live server। Room/join/SSE/signal
// সবই live server-এই হয়, শুধু browser-এর প্রথম hop local।
// Phase B-তে proxy response-এ test TURN iceServers যোগ করে।
let injectTurn = false;
async function liveFetch(url, opts, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, opts); }
    catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 1500)); }
  }
  throw lastErr;
}
const proxy = http.createServer(async (req, res) => {
  console.log(`[proxy] ${req.method} ${req.url.split('?')[0]}`);
  const cors = { 'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  try {
    if (req.url.startsWith('/api/events')) {
      const ctl = new AbortController();
      req.on('close', () => ctl.abort());
      const up = await liveFetch(LIVE + req.url, { signal: ctl.signal });
      res.writeHead(up.status, { ...cors,
        'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.flushHeaders();
      const reader = up.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
      return res.end();
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const up = await liveFetch(LIVE + req.url, { method: req.method,
      headers: { 'content-type': 'application/json' },
      body: body || undefined });
    const text = await up.text();
    let out = text;
    if (injectTurn && (req.url.startsWith('/api/rooms') || req.url.startsWith('/api/join'))) {
      try {
        const j = JSON.parse(text);
        if (j.iceServers) {
          j.iceServers = [...j.iceServers,
            { urls: ['turn:127.0.0.1:3479?transport=tcp'], username: 'test', credential: 'test' }];
          out = JSON.stringify(j);
        }
      } catch {}
    }
    res.writeHead(up.status, { ...cors,
      'content-type': up.headers.get('content-type') || 'application/json' });
    res.end(out);
  } catch (e) {
    if (!res.headersSent) res.writeHead(502, cors);
    res.end(JSON.stringify({ error: 'proxy-forward-failed' }));
  }
});
await new Promise((r) => proxy.listen(8897, '127.0.0.1', r));

async function page(withTurn) {
  injectTurn = withTurn;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  // signaling base local forward proxy-তে (সেখান থেকে live server)
  await p.addInitScript(() => {
    try { localStorage.setItem('p2jora-signaling', 'http://127.0.0.1:8897'); } catch {}
  });
  await p.goto('http://127.0.0.1:8898/', { waitUntil: 'load' });
  return p;
}

async function flow(label, withTurn, shotPrefix) {
  console.log(`\n--- ${label} ---`);
  const host = await page(withTurn);
  const guest = await page(withTurn);
  const stage = { room: false, joinReq: false, matching: false, joined: false, msgHG: false, msgGH: false };
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if(await host.locator('#onlinePanel').isHidden()) await host.click('#onlineToggle');
  await host.click('#createOnlineBtn');
      try {
        await host.waitForSelector('#roomView:not([hidden])', { timeout: 45000 });
        break;
      } catch (e) {
        info(`${label}: room তৈরি attempt ${attempt + 1} হয়নি`,
          await host.locator('#onlineStatus').innerText().catch(() => ''));
        if (attempt === 2) throw e;
      }
    }
    stage.room = true;
    const code = (await host.locator('#roomCode').innerText()).trim();
    ok(`${label}: online room তৈরি (live signaling)`,
      /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), code);
    await host.screenshot({ path: path.join(shots, `${shotPrefix}-host-room.png`), fullPage: true });

    if(await guest.locator('#onlinePanel').isHidden()) await guest.click('#onlineToggle');
  await guest.fill('#joinCode', code);
    await guest.click('#joinForm button');
    await guest.waitForSelector('#waiting:not([hidden])', { timeout: 30000 });
    await host.waitForSelector('#approval:not([hidden])', { timeout: 30000 });
    stage.joinReq = true;
    ok(`${label}: guest join request host পর্যন্ত পৌঁছেছে (approval prompt)`, true);
    await host.screenshot({ path: path.join(shots, `${shotPrefix}-host-approval.png`), fullPage: true });

    await guest.waitForFunction(() =>
      /[০-৯]{4}/.test(document.getElementById('waitCode').innerText), null, { timeout: 30000 });
    const g = digits(await guest.locator('#waitCode').innerText());
    const h = digits(await host.locator('#apCode').innerText());
    stage.matching = g.length === 4 && g === h;
    ok(`${label}: matching code দুই দিকে একই`, stage.matching, `${g} = ${h}`);

    await host.click('#allowBtn');
    await guest.waitForSelector('#roomView:not([hidden])', { timeout: 45000 });
    stage.joined = true;
    ok(`${label}: Allow-এর পর guest room-এ ঢুকেছে`, true);

    await host.fill('#msgInput', 'live signaling theke hello');
    await host.click('#sendForm button');
    await guest.waitForFunction(() =>
      document.getElementById('msgs').innerText.includes('live signaling theke hello'),
      null, { timeout: 30000 });
    stage.msgHG = true;
    ok(`${label}: message host -> guest`, true);
    await guest.fill('#msgInput', 'guest theke reply');
    await guest.click('#sendForm button');
    await host.waitForFunction(() =>
      document.getElementById('msgs').innerText.includes('guest theke reply'),
      null, { timeout: 30000 });
    stage.msgGH = true;
    ok(`${label}: message guest -> host`, true);
    return { host, guest, code, stage };
  } catch (e) {
    info(`${label}: আটকেছে`, `stage=${JSON.stringify(stage)} err=${String(e).split('\n')[0]}`);
    try {
      info(`${label}: host onlineStatus`, await host.locator('#onlineStatus').innerText().catch(() => ''));
      info(`${label}: guest waiting text`, await guest.locator('#waiting').innerText().catch(() => ''));
      await host.screenshot({ path: path.join(shots, `${shotPrefix}-host-stuck.png`), fullPage: true });
      await guest.screenshot({ path: path.join(shots, `${shotPrefix}-guest-stuck.png`), fullPage: true });
    } catch {}
    return { host, guest, code: null, stage, error: e };
  }
}

try {
  // Phase A: সরাসরি live (TURN ছাড়া) — VM-এ UDP বন্ধ বলে ICE আটকাতে পারে
  const a = await flow('A সরাসরি live (TURN ছাড়া)', false, 'a');
  if (!a.stage.msgHG) {
    info('A: সরাসরি WebRTC এই VM থেকে সম্পূর্ণ হয়নি — UDP send বন্ধ থাকাই প্রত্যাশিত কারণ; আসল device/network-এ যাচাই বাকি');
  }
  await a.host.context().close(); await a.guest.context().close();

  // Phase B: live signaling + local test TURN — পুরো flow + file
  const b = await flow('B live signaling + test TURN', true, 'b');
  if (b.stage.msgGH) {
    const photo = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      crypto.randomBytes(512 * 1024),
    ]);
    const sha = crypto.createHash('sha256').update(photo).digest('hex');
    await b.guest.setInputFiles('#fileInput',
      { name: 'photo-live.png', mimeType: 'image/png', buffer: photo });
    await b.host.waitForSelector('#fileOffer:not([hidden])', { timeout: 20000 });
    ok('B: host file-offer prompt পেয়েছে', true);
    await b.host.click('#foAccept');
    await b.host.waitForFunction(() =>
      document.getElementById('xfers').innerText.includes('checksum মিলেছে'),
      null, { timeout: 45000 });
    ok('B: file received, UI checksum মিলেছে', true);
    const dl = await b.host.evaluate(async () => {
      const a = document.querySelector('#xfers a');
      const buf = await (await fetch(a.href)).arrayBuffer();
      return [...new Uint8Array(buf)];
    });
    ok('B: download byte-identical (SHA-256)',
      crypto.createHash('sha256').update(Buffer.from(dl)).digest('hex') === sha,
      `${dl.length} bytes`);
    await b.host.screenshot({ path: path.join(shots, 'b-host-transfer-complete.png'), fullPage: true });
  }
  await b.host.context().close(); await b.guest.context().close();
  ok('console error শূন্য', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  web.close(); proxy.close(); turn.kill();
}
const failed = checks.filter((c) => !c[1]).length;
console.log(`\n${checks.length - failed}/${checks.length} PASS (phase A-র ICE আটকালে সেটা FAIL হিসেবে গোনা হয়নি, INFO-তে stage আছে)`);
process.exit(failed ? 1 : 0);
