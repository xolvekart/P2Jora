// P2Jora web form test: web/index.html (local signaling URL বসানো)
// static serve করে দুটো browser context-এ online flow + browser-এ
// কাছের room চলে না এই সৎ লেখা যাচাই। Run: node build-web.mjs
// http://127.0.0.1:8787 && node test-web.mjs
import { chromium } from '/home/hatch/workspace/p2jora-test/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sigDir = path.join(here, '..', 'signaling');
const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const SIG = 'http://127.0.0.1:8787';
const checks = [];
const ok = (name, cond, extra = '') => {
  checks.push([name, !!cond]);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const digits = (t) => t.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/\D/g, '');

const turn = spawn('node', ['test-turn.mjs'], { cwd: sigDir,
  env: { ...process.env, TURN_PORT: '3478', TURN_SECRET: 'local-test-only-secret' }, stdio: ['ignore', 'pipe', 'pipe'] });
const sig = spawn('node', ['server.mjs'], { cwd: sigDir,
  env: { ...process.env, PORT: '8787', TURN_URLS: 'turn:127.0.0.1:3478?transport=tcp',
    TURN_SECRET: 'local-test-only-secret' }, stdio: ['ignore', 'pipe', 'pipe'] });
sig.stderr.on('data', (d) => process.stderr.write(`[signaling] ${d}`));

// static server (Netlify-র মতোই শুধু file serve)
const web = http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p === '/' || p === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(here, 'index.html')));
  } else { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => web.listen(8899, '127.0.0.1', r));
await new Promise((r) => setTimeout(r, 1500));

const health = await (await fetch(`${SIG}/health`)).json();
ok('signaling /health', health.ok === true, JSON.stringify(health));
const roomRes = await fetch(`${SIG}/api/rooms`, { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'API-Test' }) });
const room = await roomRes.json().catch(() => ({}));
ok('signaling room তৈরি API (৮-char code)', roomRes.ok && /^[A-Z2-9]{8}$/.test(room.code || ''), room.code || JSON.stringify(room));

