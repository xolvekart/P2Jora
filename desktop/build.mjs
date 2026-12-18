// P2Jora desktop build — makes a single portable executable from ../app.
//
//   node build.mjs            -> P2Jora.exe (Windows x64) + p2jora-linux (test)
//   node build.mjs windows    -> only P2Jora.exe
//   node build.mjs linux      -> only p2jora-linux
//
// How: Bun's compiler (bun build --compile) bundles the app server, the
// offline core, the QR library and index.html into ONE executable.
// No install, no admin rights, runs from a pendrive. The app itself has
// zero internet dependence; only this build step may download Bun's
// Windows runtime the first time.
//
// The app/ sources stay untouched — this script copies them into src/
// with three packaging adaptations:
//   1. qr-lib.cjs (CommonJS) -> qr-lib.mjs (ESM export) so it bundles.
//   2. index.html is embedded as text instead of read from disk.
//   3. server.mjs: data folder next to the exe, port fallback if busy,
//      LAN addresses printed big, browser auto-open on double-click.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.join(here, '..', 'app');
const src = path.join(here, 'src');
fs.mkdirSync(src, { recursive: true });

function mustReplace(text, from, to, label) {
  if (!text.includes(from)) throw new Error(`build patch failed: ${label}`);
  return text.replace(from, to);
}

// --- copy + adapt sources -------------------------------------------------
fs.copyFileSync(path.join(app, 'core.mjs'), path.join(src, 'core.mjs'));
fs.copyFileSync(path.join(app, 'index.html'), path.join(src, 'index.html'));

// 1. QR library as ESM: strip the UMD tail (Bun's bundler rewrites its
// module.exports reference and crashes), add a default export instead.
let qrLib = fs.readFileSync(path.join(app, 'qr-lib.cjs'), 'utf8');
const umdAt = qrLib.indexOf('(function (factory)');
if (umdAt < 0) throw new Error('qr-lib UMD tail not found');
qrLib = qrLib.slice(0, umdAt);
fs.writeFileSync(path.join(src, 'qr-lib.mjs'),
  qrLib + '\nexport default qrcode;\n');

let qr = fs.readFileSync(path.join(app, 'qr.mjs'), 'utf8');
qr = mustReplace(qr,
  `import { createRequire } from 'node:module';\n\nconst require = createRequire(import.meta.url);\nconst qrcode = require('./qr-lib.cjs');`,
  `import qrcode from './qr-lib.mjs';`, 'qr import');
fs.writeFileSync(path.join(src, 'qr.mjs'), qr);

// 2+3. server adaptations.
let server = fs.readFileSync(path.join(app, 'server.mjs'), 'utf8');
server = mustReplace(server,
  `import { qrSvg } from './qr.mjs';`,
  `import { qrSvg } from './qr.mjs';\nimport indexHtml from './index.html' with { type: 'text' };\nimport { spawn } from 'node:child_process';`,
  'embed index.html');
server = mustReplace(server,
  `const DATA = process.env.P2JORA_DATA || path.join(here, \`data-\${PORT}\`);
const DOWNLOADS = path.join(DATA, 'downloads');
const UPLOADS = path.join(DATA, 'uploads');
fs.mkdirSync(DOWNLOADS, { recursive: true });
fs.mkdirSync(UPLOADS, { recursive: true });`,
  `// Portable: keep downloads next to the .exe (pendrive-friendly). When run
// uncompiled with node/bun, keep them next to the source instead. If the
// folder is read-only, fall back to the OS temp folder.
const exeName = path.basename(process.execPath).toLowerCase();
const baseDir = exeName.startsWith('p2jora') ? path.dirname(process.execPath) : here;
let DATA = process.env.P2JORA_DATA || path.join(baseDir, 'P2Jora-data');
let DOWNLOADS = path.join(DATA, 'downloads');
let UPLOADS = path.join(DATA, 'uploads');
try {
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  fs.mkdirSync(UPLOADS, { recursive: true });
} catch {
  DATA = path.join(os.tmpdir(), 'P2Jora-data');
  DOWNLOADS = path.join(DATA, 'downloads');
  UPLOADS = path.join(DATA, 'uploads');
  fs.mkdirSync(DOWNLOADS, { recursive: true });
  fs.mkdirSync(UPLOADS, { recursive: true });
}`,
  'portable data dir');
