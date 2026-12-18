import { chromium } from '/home/hatch/workspace/p2jora-test/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';

const PORT = 8977;
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'],
  { cwd: new URL('.', import.meta.url).pathname, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));

const EXE = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
const errors = [];
const checks = [];
const ok = (name, cond, extra='') => { checks.push([name, !!cond, extra]); };

async function page(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  const p = await ctx.newPage();
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', e => errors.push(String(e)));
  return p;
}

// Desktop flow
const d = await page(1280, 900);
await d.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
ok('home loads, create button visible', await d.locator('#createBtn').isVisible());
ok('nearby demo rooms listed', await d.locator('[data-near]').count() === 2);
await d.screenshot({ path: 'screenshots/desktop-home.png' });

await d.click('#createBtn');
ok('room screen after 1 tap', await d.locator('#roomView').isVisible());
const code = await d.locator('#roomCode').innerText();
ok('room code generated', /^[A-Z2-9]{6}$/.test(code), code);
ok('share link filled', (await d.locator('#shareLink').inputValue()).includes(code));

// chat
await d.fill('#msgInput', 'Assalamu alaikum, file ta pathacchi');
await d.click('#sendForm button');
ok('chat message appears', (await d.locator('#msgs').innerText()).includes('file ta pathacchi'));

// approval prompt
await d.click('#demoJoinBtn');
ok('approval prompt visible', await d.locator('#approval').isVisible());
const match = await d.locator('#apCode').innerText();
ok('4-digit matching code shown', match.replace(/[^0-9০-৯]/g, '').length === 4, match);
await d.screenshot({ path: 'screenshots/desktop-approval.png' });
await d.click('#allowBtn');
ok('guest added after Allow', (await d.locator('#devices').innerText()).includes('LabPC-2'));

// deny path
await d.click('#demoJoinBtn');
await d.click('#denyBtn');
ok('deny keeps guest out', !(await d.locator('#devices').innerText()).includes('Phone-Guest'));

// lock blocks demo join
await d.click('#lockSw');
await d.click('#demoJoinBtn');
ok('lock blocks join request', await d.locator('#approval').isHidden());
await d.click('#lockSw');

// PIN toggle
await d.click('#roomMenuBtn');
await d.click('#pinSw');
ok('PIN row reveals', await d.locator('#pinRow').isVisible());
await d.fill('#pinInput', '1234');
await d.click('#pinSave');

// file pick (simulated transfer)
await d.setInputFiles('#fileInput', {
  name: 'photo-demo.png', mimeType: 'image/png', buffer: Buffer.alloc(51910, 7),
});
await d.waitForTimeout(2200);
ok('file transfer completes (demo)', (await d.locator('#xfers').innerText()).includes('হয়ে গেছে'));
await d.screenshot({ path: 'screenshots/desktop-room.png', fullPage: true });

// leave + join by code
await d.click('#roomMenuBtn');
await d.click('#leaveBtn');
ok('back to home', await d.locator('#homeView').isVisible());
if(await d.locator('#onlinePanel').isHidden()) await d.click('#onlineToggle');
  await d.fill('#joinCode', 'K7M2PX');
await d.click('#joinForm button');
ok('join by code opens room', await d.locator('#roomView').isVisible());

// Mobile 390px
const m = await page(390, 844);
await m.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load' });
const overflow = await m.evaluate(() => document.documentElement.scrollWidth - innerWidth);
ok('mobile no horizontal overflow', overflow <= 0, 'overflow=' + overflow);
await m.screenshot({ path: 'screenshots/mobile-home.png', fullPage: true });
await m.click('#createBtn');
await m.waitForTimeout(300);
await m.screenshot({ path: 'screenshots/mobile-room.png', fullPage: true });
ok('mobile room visible', await m.locator('#roomView').isVisible());

await browser.close();
server.kill();

let fail = 0;
for (const [name, pass, extra] of checks) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!pass) fail++;
}
console.log('console/page errors:', errors.length ? errors : 'none');
console.log(`SUMMARY: ${checks.length - fail}/${checks.length} passed`);
process.exit(fail || errors.length ? 1 : 0);
