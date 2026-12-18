# P2Jora

**Offline LAN file sharing for computer labs — no internet, no account, no cloud upload.**

P2Jora puts every PC in a computer lab into one room over the local network (cable or Wi-Fi). Install the software on each PC, one person creates a room, and everyone else sees it in a nearby-rooms list and taps to request to join — no codes to type, no internet needed. Files, photos, messages and code go directly from PC to PC. Built for labs of 30–50 PCs where the internet is missing, slow, or not allowed during class.

For devices that are not on the same network, there is also an **online room**: join with an 8-character code, QR, or share link. The signaling server only introduces the two sides; files and messages travel peer-to-peer over an encrypted WebRTC data channel.

**Live site & downloads:** https://p2jora.netlify.app (Windows + Android)

![P2Jora home screen](docs/screenshots/home-desktop.png)

![Online room join dialog](docs/screenshots/online-room.png)

### Features

- **Nearby rooms (offline):** rooms on the same LAN/Wi-Fi appear automatically — tap to send a join request. No internet, Bluetooth, or Wi-Fi Direct needed.
- **Online rooms:** 8-character random code, QR code, and share link.
- **Host approval:** nobody enters without the host allowing them, one by one.
- **Matching code:** both screens show the same 4-digit code derived from the key exchange.
- **Room lock + optional PIN**, verified directly with the host.
- **Direct transfer:** files arrive without an extra accept prompt; SHA-256 checksum verified after transfer.
- **No account, no tracking, no ads.** Nothing is uploaded to or stored on a server.
- **Forms:** Windows desktop app (portable exe, no install/admin), Android app, and a web version for online rooms.

> Note: the browser version cannot discover nearby LAN rooms (browsers cannot scan the local network) — offline lab rooms need the installed Windows/Android software. The Windows exe is currently unsigned, so SmartScreen may show a warning: **More info → Run anyway**.

বাংলা বিবরণ নিচে আছে।

---


Internet ছাড়াই computer lab-এর সব PC এক room-এ — account ছাড়া, cloud-এ upload ছাড়া, সরাসরি PC থেকে PC-তে file, photo, message আর code পাঠানোর tool।

মূল focus: একই LAN-এ ৩০–৫০টা lab PC, internet না থাকলেও software install থাকলেই কাছের room নিজে থেকে দেখা যায়, tap করলেই join request যায়। দূরের device-এর জন্য online room-ও আছে: code, QR বা share link দিয়ে join।

**Live:** https://p2jora.netlify.app (Windows/Android download ওখানেই)

## Form

| Form | কোথায় | কীভাবে |
|---|---|---|
| Desktop native | `desktop/native/` | Go + WebView2, নিজের window, portable exe (install/admin লাগে না), Ctrl+Alt+J hide/show |
| Desktop portable | `desktop/` | Bun compile, browser-এ UI খোলে, portable exe |
| Android | `mobile/` | একই Go core (gomobile) + Java WebView shell, APK |
| Web | `web/` | Browser form, online room (কাছের LAN room browser-এ চলে না, software লাগে) |
| Online server | `signaling/` | শুধু পরিচয় করিয়ে দেয়, file/message server দিয়ে যায় না |

মূল UI + offline core: `app/` (Bold Poster design)।

## কীভাবে কাজ করে

- **কাছের room (offline):** একই LAN/Wi-Fi-তে host room খুললে কাছের device-এর list-এ room দেখা যায় — code টাইপ বা scan লাগে না, tap করলেই join request যায়। Internet, Bluetooth বা Wi-Fi Direct লাগে না।
- **Online room:** ৮-character random code, QR আর share link (`?online=CODE`)। Signaling server শুধু দুই পক্ষকে পরিচয় করিয়ে দেয়; message/file যায় সরাসরি peer-to-peer WebRTC data channel-এ (DTLS encrypted)। Server file/message দেখতে পারে না, জমাও রাখে না।

## নিরাপত্তা

- Room-এ ঢুকতে host approval বাধ্যতামূলক — অনুমতি ছাড়া কেউ ঢুকতে পারে না, Allow একে একে।
- দুই screen-এ একই ৪-digit matching code (key exchange / DTLS fingerprint থেকে)।
- Room lock আর ঐচ্ছিক PIN; PIN যাচাই হয় সরাসরি host-এর কাছে, server PIN দেখে না।
- File সরাসরি পৌঁছায় (আলাদা accept prompt নেই), transfer শেষে SHA-256 checksum মিলিয়ে যাচাই হয়।
- কাছের room-এর message/file encrypted (ECDH থেকে session key)।

## Build / run

- **App (dev):** `cd app && node server.mjs` → `http://127.0.0.1:8977/`
- **Desktop native:** `desktop/native/README.md` দেখুন (`node build.mjs`)
- **Desktop portable:** `desktop/README.md` দেখুন (`node build.mjs`)
- **Android:** `mobile/README.md` দেখুন (`node build.mjs`, JDK/Android SDK/NDK লাগে)
- **Web:** `cd web && node build-web.mjs https://p2jora.onrender.com`
- **Signaling:** `cd signaling && node server.mjs` (env: `PORT`, `ALLOWED_ORIGINS`, `METERED_APP_NAME`, `METERED_API_KEY` — কোনো credential code-এ নেই)

## সৎ সীমা

- Online server free tier-এ — ঘুমিয়ে গেলে প্রথম room খুলতে ৩০–৬০ সেকেন্ড লাগতে পারে।
- TURN relay quota মাসে 500 MB (Metered free, card ছাড়া)। সরাসরি connection হলে quota খরচ হয় না; quota শেষ হলে strict NAT-এ online join আটকাতে পারে, কাছের room তখনো চলবে।
- Online file browser memory-তে জমে — খুব বড় file-এ সীমা আছে।
- Desktop exe এখনো unsigned — Windows SmartScreen-এ More info → Run anyway লাগতে পারে; firewall prompt-এ Allow access (Private network) দিতে হবে।

## License

MIT — `LICENSE` দেখুন।

## Code signing policy

Windows build (`P2Jora.exe`) GitHub Actions workflow
`.github/workflows/build-windows.yml` দিয়ে এই repository-র source থেকে
তৈরি হয় এবং artifact হিসেবে upload হয়।

- **Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)** — signing অনুমোদন হলে প্রতিটি release build ওই পথেই sign হবে।
- **Team roles:** Author ও reviewer — Md Sadek Hossain Pranto ([@xolvekart](https://github.com/xolvekart)); approver-ও তিনিই। অন্য কারো signing request অনুমোদনের অধিকার নেই।
- শুধু এই repository-র tagged release থেকে তৈরি artifact-ই sign করা হবে; বাইরের বা হাতে বানানো binary sign হবে না।
- Signing-এর আগে প্রতিটি release-এর source ও build log যাচাই করা হয়।

## Privacy

- কোনো account লাগে না, কোনো personal data collect হয় না।
- File, photo আর message সরাসরি device থেকে device-এ যায় (peer-to-peer); কোনো server-এ upload, store বা log হয় না।
- Online room-এর signaling server শুধু দুই পক্ষকে পরিচয় করিয়ে দেয় — file/message server দেখতে পারে না।
- কোনো analytics, tracking বা advertising নেই।
