// Metered Open Relay TURN support test — local stub API, no real
// credentials. Proves: /api/config returns Metered iceServers,
// responses are cached (stub hit once), the API key never appears in
// any client response, /health turnConfigured is true, and when the
// Metered API is down/slow the server falls back to the static
// TURN_*/STUN config without breaking room creation.
//
// Run: node test-metered.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const checks = [];
const ok = (name, cond, extra = '') => {
  checks.push([name, !!cond]);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- stub Metered API ----
const API_KEY = 'test-only-metered-key-12345';
let stubMode = 'ok';        // ok | down | slow
let stubHits = 0;
let stubSawKey = false;
const stub = http.createServer((req, res) => {
  stubHits += 1;
  const u = new URL(req.url, 'http://localhost');
  stubSawKey = u.searchParams.get('apiKey') === API_KEY;
  if (stubMode === 'down') { res.writeHead(500); return res.end('boom'); }
  const body = JSON.stringify([
    { urls: 'stun:stun.relay.metered.ca:80' },
    { urls: 'turn:global.relay.metered.ca:80', username: 'stub-user', credential: 'stub-cred' },
    { urls: 'turns:global.relay.metered.ca:443?transport=tcp', username: 'stub-user', credential: 'stub-cred' },
    { urls: 'https://evil.example/steal', username: 'x', credential: 'y' }, // must be filtered
  ]);
  if (stubMode === 'slow') {
    return setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(body); }, 6000);
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(body);
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const stubBase = `http://127.0.0.1:${stub.address().port}`;

let portSeq = 18787;
async function startServer(extraEnv) {
  const port = portSeq++;
  const proc = spawn('node', ['server.mjs'], {
    cwd: here,
    env: { ...process.env, PORT: String(port),
      METERED_APP_NAME: 'p2jora-test', METERED_API_KEY: API_KEY,
      METERED_API_BASE: stubBase, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[sig] ${d}`));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* not up yet */ }
    await sleep(100);
  }
  return { proc, base };
}
const getJson = async (url) => {
  const res = await fetch(url);
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
};

// ---- 1. Metered OK: config, cache, no key leak, health ----
stubMode = 'ok'; stubHits = 0;
{
  const { proc, base } = await startServer({});
  const health = await getJson(`${base}/health`);
  ok('health turnConfigured true with Metered env', health.json.turnConfigured === true, health.text);
  const cfg1 = await getJson(`${base}/api/config`);
  const urls = cfg1.json.iceServers.flatMap((s) => [s.urls].flat());
  ok('config has Metered TURN urls', urls.some((u) => u.startsWith('turn:global.relay.metered.ca')), urls.join(' '));
  ok('config has Metered TURNS url', urls.some((u) => u.startsWith('turns:')));
  ok('non-ice urls filtered out', !urls.some((u) => u.startsWith('https:')));
  ok('username/credential passed through',
    cfg1.json.iceServers.some((s) => s.username === 'stub-user' && s.credential === 'stub-cred'));
  ok('API key sent to Metered API server-side', stubSawKey);
  ok('API key NOT in config response', !cfg1.text.includes(API_KEY));
  const cfg2 = await getJson(`${base}/api/config`);
  const room = await fetch(`${base}/api/rooms`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Host' }) });
  const roomText = await room.text();
  const roomJson = JSON.parse(roomText);
  ok('room creation works + carries iceServers',
    room.status === 200 && roomJson.code?.length === 8 &&
    roomJson.iceServers.some((s) => [s.urls].flat().some((u) => u.startsWith('turn:'))),
    roomJson.code);
  ok('API key NOT in room response', !roomText.includes(API_KEY));
  ok('cache: stub hit exactly once across config+config+room', stubHits === 1, `hits=${stubHits}`);
  proc.kill();
}

// ---- 2. Metered down + static TURN env: fallback to coturn config ----
stubMode = 'down'; stubHits = 0;
{
  const { proc, base } = await startServer({
    TURN_URLS: 'turn:turn.example.com:3478', TURN_SECRET: 'test-coturn-secret' });
  const cfg = await getJson(`${base}/api/config`);
  const urls = cfg.json.iceServers.flatMap((s) => [s.urls].flat());
  ok('Metered down -> static TURN fallback', urls.includes('turn:turn.example.com:3478'), urls.join(' '));
  ok('fallback has ephemeral username/credential',
    cfg.json.iceServers.some((s) => s.username?.endsWith(':p2jora') && s.credential));
  ok('API key NOT in fallback response', !cfg.text.includes(API_KEY));
  const room = await fetch(`${base}/api/rooms`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' });
  ok('room creation still works when Metered down', room.status === 200);
  proc.kill();
}

// ---- 3. Metered down, no static TURN: STUN-only fallback ----
{
  const { proc, base } = await startServer({});
  const cfg = await getJson(`${base}/api/config`);
  const urls = cfg.json.iceServers.flatMap((s) => [s.urls].flat());
  ok('Metered down, no TURN env -> STUN only',
    urls.length > 0 && urls.every((u) => u.startsWith('stun:')), urls.join(' '));
  const health = await getJson(`${base}/health`);
  ok('health still ok + turnConfigured true (env set)', health.json.ok && health.json.turnConfigured === true);
  proc.kill();
}

// ---- 4. Metered slow: /api/config must not hang (3s timeout) ----
stubMode = 'slow';
{
  const { proc, base } = await startServer({});
  const t0 = Date.now();
  const cfg = await getJson(`${base}/api/config`);
  const elapsed = Date.now() - t0;
  const urls = cfg.json.iceServers.flatMap((s) => [s.urls].flat());
  ok('slow Metered -> timeout fallback, config not hung',
    elapsed < 5000 && urls.every((u) => u.startsWith('stun:')), `${elapsed}ms`);
  proc.kill();
}

// ---- 5. No Metered env: unchanged behaviour ----
{
  const port = portSeq++;
  const proc = spawn('node', ['server.mjs'], { cwd: here,
    env: { ...process.env, PORT: String(port),
      METERED_APP_NAME: '', METERED_API_KEY: '', TURN_URLS: '' },
    stdio: ['ignore', 'pipe', 'pipe'] });
  await sleep(600);
  const health = await getJson(`http://127.0.0.1:${port}/health`);
  ok('no TURN env at all -> turnConfigured false', health.json.turnConfigured === false, health.text);
  proc.kill();
}

stub.close();
const failed = checks.filter(([, pass]) => !pass);
console.log(`\n${checks.length - failed.length}/${checks.length} PASS`);
process.exit(failed.length ? 1 : 0);
