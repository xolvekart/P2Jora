# P2Jora app — Radar Field UI + offline core (wired)

Radar Field frontend এখন প্রমাণিত offline core-এর সাথে আসলেই যুক্ত।
আগের Preview/Demo simulated অংশ নেই: রাডারের কাছের room node, join approval,
chat, file transfer, room lock, PIN, QR — সব আসল।

Branding: **P2Jora by XolveKart** — রাডার ring + জোড়া node icon, header/favicon/exe icon-এ বসানো। Logo system, রঙ আর ব্যবহারের নিয়ম: `../branding/brand-sheet.html` (SVG/PNG/ICO সব `../branding/`-এ, আবার বানাতে `python3 ../branding/make-branding.py`)।

## কীভাবে চালাবেন

প্রতিটা device-এ একটা করে app server চলবে (পরে এটাই Tauri desktop /
Capacitor mobile-এর ভেতরে যাবে)। Node.js লাগবে, আর কিছু না —
কোনো `npm install` নেই, external dependency শূন্য।

```bash
# একটা device-এ
node server.mjs
# browser-এ খুলুন: http://127.0.0.1:8977/

# একই machine-এ দ্বিতীয় device simulate করতে
PORT=8978 P2JORA_NAME=LabPC-2 node server.mjs
# browser-এ খুলুন: http://127.0.0.1:8978/
```

Env: `PORT` (HTTP port, default 8977), `P2JORA_NAME` (device-এর নাম),
`P2JORA_DATA` (download/upload folder, default `./data-<PORT>`)।

ব্যবহার: এক device-এ "Room তৈরি করুন" (১ tap) → অন্য device-এর
"কাছের room" list-এ room-টা নিজে নিজে আসবে → Join → দুই screen-এ
একই ৪-digit code মিলিয়ে host Allow → message/file পাঠান। File এলে
receiver-কে accept করতে হবে, শেষে checksum মিললে Download link আসবে।

## Architecture

```
browser UI (index.html, এক file)
   │  POST /api/action · GET /api/events (SSE) · POST /api/upload
   ▼
app server (server.mjs) — প্রতিটা device-এ একটা
   │  core Peer চালায়, UI আর core-এর মধ্যে সেতু
   ▼
offline core (core.mjs) — LAN discovery, join/approval,
   encrypted chat, chunked file transfer + SHA-256
   │  সরাসরি LAN socket (TCP), discovery UDP multicast/broadcast
   │  + TCP probe fallback
   ▼
অন্য device-এর app server
```

- `index.html` — Radar Field UI, এক file, framework/CDN/font download নেই।
- `server.mjs` — frontend serve + core node + SSE bridge। শুধু Node built-in।
- `core.mjs` — `../poc/core.mjs`-এর adapted copy (PoC অপরিবর্তিত):
  room code, optional PIN, lock toggle, leave, আসল file accept prompt,
  byte-accurate progress event যোগ হয়েছে।
- `qr.mjs` + `qr-lib.cjs` — আসল QR, server-side SVG generate হয়
  (qrcode-generator, Kazuhiko Arase, MIT; license header file-এই আছে)।
  Frontend-এ QR code যায় না, শুধু `<img>` — তাই UI হালকা থাকে।
- `test-e2e.mjs` — ৩ instance (host/guest/stranger) headless browser-এ
  আসল UI দিয়ে পুরো flow test করে। `node test-e2e.mjs`

## Offline শর্ত — internet ছাড়া চলবে কিনা

Lab-এর PC গুলো LAN cable/router বা Wi-Fi dongle দিয়ে একই network-এ
থাকবে, internet থাকবে না ("no internet" দেখাবে) — এই অবস্থার জন্যই
বানানো:

- App server/UI/core কোনো external host, CDN, DNS বা internet-এর ওপর
  নির্ভর করে না। যাচাই করা: shipped code-এ external URL নেই (শুধু
  local LAN address-এর share link, SVG namespace, আর QR library-র
  license comment), সব asset local, সব import Node built-in বা local file।
