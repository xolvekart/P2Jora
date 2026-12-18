// P2Jora native desktop build — Windows native-window exe + Linux test binary.
//
//   node build.mjs            -> P2Jora.exe + p2jora-native-linux
//   node build.mjs windows    -> only P2Jora.exe
//   node build.mjs linux      -> only p2jora-native-linux
//
// How: Go cross-compiles a single executable. On Windows it opens a
// native WebView2 window (no browser, no console); the offline core is
// the Go port in src/core.go, wire-compatible with the JS core. The
// Radar Field UI (../../app/index.html) is embedded. Only this build
// step may use the internet (Go toolchain / modules); the app itself
// has zero internet dependence.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, 'src');
const tools = path.join(here, 'tools');

// Fresh UI copy from the app (single source of truth for Radar Field).
fs.copyFileSync(path.join(here, '..', '..', 'app', 'index.html'),
  path.join(src, 'index.html'));
console.log('src/index.html copied from ../../app');

// Find Go: PATH first, then the workspace-local toolchain.
function findGo() {
  const local = path.join(tools, 'go', 'bin', 'go');
  if (fs.existsSync(local)) return local;
  const r = spawnSync('go', ['version'], { encoding: 'utf8' });
  return r.status === 0 ? 'go' : null;
}
let go = findGo();
if (!go) {
  console.log('Go not found — downloading toolchain into tools/ ...');
  fs.mkdirSync(tools, { recursive: true });
  const dl = spawnSync('bash', ['-c',
    `cd ${JSON.stringify(tools)} && ` +
    `curl -fsSL "https://go.dev/dl/?mode=json" -o go.json && ` +
    `FILE=$(python3 -c "import json;d=json.load(open('go.json'))[0];print([f['filename'] for f in d['files'] if f['os']=='linux' and f['arch']=='amd64' and f['kind']=='archive'][0])") && ` +
    `curl -fsSL -O "https://go.dev/dl/$FILE" && tar xzf "$FILE" && rm -f "$FILE" go.json`],
    { stdio: 'inherit' });
  if (dl.status !== 0) { console.error('Go download failed'); process.exit(1); }
  go = findGo();
  if (!go) { console.error('Go still not found'); process.exit(1); }
}
const env = {
  ...process.env,
  GOPATH: path.join(tools, 'gopath'),
  GOCACHE: path.join(tools, 'gocache'),
};
console.log(spawnSync(go, ['version'], { encoding: 'utf8', env }).stdout.trim());

// Windows icon + version info (product P2Jora, company P2Jora) from
// ../../branding/p2jora.ico via goversioninfo -> resource_windows_amd64.syso
// (the _windows_amd64 suffix keeps it out of the Linux build).
function makeWindowsResource() {
  const tool = path.join(tools, 'bin', 'goversioninfo');
  if (!fs.existsSync(tool)) {
    console.log('goversioninfo not found — installing into tools/bin ...');
    const r = spawnSync(go, ['install',
      'github.com/josephspurrier/goversioninfo/cmd/goversioninfo@latest'],
      { stdio: 'inherit', env: { ...env, GOBIN: path.join(tools, 'bin') } });
    if (r.status !== 0) { console.error('goversioninfo install failed'); process.exit(1); }
  }
  const r = spawnSync(tool, ['-64', '-o', 'resource_windows_amd64.syso', 'versioninfo.json'],
    { cwd: src, stdio: 'inherit', env });
  if (r.status !== 0) { console.error('goversioninfo failed'); process.exit(1); }
  console.log('resource_windows_amd64.syso generated (icon + version info)');
}

const mode = process.argv[2] || 'all';
if (mode === 'all' || mode === 'windows') makeWindowsResource();
const jobs = [];
if (mode === 'all' || mode === 'windows') {
  jobs.push({
    out: path.join(here, 'P2Jora.exe'),
    env: { ...env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' },
    ldflags: '-s -w -H windowsgui', // GUI subsystem: no console window
  });
}
if (mode === 'all' || mode === 'linux') {
  jobs.push({
    out: path.join(here, 'p2jora-native-linux'),
    env: { ...env, CGO_ENABLED: '0' },
    ldflags: '-s -w',
  });
}
for (const job of jobs) {
  const args = ['build', '-trimpath', `-ldflags=${job.ldflags}`, '-o', job.out, '.'];
  console.log('go', args.join(' '));
  const r = spawnSync(go, args, { cwd: src, stdio: 'inherit', env: job.env });
  if (r.status !== 0) { console.error(`FAILED: ${job.out}`); process.exit(r.status ?? 1); }
  const mb = (fs.statSync(job.out).size / 1048576).toFixed(1);
  console.log(`OK: ${job.out} (${mb} MB)`);
}
