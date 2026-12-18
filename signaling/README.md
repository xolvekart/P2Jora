# P2Jora Signaling Server — online room-এর পরিচয় করিয়ে দেওয়ার server

দূরের device (আলাদা network/internet) যাতে room code, QR বা share link
দিয়ে join করতে পারে, তার জন্য এই ছোট্ট server।

## এটা কী করে, কী করে না

- **করে:** online room তৈরি (৮-character random code, যেমন `T48H-Q683`),
  code জানা guest-কে host-এর সাথে পরিচয় করিয়ে দেওয়া, WebRTC
  offer/answer/ICE message দুই পক্ষের মধ্যে relay করা, QR ছবি বানানো,
  STUN/TURN config দেওয়া।
- **করে না:** message/file এই server দিয়ে যায় না — সেগুলো সরাসরি
  peer-to-peer WebRTC data channel-এ যায় (DTLS encrypted)। Server
  file/message দেখতে পারে না, কোথাও জমাও রাখে না (সব memory-তে,
  restart হলেই room শেষ)। Room/member-এর কোনো public list নেই —
  code না জানলে room আছে কিনা জানার উপায় নেই।

## নিরাপত্তা

- Room code ৮ character, ৩১-character alphabet থেকে random
  (প্রায় ৪০ bit) — পুরোনো ৫-digit code-এর মতো অনুমান করা যায় না।
  Join চেষ্টায় IP rate-limit (১০ মিনিটে ২০ বার), ভুল code-এ generic
  error (room আছে কিনা বোঝা যায় না)।
- Host approval বাধ্যতামূলক। দুই screen-এ একই ৪-digit matching code
  আসে WebRTC DTLS fingerprint থেকে — মাঝখানে কেউ connection বদলে
  দিলে code মিলবে না।
- Room lock আর ঐচ্ছিক PIN online-এও কাজ করে। PIN যাচাই হয় সরাসরি
  host-এর কাছে data channel-এ, signaling server PIN দেখে না।
- File receiver accept prompt + SHA-256 checksum আগের মতোই।
- প্রতিটা client-এর আলাদা random token; signal শুধু একই room-এর
  নির্দিষ্ট peer-কেই পাঠানো যায়, শুধু offer/answer/ICE আকারের।
- কোনো dependency নেই (Node built-ins শুধু) — পুরোনো server-এর মতো
  missing module-এ crash করার সুযোগ নেই। Health check: `GET /health`।

## Local-এ চালানো

```bash
cd signaling
node server.mjs            # http://127.0.0.1:8787/health
```

App-কে এই server দেখাতে URL-এ `?signal=http://127.0.0.1:8787` যোগ
করুন (একবার দিলে browser মনে রাখবে), অথবা deploy-এর পর
`app/index.html`-এর `SIGNALING_DEFAULT`-এ আসল URL বসিয়ে exe rebuild
করুন — তাহলে ব্যবহারকারীকে কিছুই করতে হবে না।

Test: `node test-online.mjs` — local signaling + test TURN relay দিয়ে
দুটো আলাদা browser context-এ পুরো online flow (২১টা check)।
`test-turn.mjs` শুধু test-এর জন্য (build VM-এ UDP বন্ধ বলে দরকার);
production TURN নয়।

## Env config

| Env | কাজ |
|---|---|
| `PORT` | listen port (default 8787; Render নিজে দেয়) |
| `ALLOWED_ORIGINS` | CORS origin তালিকা, comma দিয়ে (default `*`; deploy-এর পর নিজের domain বসানো ভালো) |
| `STUN_URLS` | comma দিয়ে STUN url (default Google public STUN) |
| `TURN_URLS` | comma দিয়ে TURN url, যেমন `turn:turn.example.com:3478,turns:turn.example.com:5349` |
| `TURN_SECRET` | coturn `static-auth-secret` — server প্রতিবার মেয়াদি (ephemeral) credential বানিয়ে দেয়, **এটাই পছন্দের পথ** |
| `TURN_USERNAME` / `TURN_PASSWORD` | static credential (fallback; `/api/config` থেকে যে কেউ পড়তে পারে, তাই নিজের TURN-এ secret পথটাই ব্যবহার করুন) |
| `METERED_APP_NAME` + `METERED_API_KEY` | Metered Open Relay TURN (নিচে দেখুন); দুটোই থাকলে এটাই অগ্রাধিকার পায় |
| `ROOM_TTL_MS` | নিষ্ক্রিয় room-এর মেয়াদ (default ২ ঘণ্টা) |

কোনো credential code-এ hardcode করা নেই — সব env থেকে।

## TURN কেন লাগতে পারে

বেশিরভাগ network-এ সরাসরি P2P হয় (STUN দিয়েই)। কিন্তু strict NAT /
কিছু mobile network-এ সরাসরি পথ হয় না — তখন TURN relay দিয়ে
encrypted data ঘুরে যায় (TURN server-ও content দেখতে পারে না, শুধু
relay করে)। TURN সেট করা না থাকলে ওই network গুলোতে online join
আটকে যেতে পারে; UI তখন সৎভাবে সেটা বলবে, কাছের (LAN) room তখনো চলবে।