- Bluetooth বা Wi-Fi Direct-এর ওপর কোনো নির্ভরতা নেই — LAN পথই মূল
  ভরসা, তাই Bluetooth/Wi-Fi dongle ছাড়া PC-তেও চলবে, শুধু LAN cable/
  router-এ connect থাকলেই হবে।
- Discovery: UDP multicast/broadcast announce (আসল LAN পথ) + TCP probe
  fallback। দুটোই local network-এর ভেতরে, internet লাগে না।

## যা প্রমাণিত (এই VM-এ, simulation)

`node test-e2e.mjs` — ১৯/১৯ PASS, console error শূন্য:

1. Host ১ tap-এ room, আসল room code + share link + QR।
2. QR decode যাচাই: screenshot-এর QR jsQR দিয়ে decode করে হুবহু
   share link পাওয়া গেছে (`http://…/?join=<code>`)।
   (Headless shell-এ BarcodeDetector নেই, তাই jsQR ব্যবহার হয়েছে;
   QR encoder নিজে vendored MIT library।)
3. Guest রাডারের কাছের room node-এ host-এর room দেখে (code/scan ছাড়া)।
4. Join-এ দুই UI-তেই একই ৪-digit matching code, host Allow-এর পর join।
5. Chat দুই দিকেই আসল core দিয়ে।
6. File: guest photo পাঠায় → host accept prompt → আসল chunked transfer
   + progress → checksum মিলেছে → Download করা file byte-identical
   (SHA-256 মিলিয়ে দেখা)।
7. Room lock: stranger join করতে পারে না।
8. PIN: ভুল PIN-এ আটকায়, ঠিক PIN-এ host approval পর্যন্ত যায়,
   host Deny করলে বাইরেই থাকে।
9. Mobile 390px-এ wired room, horizontal overflow নেই।
   Screenshot: `screenshots/wired-*.png`

## সৎ সীমাবদ্ধতা / এখনো বাকি

- **আসল LAN cable-এ দুই PC test এখনো বাকি।** এখানে একই machine-এ
  ৩টা instance simulate করা হয়েছে। এই VM-এ UDP send blocked
  (`send EPERM`), তাই discovery প্রমাণ হয়েছে TCP probe fallback দিয়ে;
  আসল LAN-এ UDP multicast/broadcast announce চলবে কিনা আসল দুই
  device-এ যাচাই করতে হবে। Windows firewall prompt-ও তখন দেখা যাবে।
- **Online room (দূরের device) এখনো নেই:** signaling server + TURN
  বাকি। Share link/QR এখন local LAN address-এর; public
  `p2jora.app/r/CODE` link online ধাপে আসবে। UI-র footer-এ এটা
  স্পষ্ট লেখা আছে।
- **Packaging বাকি:** Tauri desktop (portable exe), Capacitor mobile,
  browser form — এই server+UI-ই সেগুলোর ভেতরে যাবে।
- Frontend size: index.html এখন online room সহ ~68 KB।
  তবু কোনো CDN/font নেই, local server থেকে সাথে সাথে load হয়।

## আসল দুই PC-তে test-এর ধাপ

1. দুই PC একই LAN cable/router-এ connect করুন (internet না থাকলেও চলবে)।
2. দুটোতেই Node.js থাকলে এই folder copy করে `node server.mjs` চালান
   (নাম আলাদা দিতে `P2JORA_NAME=LabPC-1` ইত্যাদি)।
3. প্রতিটা PC-র browser-এ `http://127.0.0.1:8977/` খুলুন।
   Windows firewall চাইলে Allow করুন (private network)।
4. একটায় room খুলুন, অন্যটার রাডারের কাছের room node-এ আসে কিনা দেখুন
   (UDP discovery-র আসল যাচাই এটাই)।
5. Join → matching code মিলিয়ে Allow → message আর একটা বড় file
   পাঠিয়ে checksum/download যাচাই করুন।
