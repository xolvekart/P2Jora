// P2Jora browser form build — app/index.html থেকে web/index.html বানায়।
//
// ব্যবহার:
//   node build-web.mjs https://p2jora.onrender.com
//   node build-web.mjs            (URL ছাড়া: placeholder থাকবে, online
//                                  button সৎভাবে বলবে server সেট হয়নি)
//
// Browser form-এ কাছের (LAN) room চলতে পারে না — browser LAN discovery
// করতে পারে না, ওটা desktop/mobile app-এর কাজ। তাই web build-এ কাছের
// room-এর button লুকানো, রাডার/লেখা সৎভাবে সেটা বলে, আর LAN core-এর
// /api/* call বন্ধ (Netlify-তে ওগুলো 404 হতো)। Online room পুরোপুরি চলে।
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'app', 'index.html');
const out = path.join(here, 'index.html');
const signalUrl = (process.argv[2] || '').replace(/\/$/, '');
if (signalUrl && !/^https?:\/\/[^\s"']+$/.test(signalUrl)) {
  console.error('ভুল signaling URL:', signalUrl);
  process.exit(1);
}

let html = fs.readFileSync(src, 'utf8');
const must = (from, to, label) => {
  if (!html.includes(from)) {
    console.error(`BUILD FAIL: "${label}" পাওয়া যায়নি — app/index.html বদলেছে কিনা দেখুন`);
    process.exit(1);
  }
  html = html.split(from).join(to);
};

// 1) Signaling URL বসানো (বা app-এর default যেমন আছে তেমন রাখা).
// app/index.html-এ এখন live URL-ই default; argument দিলে সেটা দিয়ে
// বদলে দেওয়া হয়, না দিলে app-এর default-ই web form-এ যায়।
if (signalUrl) {
  const re = /const SIGNALING_DEFAULT="[^"]*";/;
  if (!re.test(html)) {
    console.error('BUILD FAIL: "SIGNALING_DEFAULT" পাওয়া যায়নি — app/index.html বদলেছে কিনা দেখুন');
    process.exit(1);
  }
  html = html.replace(re, `const SIGNALING_DEFAULT="${signalUrl}";`);
}

// 2) LAN core বন্ধ — browser form-এ /api/* নেই
must('try{es=new EventSource("/api/events");}catch{}',
  '/* web form: LAN core নেই, শুধু online room */', 'LAN EventSource');
must('fetch("/api/state").then(r=>r.json()).then(st=>{lanState=st;render(st);})\n  .catch(()=>{render({me:{name:myName()},inRoom:false,nearby:[]},true);});',
  // setTimeout: lanState/O পরে declare হয়, synchronous render-এ TDZ error হবে
  'setTimeout(()=>render({me:{name:myName()},inRoom:false,nearby:[]},true),0);', 'LAN state fetch');

// 3) কাছের room button + তালিকা লুকানো (Bold Poster layout)
must('<button class="btn-outline nearby-btn" id="createBtn" type="button">',
  '<button class="btn-outline nearby-btn" id="createBtn" type="button" hidden>', 'createBtn');
must('<div class="nearby-card">',
  '<div class="nearby-card" hidden>', 'nearby card');
must('<body>', '<body class="web-form">', 'web-form body class');
must('<div class="app-dl-row" id="appDlRow" hidden>', '<div class="app-dl-row" id="appDlRow">', 'app download row');
// footer এখন এক line — app/web দুটোতেই একই, বদলানোর দরকার নেই
must('"Offline — LAN mode"', '"Offline — internet লাগবে"', 'net pill offline');

// app-এর inline favicon বাদ — web-এ file favicon-ই একমাত্র (duplicate নয়)
html = html.replace(/<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]*">\n/, '');
if (html.includes('data:image/svg+xml,%3Csvg')) { console.error('BUILD FAIL: inline favicon রয়ে গেছে'); process.exit(1); }

// app-এর নিজের description meta বাদ — নিচে একটাই বসবে (duplicate নয়)
must('<meta name="description" content="Account ছাড়া, cloud upload ছাড়া সরাসরি device থেকে device-এ file, photo আর message পাঠান।">\n',
  '', 'app description meta');

