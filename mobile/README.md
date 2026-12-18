# P2Jora Android app (APK)

Phone-এ install করে test করার জন্য তৈরি। Store-এ upload হয়নি, push/publish
কিছুই হয়নি — শুধু local APK।

- **APK:** `P2Jora.apk` (প্রায় 24.8 MB, debug-signed — install/test চলবে,
  release signing পরে store-এর সময় হবে)
- **Package:** `com.xolvekart.p2jora`, version 1.0
- **Android:** 7.0 (API 24) বা তার উপরে; arm64 / arm / x86_64 সবই আছে

## কীভাবে বানানো

Desktop native exe-র একই Go LAN core (`gocore/`, wire protocol হুবহু এক)
gomobile দিয়ে Android library বানিয়ে Java WebView shell-এর ভেতরে বসানো।
App খুললে Go core phone-এর ভেতরেই local server চালু করে, WebView-তে
Radar Field UI দেখায়।

- **কাছের (LAN) room:** একই Wi-Fi-তে desktop exe-র room রাডারে node হিসেবে
  আসবে, tap করলেই join — host approval + ৪-digit matching code, lock, PIN,
  message, file accept + checksum সবই। Internet লাগবে না।
- **Online room:** live signaling (`p2jora.onrender.com`) দিয়ে code / QR /
  share link (`p2jora.netlify.app/?online=CODE`) join, approval, matching
  code, message, file। Server ঘুমিয়ে থাকলে প্রথমবার ৩০–৬০ সেকেন্ড লাগতে পারে।
- **QR scan:** home screen-এ "QR scan করে join করুন" button — camera
  permission চাইবে।
- **File পাঠানো:** phone-এর file picker থেকে। পাওয়া file save হবে
  **Downloads/P2Jora** folder-এ।

## Install করার ধাপ

1. `P2Jora.apk` phone-এ নিন (USB cable, বা নিজেকে WhatsApp/Drive-এ পাঠিয়ে
   download করুন)।
2. File-টায় tap করুন। Android "unknown app install" আটকালে
   **Settings → Allow from this source** চালু করে আবার install করুন।
3. Play Protect সতর্কতা দিলে **More details → Install anyway** (debug-signed
   বলে আসতে পারে)।
4. App খুলুন — "P2Jora" নামে, সবুজ radar icon। Camera permission শুধু QR
   scan চাপলেই চাইবে।

## Desktop-এর সাথে test

1. PC আর phone একই Wi-Fi-তে রাখুন। PC-তে `P2Jora.exe` চালু করে
   **কাছের room তৈরি করুন** (firewall prompt এলে Allow, Private network)।
2. Phone-এ P2Jora খুলুন — রাডারে PC-র room node আসার কথা। Tap করুন।
3. দুই screen-এ একই ৪-digit code মিলিয়ে PC থেকে **Allow** করুন।
4. Message আর একটা photo/file দুই দিকেই পাঠিয়ে দেখুন। Phone-এ পাওয়া file
   Downloads/P2Jora-তে যাবে।
5. উল্টোটাও দেখুন: phone-এ কাছের room খুলে PC থেকে join।
6. Online test: phone-এ **Online room তৈরি করুন**, PC browser-এ
   `p2jora.netlify.app` খুলে code দিয়ে join (বা QR scan)।

কাছের room না এলে: দুটো device সত্যিই একই Wi-Fi কিনা, PC firewall Allow
হয়েছে কিনা, router-এ AP/client isolation চালু আছে কিনা দেখুন। তখনও না হলে
code লিখে join করে দেখুন (কাছের room code ৬ character)।

## আবার build করা

Toolchain `tools/`-এ আছে (JDK 17, Android SDK 34, NDK r26d, gomobile —
প্রায় 2.9 GB, build-এর সময়ই শুধু লাগে)।

```bash
cd mobile
node build.mjs        # P2Jora.apk তৈরি + apksigner verify
node test-interop.mjs # mobilecore ↔ desktop protocol test (13 check)
```

## সৎ সীমা

- আসল phone-এ এখনো চালিয়ে দেখা হয়নি (এই environment-এ emulator/KVM নেই) —
  প্রথম আসল test phone-এই হবে। Core/protocol desktop-এর সাথে test করে
  প্রমাণ করা (discovery, matching code, chat, file checksum)।
- Online সরাসরি P2P (NAT traversal) আসল দুই network-এ এখনো অপ্রমাণিত;
  TURN এখনো সেট করা নেই, strict NAT-এ online join আটকাতে পারে।
- App background-এ গেলে Android core থামিয়ে দিতে পারে — বড় file পাঠানোর
  সময় app সামনে রাখুন।
- Debug-signed; Play Store-এর জন্য release keystore দিয়ে sign করতে হবে।