বিকল্প:
1. **নিজের coturn** একটা ছোট VPS-এ — সবচেয়ে নির্ভরযোগ্য, খরচ
   মাসে কয়েক dollar থেকে শুরু (provider অনুযায়ী), bandwidth-ই মূল
   খরচ। `TURN_SECRET` পথে credential নিরাপদ।
2. **Metered Open Relay (free)** — নিচের অংশ দেখুন, code তৈরি আছে।
3. **TURN ছাড়া শুরু** — বেশিরভাগ user চলবে, strict NAT-এ আটকালে
   পরে যোগ করা যাবে শুধু env বসিয়ে, code বদল লাগবে না।

## Metered Open Relay TURN (free 20 GB/month)

Metered-এর free Open Relay-তে মাসে **20 GB** TURN bandwidth পাওয়া
যায়। Code তৈরি আছে — শুধু credentials বসালেই চালু হবে:

1. [metered.ca](https://www.metered.ca)-তে free account খুলে
   Open Relay / TURN app তৈরি করুন। Dashboard থেকে **app name**
   (যেমন `p2jora`, যার ঠিকানা `<appname>.metered.live`) আর
   **API key** পাওয়া যাবে।
2. Render dashboard-এ signaling service-এর **Environment**-এ দুটো
   env বসান:
   - `METERED_APP_NAME` = app name
   - `METERED_API_KEY` = API key
   তারপর service redeploy/restart হবে (Render env বদলালে নিজে করে)।
3. যাচাই: `GET /health`-এ `turnConfigured: true` আর
   `GET /api/config`-এ `turn:`/`turns:` url দেখা যাবে।

কীভাবে কাজ করে: server নিজে
`https://<appname>.metered.live/api/v1/turn/credentials?apiKey=...`
call করে iceServers এনে client-কে দেয় — **API key client-এর কাছে
কখনো যায় না**। Response ১ ঘণ্টা cache থাকে, তাই প্রতিবার API call
হয় না। অগ্রাধিকার: Metered থাকলে সেটা, না হলে `TURN_URLS` env,
না হলে শুধু STUN। Metered API down/slow হলে (৩ সেকেন্ড timeout)
server আগের cache বা static config-এ fallback করে — room ভাঙে না।

Quota শেষ হলে: ওই মাসের বাকি সময় TURN relay পাওয়া যাবে না, কিন্তু
**সরাসরি P2P connection তখনো চলবে** (বেশিরভাগ network-এ ওটাই হয়)।
শুধু strict NAT / কিছু mobile network-এর user online join-এ আটকাতে
পারে, UI সেটা সৎভাবে বলবে। পরের মাসে quota আবার চালু হবে।

Test: `node test-metered.mjs` — local stub API দিয়ে cache, fallback,
timeout আর API key leak না হওয়া যাচাই (আসল credential লাগে না)।

## Deploy হয়ে গেছে — live

Signaling server live: **https://p2jora.onrender.com**
(Render free web service `p2jora`, health check `/health` যাচাই করা)।
App, web form আর দুটো exe-তেই এই URL default বসানো আছে —
ব্যবহারকারীকে কিছু করতে হয় না।

সতর্কতা (free tier): server ঘুমিয়ে গেলে প্রথম online room খুলতে
জাগতে ৩০–৬০ সেকেন্ড পর্যন্ত লাগতে পারে। UI তখন status দেখায় আর
অপেক্ষা করে (timeout ৭৫ সেকেন্ড); একবার জাগলে স্বাভাবিক গতি।
এই cold start-ই free পথের মূল আপস।

বাকি ধাপ:
1. **Frontend (browser form) → Netlify**: `../web/` package তৈরি
   (live URL বসানো `index.html` সহ), deploy আলাদাভাবে হবে।
   Share link হবে `https://<site>/?online=CODE`।
2. Netlify deploy-এর পর signaling-এর `ALLOWED_ORIGINS` env-এ
   site-এর origin বসাতে হবে।
3. **TURN**: এখন ছাড়া চলছে (`turnConfigured: false`)। Strict NAT /
   কিছু mobile network-এ সরাসরি connection নাও হতে পারে, UI সেটা
   সৎভাবে বলে। Metered Open Relay-এর code তৈরি (উপরে দেখুন) —
   account খুলে `METERED_APP_NAME` + `METERED_API_KEY` env বসিয়ে
   এই code deploy করলেই চালু। অথবা নিজের coturn হলে
   `TURN_URLS` + `TURN_SECRET`।

Live test: `node test-live.mjs` — আসল live server দিয়ে দুটো
browser context-এ online flow (VM-এর browser সরাসরি internet-এ
যেতে পারে না বলে local forward proxy দিয়ে live server-এ পাঠানো
হয়; room/join/signal সবই live server-এই হয়)।
