// Interop test: mobilecore (exact APK Go package, Linux harness) as host
// + desktop native Linux binary as guest, over the real LAN wire protocol
// via each side's local HTTP API + SSE. Also checks the mobile UI page and
// live online signaling room creation from the mobile UI's signaling base.
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const go = join(root, "..", "desktop", "native", "tools", "go", "bin", "go");
const env = {
  ...process.env,
  GOPATH: join(root, "tools", "gopath"),
  GOCACHE: join(root, "..", "desktop", "native", "tools", "gocache"),
  GOTMPDIR: join(root, "tools", "gotmp"),
};
execFileSync(go, ["build", "-o", join(root, "testharness", "harness"), "."],
  { cwd: join(root, "testharness"), env, stdio: "inherit" });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => {
  console.log((ok ? "PASS" : "FAIL"), name, extra);
  ok ? pass++ : fail++;
};

function sse(url) {
  const events = [];
  const waiters = [];
  const ctl = new AbortController();
  (async () => {
    try {
      const r = await fetch(url, { signal: ctl.signal });
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 2);
          if (line.startsWith("data:")) {
            const ev = JSON.parse(line.slice(5));
            events.push(ev);
            for (const w of [...waiters]) if (w.pred(ev)) { w.res(ev); }
          }
        }
      }
    } catch { }
  })();
  return {
    events,
    wait(pred, ms = 15000) {
      const found = events.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((res, rej) => {
        const w = { pred, res };
        waiters.push(w);
        setTimeout(() => rej(new Error("sse timeout")), ms);
      });
    },
    close: () => ctl.abort(),
  };
}
const api = async (base, action, body = {}) => {
  const r = await fetch(base + "/api/action", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, ...body }),
  });
  return r.json();
};
const state = async base => (await fetch(base + "/api/state")).json();

const mobDir = mkdtempSync(join(tmpdir(), "p2jora-mobile-"));
const deskDir = mkdtempSync(join(tmpdir(), "p2jora-desk-"));
const mob = spawn(join(root, "testharness", "harness"), [], {
  env: { ...process.env, P2JORA_DATA: mobDir, P2JORA_NAME: "MobileTestPhone" },
});
let mobPort = 0;
mob.stdout.on("data", d => {
  const m = String(d).match(/MOBILECORE_PORT (\d+)/);
  if (m) mobPort = +m[1];
});
const desk = spawn(join(root, "..", "desktop", "native", "p2jora-native-linux"), [], {
  env: { ...process.env, PORT: "18991", P2JORA_DATA: deskDir, P2JORA_NAME: "DesktopTestPC" },
});
try {
  for (let i = 0; i < 50 && !mobPort; i++) await sleep(200);
  check("mobilecore started", mobPort > 0, "port=" + mobPort);
  const M = `http://127.0.0.1:${mobPort}`, D = "http://127.0.0.1:18991";
  for (let i = 0; i < 50; i++) {
    try { await state(D); break; } catch { await sleep(200); }
  }
  const page = await (await fetch(M + "/")).text();
  check("mobile UI served (Bold Poster + signaling)",
    page.includes("INTERNET") && page.includes("ছাড়াই") &&
    page.includes("Online room তৈরি করুন") &&
    page.includes("https://p2jora.onrender.com") &&
    page.includes("https://p2jora.netlify.app/?online="));

  const mSse = sse(M + "/api/events"), dSse = sse(D + "/api/events");
  await sleep(500);
  await api(M, "create-room", { roomName: "MobileTestPhone-এর room" });
  const ms = await state(M);
  check("mobile host room created", !!ms.code, "code=" + ms.code);

  // Desktop discovers the mobile room (TCP probe fallback in this VM)
  let nearby = [];
  for (let i = 0; i < 20; i++) {
    await api(D, "discover");
    await sleep(700);
    nearby = (await state(D)).nearby || [];
    if (nearby.length) break;
  }
  check("desktop discovers mobile room", nearby.length > 0,
    JSON.stringify(nearby.map(r => r.roomName)));
  const room = nearby[0];

  await api(D, "join", { roomId: room.roomId, pin: "" });
  const joinReq = await mSse.wait(e => e.type === "core" &&
    e.event && e.event.type === "join-request");
  const guestWait = await dSse.wait(e => e.type === "core" &&
    e.event && (e.event.type === "join-pending" || e.event.matchingCode))
    .catch(() => null);
  const hostCode = joinReq.event.matchingCode;
  check("host approval prompt with matching code", !!hostCode, hostCode);
  if (guestWait) {
    check("matching code identical both sides",
      guestWait.event.matchingCode === hostCode,
      `${guestWait.event.matchingCode} = ${hostCode}`);
  }
  await api(M, "approve", { guestId: joinReq.event.guestId });
  await sleep(800);
  const ds = await state(D);
  check("desktop joined mobile room", ds.inRoom === true);

  await api(D, "chat", { text: "desktop theke hello" });
  const chat = await mSse.wait(e => e.type === "core" && e.event &&
    e.event.type === "chat" && String(e.event.text || "").includes("hello"));
  check("chat desktop -> mobile", !!chat);
  await api(M, "chat", { text: "mobile theke hello" });
  const chat2 = await dSse.wait(e => e.type === "core" && e.event &&
    e.event.type === "chat" && String(e.event.text || "").includes("mobile"));
  check("chat mobile -> desktop", !!chat2);

  // File desktop -> mobile, accept on mobile, checksum verify
  const data = randomBytes(300 * 1024);
  const sha = createHash("sha256").update(data).digest("hex");
  const up = await fetch(D + "/api/upload?name=test-photo.bin", {
    method: "POST", body: data,
  }).then(r => r.json());
  check("desktop file offer sent", up.ok === true, JSON.stringify(up).slice(0, 80));
  const offer = await mSse.wait(e => e.type === "core" && e.event &&
    e.event.type === "file-offer");
  await api(M, "accept-file", { fileId: offer.event.fileId });
  const done = await mSse.wait(e => e.type === "core" && e.event &&
    e.event.type === "file-received", 30000);
  check("mobile received file, checksum ok", done.event.ok === true,
    JSON.stringify(done.event).slice(0, 120));
  const saved = join(mobDir, "downloads", "test-photo.bin");
  check("saved file byte-identical",
    existsSync(saved) &&
    createHash("sha256").update(readFileSync(saved)).digest("hex") === sha);

  // Live online signaling: create a room via the same API the mobile UI uses
  try {
    const r = await fetch("https://p2jora.onrender.com/api/rooms", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "MobileTestPhone" }),
      signal: AbortSignal.timeout(75000),
    });
    const j = await r.json();
    check("live online room created via signaling", r.ok && !!j.code,
      "code=" + (j.code || JSON.stringify(j).slice(0, 80)));
  } catch (e) {
    check("live online room created via signaling", false, String(e).slice(0, 120));
  }
  mSse.close(); dSse.close();
} finally {
  mob.kill("SIGTERM"); desk.kill("SIGTERM");
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
