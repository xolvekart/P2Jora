# P2Jora browser form — Netlify static package

Browser-এ P2Jora-র **online room** চলে: code / QR / share link দিয়ে
দূরের device join করে, file/message সরাসরি device থেকে device-এ যায়
(WebRTC, encrypted), signaling server শুধু পরিচয় করিয়ে দেয়।

**কাছের (একই Wi-Fi/LAN, internet ছাড়া) room browser-এ চলে না** —
browser LAN discovery করতে পারে না। ওটা desktop/mobile app-এর কাজ।
Web form-এর UI-তে সেটা স্পষ্ট লেখা আছে, কাছের room-এর button নেই।

## File

| File | কাজ |
|---|---|
| `index.html` | তৈরি browser form (build output) |
| `build-web.mjs` | `../app/index.html` থেকে `index.html` বানায়, signaling URL বসায় |
| `netlify.toml` | Netlify static deploy config (publish = এই folder) |
| `test-web.mjs` | local signaling দিয়ে দুটো browser context-এ যাচাই |
| `../signaling/test-live.mjs` | আসল live signaling দিয়ে online flow যাচাই |

## Signaling URL (live, বসানো আছে)

Signaling live: **https://p2jora.onrender.com** (Render free)।
এই folder-এর `index.html`-এ URL বসানোই আছে — ব্যবহারকারীকে
কিছু করতে হবে না। আবার বানাতে:

```bash
node build-web.mjs https://p2jora.onrender.com
```

সতর্কতা: Render free server ঘুমিয়ে গেলে প্রথম online room খুলতে
৩০–৬০ সেকেন্ড লাগতে পারে; UI status দেখিয়ে অপেক্ষা করে।

## Netlify-তে যেভাবে যাবে

বিকল্প দুটো:

1. **Drag-and-drop / manual deploy:** এই folder-টা (URL বসানো
   `index.html` সহ) Netlify Drop-এ ফেললেই site live। Repo লাগে না।
2. **Git থেকে:** repo-তে এই folder থাকলে Netlify site-এ publish
   directory `web` (বা repo কাঠামো অনুযায়ী path) বসাতে হবে; build
   command লাগে না, কারণ `index.html` আগেই বানানো থাকে।

Share link হবে `https://<site>.netlify.app/?online=CODE` — QR scan
করলেই join page খুলবে। নিজের domain পরে Netlify-তেই যোগ করা যায়।

Deploy-এর পর signaling-এর `ALLOWED_ORIGINS` env-এ এই site-এর origin
বসাতে হবে (যেমন `https://p2jora.netlify.app`), যাতে অন্য site থেকে
signaling ব্যবহার করা না যায়।

## Local যাচাই

```bash
node build-web.mjs http://127.0.0.1:8787
node test-web.mjs
```
