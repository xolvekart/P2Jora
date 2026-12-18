# P2Jora Native — Desktop (নিজের window-তে খোলে)


Design: **Coral Paper** — কাছের room list থেকে tap করলেই join।
একটাই file: **`P2Jora.exe`** (প্রায় 8 MB)। Install লাগবে না, admin
permission লাগবে না — pendrive থেকে double-click করলেই নিজের native
window-তে খুলবে, browser-এ নয়, console window-ও আসবে না। Internet
লাগবে না; PC গুলো একই LAN cable / router / Wi-Fi network-এ থাকলেই হবে
("no internet" দেখালেও চলবে)। Bluetooth লাগবে না।

Branding: **P2Jora by XolveKart** — coral দুই-dot icon, header/favicon/exe icon-এ বসানো। Logo system, রঙ আর ব্যবহারের নিয়ম: `../../branding/brand-sheet.html` (SVG/PNG/ICO সব `../../branding/`-এ, আবার বানাতে `python3 ../../branding/make-branding.py`)।
Exe-তে multi-size icon (16–256px) আর version info (ProductName P2Jora, CompanyName XolveKart) embed করা; window title "P2Jora by XolveKart — <device name>"।

Online room: **Online room তৈরি করুন** button-এ দূরের device-এর সাথে
room খুলবে (internet লাগবে, signaling https://p2jora.onrender.com
default বসানো)। Render free server ঘুমিয়ে থাকলে প্রথমবার জাগতে
৩০–৬০ সেকেন্ড লাগতে পারে, UI status দেখাবে। কাছের (LAN) room
internet ছাড়াই আগের মতোই চলবে।

আগের `../P2Jora.exe` (110 MB, browser-এ খোলে) আলাদা আছে, এটা তার
native version। দুটো একই LAN-এ একসাথে চলতে পারে — এক PC-তে native,
আরেক PC-তে আগেরটা, তবু connect হবে।

## চালানোর ধাপ

1. `P2Jora.exe` দুই PC-তেই copy করো, দুটোতেই double-click।
2. **SmartScreen warning** এলে (exe unsigned বলে): **More info → Run anyway**।
3. **Firewall prompt** এলে: **Allow access**, **Private network**-এ tick
   রাখো — না হলে অন্য PC room খুঁজে পাবে না। (Network profile Public
   থাকলে Windows Settings → Network-এ Private করে নাও।)
4. Window খুলবে, device নাম PC-র hostname থেকে আসবে। LAN address
   room screen-এর share link-এ দেখা যাবে।
5. PC-1-এ **Room তৈরি করুন** (১ tap) → PC-2-তে কাছের room list থেকে
   **Join** → দুই screen-এ ৪-digit matching code মিলিয়ে host **Allow**
   → message আর photo/file পাঠাও। File সরাসরি আসবে, accept চাপতে হবে না।
6. Download করা file exe-র পাশে **`P2Jora-data/downloads`** folder-এ
   জমবে। Window বন্ধ করলেই app বন্ধ।

## WebView2 লাগবে কি?

Native window-টা Windows-এর **WebView2** (Edge-এর engine) ব্যবহার করে।
Windows 11-এ আর হালনাগাদ Windows 10-এ এটা সাধারণত আগে থেকেই থাকে,
আলাদা কিছু install করতে হয় না। খুব পুরোনো Windows-এ WebView2 না
থাকলে app নিজে থেকে default browser-এ UI খুলে দেবে — কাজ চলবে,
শুধু native window-র বদলে browser-এ দেখাবে। (Lab-এ internet না
থাকলে WebView2 আলাদা করে install করা যাবে না, তাই ওই fallback-টাই
ভরসা; window না খুললে browser খুলেছে কিনা দেখো।)

## সমস্যা হলে

- **Room list-এ দেখা যাচ্ছে না:** দুই PC একই network-এ আছে কিনা, firewall
  Allow করা হয়েছে কিনা, network Private কিনা দেখো। কিছুক্ষণ অপেক্ষা
  করো — list নিজে থেকে refresh হয়। তবু না হলে host-এর room code
  অন্য PC-তে টাইপ করে Join করো।
- **Window খুলছে না, browser-ও না:** exe-টা আবার double-click করো;
  port ব্যস্ত থাকলে app নিজে পরের free port নেয়। Antivirus আটকালে
  allow/exception দাও।
- **File আসছে না:** room lock চালু থাকলে নতুন কেউ join করতে পারবে না।
  Checksum না মিললে file-টা আবার পাঠাও।

## আবার build করতে

```
node build.mjs
```

Go toolchain না থাকলে script নিজে `tools/`-এ download করে নেবে
(শুধু build-এর সময় internet লাগে; app চলার সময় লাগে না)।
Test: `node test-native.mjs` (দুটো instance, পুরো flow, screenshot
`screenshots/native/`-এ)।

## Computer lab-এ ৩০–৫০টা PC (main focus: offline LAN)

P2Jora-র মূল ব্যবহার এটাই — lab-এ internet না থাকলেও একই LAN-এ
৩০–৫০টা PC সহজে connect হবে।

1. সব PC-তে `P2Jora.exe` copy করে চালাও (pendrive থেকেই চলবে)।
2. প্রথমবার **SmartScreen** এলে **More info → Run anyway**, **Firewall**
   prompt এলে **Allow access** + **Private network** tick — প্রতিটা PC-তে
   একবারই লাগবে। এটা না দিলে ওই PC room খুঁজে পাবে না, অন্যরা তাকেও না।
3. Teacher/host PC-তে **কাছের room তৈরি করুন**। বাকি PC-তে room-টা
   list-এ নিজে থেকে আসবে — code টাইপ/scan লাগবে না, tap করে join।
   Broadcast আটকানো network হলেও app নিজে থেকে subnet খুঁজে room
   বের করে (কয়েক সেকেন্ড বেশি লাগতে পারে)।
4. Host প্রতিজনকে **Allow** দেবে — দুই screen-এর ৪-digit matching code
   মিলিয়ে। ৩০–৫০ জনে একে একে Allow চাপতে হবে, এটা নিরাপত্তার জন্য।
5. Host-এর PC-টা সম্ভব হলে LAN cable-এ রাখো — file সবার কাছে host
   হয়ে যায়, তাই host-এর connection-ই গতির সীমা। বড় file ৫০ জনে
   পাঠালে সময় লাগবে (file-টা ৫০ বার যাওয়ার সমান data)।
6. একজন PC ধীর/আটকে গেলে তার file-টা বাদ যেতে পারে (checksum মিলবে
   না দেখাবে) — বাকিদেরটা ঠিক যাবে, তাকে আবার পাঠালেই হবে।

সৎ সীমা: router-এ client/AP isolation চালু থাকলে PC গুলো একে অপরকে
দেখতেই পাবে না — সেটা network setting, app দিয়ে ভাঙা যাবে না।