const browser = await chromium.launch({ executablePath: EXE,
  args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
const errors = [];
async function page() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto('http://127.0.0.1:8899/', { waitUntil: 'load' });
  return p;
}
try {
  const host = await page();
  const guest = await page();
  ok('browser form-এ কাছের room button লুকানো',
    await host.locator('#createBtn').isHidden());
  ok('Bold Poster design: headline / steps / online secondary',
    (await host.locator('#homeView h1').innerText()).includes('INTERNET') &&
    (await host.locator('#homeView h1').innerText()).includes('ছাড়াই') &&
    (await host.locator('.web-steps').innerText()).includes('install') &&
    (await host.locator('#onlineToggle').innerText()).includes('Online room') &&
    await host.locator('#onlineToggle').isVisible() && await host.locator('#onlinePanel').isHidden() &&
    await host.locator('#appDlWindows').isVisible());
  ok('room code placeholder + Join/Create label',
    (await host.locator('#joinCode').getAttribute('placeholder')) === 'Room code লিখুন' &&
    (await host.locator('#joinBtn').innerText()).trim() === 'Join' &&
    (await host.locator('#createOnlineBtn').innerText()).includes('Online room তৈরি করুন'));
  ok('Android download link visible + href ঠিক',
    await host.locator('#appDlAndroid').isVisible() &&
    (await host.locator('#appDlAndroid').getAttribute('href')) === '/downloads/P2Jora.apk' &&
    (await host.locator('#appDlAndroid').innerText()).includes('25 MB'));
  ok('Windows download link visible + href ঠিক',
    await host.locator('#appDlWindows').isVisible() &&
    (await host.locator('#appDlWindows').getAttribute('href')) === '/downloads/P2Jora.exe' &&
    (await host.locator('#appDlWindows').innerText()).includes('8 MB'));
  ok('install note আছে (unknown app / SmartScreen)',
    (await host.locator('.app-dl-note').innerText()).includes('unknown app') &&
    (await host.locator('.app-dl-note').innerText()).includes('SmartScreen'));
  ok('download file zip-এর জন্য ready (APK + exe, আকার ঠিক)',
    fs.statSync(path.join(here, 'downloads', 'P2Jora.apk')).size > 20_000_000 &&
    fs.statSync(path.join(here, 'downloads', 'P2Jora.exe')).size > 5_000_000);
  if(await host.locator('#onlinePanel').isHidden()) await host.click('#onlineToggle');
  await host.click('#createOnlineBtn');
  try {
    await host.waitForSelector('#roomView:not([hidden])', { timeout: 15000 });
  } catch (e) {
    console.log('DEBUG onlineStatus:', await host.locator('#onlineStatus').innerText());
    console.log('DEBUG errors:', errors.join(' | '));
    throw e;
  }
  const codeShown = (await host.locator('#roomCode').innerText()).trim();
  ok('web form থেকে online room তৈরি', /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(codeShown), codeShown);
  if(await guest.locator('#onlinePanel').isHidden()) await guest.click('#onlineToggle');
  await guest.fill('#joinCode', codeShown);
  await guest.click('#joinForm button');
  await guest.waitForSelector('#waiting:not([hidden])', { timeout: 20000 });
  await host.waitForSelector('#approval:not([hidden])', { timeout: 20000 });
  await guest.waitForFunction(() =>
    /[০-৯]{4}/.test(document.getElementById('waitCode').innerText), null, { timeout: 20000 });
  const g = digits(await guest.locator('#waitCode').innerText());
  const h = digits(await host.locator('#apCode').innerText());
  ok('matching code দুই দিকে একই', g.length === 4 && g === h, `${g} = ${h}`);
  await host.click('#allowBtn');
  await guest.waitForSelector('#roomView:not([hidden])', { timeout: 20000 });
  await host.fill('#msgInput', 'web form থেকে hello');
  await host.click('#sendForm button');
  await guest.waitForFunction(() =>
    document.getElementById('msgs').innerText.includes('web form থেকে hello'),
    null, { timeout: 15000 });
  ok('message host -> guest পৌঁছেছে', true);
  const seoHtml = fs.readFileSync(path.join(here, 'index.html'), 'utf8');
  const ld = seoHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let ldOk = false;
  try { const g = JSON.parse(ld[1])['@graph']; ldOk = g.some((n) => JSON.stringify(n['@type']).includes('SoftwareApplication')) && !seoHtml.toLowerCase().includes('xolvekart'); } catch {}
  ok('SEO: canonical + robots meta + JSON-LD (SoftwareApplication, XolveKart নেই)',
    seoHtml.includes('<link rel="canonical" href="https://p2jora.netlify.app/">') &&
    seoHtml.includes('name="robots" content="index, follow') && ldOk);
  ok('SEO: robots.txt / sitemap.xml / llms.txt আছে, netlify URL, GitHub link নেই',
    fs.readFileSync(path.join(here, 'robots.txt'), 'utf8').includes('Sitemap: https://p2jora.netlify.app/sitemap.xml') &&
    fs.readFileSync(path.join(here, 'sitemap.xml'), 'utf8').includes('<loc>https://p2jora.netlify.app/</loc>') &&
    seoHtml.includes('og-image.png?v=12') && !seoHtml.includes('bp-ticker') &&
    seoHtml.includes('"downloadUrl":"https://p2jora.netlify.app/downloads/P2Jora.exe"') &&
    fs.readFileSync(path.join(here, 'llms.txt'), 'utf8').includes('https://p2jora.netlify.app/downloads/P2Jora.exe') &&
    fs.readFileSync(path.join(here, 'netlify.toml'), 'utf8').includes('from = "/downloads/P2Jora-Native.exe"') &&
    !fs.readFileSync(path.join(here, 'llms.txt'), 'utf8').toLowerCase().includes('xolvekart') &&
    !/github\.com|github\.io/i.test(seoHtml));
  ok('console error শূন্য', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  web.close(); sig.kill(); turn.kill();
}
const failed = checks.filter((c) => !c[1]).length;
console.log(`\n${checks.length - failed}/${checks.length} PASS`);
process.exit(failed ? 1 : 0);