// 4) Favicon + share preview (OG/Twitter) — Bold Poster icon file গুলো এই
// folder-এই থাকে (favicon.png/svg, apple-touch-icon.png, og-image.png),
// zip/deploy-এ index.html-এর সাথে যায়। App/exe-তে inline SVG favicon-ই
// থাকে, তাই এগুলো শুধু web form-এ বসে।
must('<meta name="theme-color" content="#07142b">', `<meta name="theme-color" content="#07142b">
<link rel="canonical" href="https://p2jora.netlify.app/">
<meta name="robots" content="index, follow, max-image-preview:large">
<link rel="icon" type="image/svg+xml" href="/favicon.svg?v=11">
<link rel="icon" type="image/png" sizes="512x512" href="/favicon.png?v=11">
<link rel="icon" href="/favicon.ico?v=11" sizes="16x16 32x32 48x48">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=11">
<meta name="description" content="Account নেই, cloud-এ upload নেই। Windows software install করলেই একই LAN-এ offline room — file, photo, message সরাসরি PC থেকে PC-তে। Online room-ও আছে code, QR বা link দিয়ে।">
<meta property="og:type" content="website">
<meta property="og:site_name" content="P2Jora">
<meta property="og:title" content="P2Jora — internet ছাড়াই lab-এর সব PC এক room-এ">
<meta property="og:description" content="Account নেই, cloud-এ upload নেই। Windows software install করলেই একই LAN-এ offline room — file, photo, message সরাসরি PC থেকে PC-তে। Online room-ও আছে code, QR বা link দিয়ে।">
<meta property="og:url" content="https://p2jora.netlify.app/">
<meta property="og:locale" content="bn_BD">
<meta property="og:image" content="https://p2jora.netlify.app/og-image.png?v=12">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="P2Jora">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="P2Jora — internet ছাড়াই lab-এর সব PC এক room-এ">
<meta name="twitter:description" content="Account নেই, cloud-এ upload নেই। Windows software install করলেই একই LAN-এ offline room — file, photo, message সরাসরি PC থেকে PC-তে। Online room-ও আছে code, QR বা link দিয়ে।">
<meta name="twitter:image" content="https://p2jora.netlify.app/og-image.png?v=12">
<meta name="twitter:image:alt" content="P2Jora">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
{"@type":"WebSite","@id":"https://p2jora.netlify.app/#website","url":"https://p2jora.netlify.app/","name":"P2Jora","inLanguage":"bn"},
{"@type":["SoftwareApplication","WebApplication"],"@id":"https://p2jora.netlify.app/#app","name":"P2Jora","url":"https://p2jora.netlify.app/","image":"https://p2jora.netlify.app/og-image.png?v=12","description":"Account নেই, cloud-এ upload নেই। Windows software install করলেই একই LAN-এ offline room — file, photo, message সরাসরি PC থেকে PC-তে। Online room-ও আছে code, QR বা link দিয়ে।","applicationCategory":"UtilitiesApplication","operatingSystem":"Windows, Android, Web browser","inLanguage":"bn","isAccessibleForFree":true,"offers":{"@type":"Offer","price":"0","priceCurrency":"BDT"},"downloadUrl":"https://p2jora.netlify.app/downloads/P2Jora.exe","featureList":["Offline LAN room for computer labs without internet","30-50 PCs in one room on the same LAN or Wi-Fi","Host approval with matching code","File, photo and message directly device to device","No account, no cloud upload","Online room with code, QR or link"]}
]}
</script>`, 'favicon/OG head');
// Share preview (Pranto, 18 Dec 2026): Home-এর মতো preview-তেও offline
// lab room-টাই main — online secondary। Image একই (icon + P2Jora নাম),
// শুধু ?v= বাড়ানো cache ভাঙতে।
// Page <title>-ও web form-এ একই lab title (app/exe-তে আগেরটাই থাকে)।
must('<title>P2Jora — সরাসরি file পাঠান</title>',
  '<title>P2Jora — internet ছাড়াই lab-এর সব PC এক room-এ</title>',
  'page title');

fs.writeFileSync(out, html);
console.log(`web/index.html তৈরি (${html.length} bytes), signaling: ${signalUrl || '(placeholder — এখনো বসেনি)'}`);
