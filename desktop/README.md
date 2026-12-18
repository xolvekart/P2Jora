# P2Jora Desktop (portable exe)


Design: **E) Radar Field** — রাডারে মাঝখানে আপনি, চারপাশে কাছের device node হিসেবে; node-এ tap করলেই join।
একটাই file: **P2Jora.exe**। Install লাগবে না, admin permission লাগবে না,
pendrive থেকে double-click করলেই চলবে। Internet লাগবে না — দুই PC একই
LAN cable / router / Wi-Fi network-এ থাকলেই হবে ("no internet" দেখালেও
চলবে)। Bluetooth লাগবে না।

Branding: **P2Jora by XolveKart** — রাডার ring + জোড়া node icon, header/favicon/exe icon-এ বসানো। Logo system, রঙ আর ব্যবহারের নিয়ম: `../branding/brand-sheet.html` (SVG/PNG/ICO সব `../branding/`-এ, আবার বানাতে `python3 ../branding/make-branding.py`)।
Exe-র icon আর version info (ProductName P2Jora, CompanyName XolveKart) build-এর সময় `brand-exe.py` দিয়ে বসে — Bun-এর `--windows-icon` শুধু Windows-এ compile করলেই কাজ করে বলে।

Online room: **Online room তৈরি করুন** button-এ দূরের device-এর সাথে
room খুলবে (internet লাগবে, signaling https://p2jora.onrender.com
default বসানো)। Render free server ঘুমিয়ে থাকলে প্রথমবার জাগতে
৩০–৬০ সেকেন্ড লাগতে পারে, UI status দেখাবে। কাছের (LAN) room
internet ছাড়াই আগের মতোই চলবে।

## কীভাবে চালাবে

1. `P2Jora.exe` দুই PC-তেই copy করো (pendrive দিয়ে নিলেই হবে)।
2. দুই PC-তেই double-click করো।
   - **SmartScreen warning এলে** ("Windows protected your PC"): এটা আসে
     কারণ exe-টা এখনো code-signed না। **More info** → **Run anyway**
     চাপো।
   - **Windows Firewall prompt এলে**: **Allow access** চাপো, আর
     **Private network**-এর ঘরে tick রাখো। Allow না করলে অন্য PC
     তোমাকে খুঁজে পাবে না।
3. একটা কালো console window খুলবে আর browser-এ নিজে থেকে P2Jora
   page খুলে যাবে। Console-এ তোমার PC-র LAN address বড় করে লেখা
   থাকবে (যেমন `http://192.168.1.5:8977/`)।
4. বন্ধ করতে console window-টা close করলেই হবে।

Download করা file গুলো exe-র পাশে `P2Jora-data` folder-এ জমবে।

## দুই PC-তে test

1. দুই PC একই LAN cable/router-এ connect আছে কিনা দেখো। Internet
   না থাকলেও সমস্যা নেই।
2. দুই PC-তেই P2Jora.exe চালাও, Firewall prompt এলে Allow করো।
3. **PC-1 (host):** browser page-এ **Room তৈরি করুন** চাপো। Room code,
   QR আর share link দেখা যাবে।
4. **PC-2 (guest):** page-এ কাছের room list-এ PC-1-এর room দেখা
   যাওয়ার কথা — code টাইপ বা scan ছাড়াই। **Join** চাপো।
   - List-এ না দেখালে: PC-2-র browser-এ PC-1-এর console-এ লেখা
     LAN address-টা খোলো (যেমন `http://192.168.1.5:8977/`), অথবা
     room code দিয়ে join করো।
5. দুই screen-এই একই **৪-digit matching code** দেখা যাবে। মিলিয়ে
   দেখে host **Allow** চাপবে। তবেই guest room-এ ঢুকবে।
6. এবার দুই দিকেই message পাঠাও, তারপর একটা photo/file পাঠাও —
   অন্য PC-তে accept prompt আসবে, নিলে transfer হয়ে checksum
   মিলেছে দেখাবে।
7. Room lock চালু করে তৃতীয় কেউ join করতে পারে কিনা দেখো — পারার
   কথা না।

কোন ধাপে আটকালে console window-র লেখা আর browser page-এর
screenshot নিয়ে জানাও।

## সমস্যা হলে

- **Room list-এ দেখা যাচ্ছে না:** দুই PC একই network-এ আছে কিনা,
  Firewall-এ Allow করেছো কিনা, network profile Private কিনা দেখো।
  তারপর LAN address দিয়ে সরাসরি খুলে চেষ্টা করো।
- **Port ব্যস্ত:** app নিজে থেকে পরের free port নেবে, console-এ
  লেখা থাকবে কোন port-এ চলছে।
- **Browser নিজে খুললো না:** console-এ লেখা `http://127.0.0.1:8977/`
  address-টা browser-এ নিজে খোলো।

## আবার build করতে

```
node build.mjs           # P2Jora.exe (Windows) + p2jora-linux (test)
node test-desktop.mjs    # Linux binary দিয়ে দুই-instance test
```

Build হয় Bun compiler দিয়ে (`bun build --compile`): app server, offline
core, QR আর পুরো UI এক exe-র ভেতরে embed থাকে, আলাদা file লাগে না।
Exe-র size প্রায় 110 MB — এর বেশিরভাগই Bun runtime; app-এর নিজের
code মাত্র কয়েকশ KB। Native window (Tauri) হলে size অনেক কমবে, সেটা
পরের ধাপ হতে পারে — এখন UI default browser-এ খোলে।