server = mustReplace(server,
  `      const html = fs.readFileSync(path.join(here, 'index.html'));`,
  `      const html = indexHtml;`, 'serve embedded html');
server = mustReplace(server,
  `await peer.start();
server.listen(PORT, '0.0.0.0', () => {
  console.log(\`P2Jora app: http://127.0.0.1:\${PORT}/  (device: \${NAME}, core port: \${peer.port})\`);
  peer.discover().then(broadcastState).catch(() => {});
});`,
  `await peer.start();

// Double-click friendly: if the port is busy, take the next free one.
function listen(port, triesLeft) {
  const onError = (e) => {
    if (e.code === 'EADDRINUSE' && triesLeft > 0) {
      console.log(\`Port \${port} is busy, trying \${port + 1} ...\`);
      listen(port + 1, triesLeft - 1);
    } else {
      console.error('P2Jora could not start:', e.message);
      process.exit(1);
    }
  };
  server.once('error', onError);
  server.listen(port, '0.0.0.0', () => {
    server.removeListener('error', onError);
    peer.httpPort = port;
    const ips = [];
    for (const ifaces of Object.values(os.networkInterfaces())) {
      for (const i of ifaces ?? []) {
        if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
      }
    }
    console.log('');
    console.log('==============================================');
    console.log('  P2Jora is running (offline LAN mode)');
    console.log(\`  Device name : \${NAME}\`);
    console.log(\`  This PC     : http://127.0.0.1:\${port}/\`);
    for (const ip of ips) console.log(\`  Other PCs   : http://\${ip}:\${port}/\`);
    console.log('');
    console.log('  Internet is NOT needed. PCs must be on the');
    console.log('  same LAN cable / router / Wi-Fi network.');
    console.log('  If Windows Firewall asks, click Allow');
    console.log('  (Private network) or other PCs cannot join.');
    console.log('  To stop P2Jora, close this window.');
    console.log('==============================================');
    console.log('');
    if (!process.env.P2JORA_NO_OPEN) {
      const url = \`http://127.0.0.1:\${port}/\`;
      try {
        if (process.platform === 'win32') {
          spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
        }
      } catch { /* browser auto-open is best effort */ }
    }
    peer.discover().then(broadcastState).catch(() => {});
  });
}
listen(PORT, 20);`,
  'port fallback + banner + auto-open');
fs.writeFileSync(path.join(src, 'server.mjs'), server);
console.log('src/ prepared from ../app');

// --- compile ---------------------------------------------------------------
const mode = process.argv[2] || 'all';
const jobs = [];
if (mode === 'all' || mode === 'windows') {
  jobs.push({ target: 'bun-windows-x64', out: path.join(here, 'P2Jora.exe') });
}
if (mode === 'all' || mode === 'linux') {
  jobs.push({ target: null, out: path.join(here, 'p2jora-linux') });
}
for (const job of jobs) {
  const args = ['build', '--compile'];
  if (job.target) args.push(`--target=${job.target}`);
  args.push(path.join(src, 'server.mjs'), '--outfile', job.out);
  console.log('bun', args.join(' '));
  const r = spawnSync('bun', args, { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`FAILED: ${job.out}`);
    process.exit(r.status ?? 1);
  }
  if (job.target) {
    // Branding: Bun's --windows-icon only works when compiling ON
    // Windows, so patch icon + version info into the PE afterwards.
    const b = spawnSync('python3',
      [path.join(here, 'brand-exe.py'), job.out,
       path.join(here, '..', 'branding', 'png', 'p2jora-icon-bold-256.png')],
      { stdio: 'inherit' });
    if (b.status !== 0) { console.error('branding patch failed'); process.exit(1); }
  }
  const mb = (fs.statSync(job.out).size / 1048576).toFixed(1);
  console.log(`OK: ${job.out} (${mb} MB)`);
}
