# Automated Booking Assistant

এই প্রজেক্টে রয়েছে **`bot-client/`** — Node.js + Playwright ব্রাউজার মনিটরিং ও সেমি-অটোমেটেড বুকিং অ্যাসিস্ট্যান্ট (Goethe-Institut ও জেনেরিক বুকিং পোর্টাল, প্রক্সি লিস্ট `ip.json`, এবং লোকাল `mock-server.js` সহ)।

---

## ১. Bot Client সেটআপ (`bot-client/`)

```bash
cd bot-client
npm install
```

### লাইভ/টার্গেট সাইটে চালানো (`config.json`)
ডিফল্টভাবে `bot-client/config.json` Goethe-Institut Thailand B2 ইংরেজি ভার্সনের (`https://www.goethe.de/ins/th/en/spr/prf/gzb2.cfm`) জন্য কনফিগার করা আছে:
```bash
npm start
```

### লোকাল Mock Server দিয়ে টেস্ট করা
**টার্মিনাল ১:**
```bash
npm run mock
```
**টার্মিনাল ২:**
```bash
npm run start:mock
```
- ব্রাউজারে `http://localhost:3000/admin/open` ওপেন করলে বট `> MODULE WÄHLEN` ডিটেক্ট করে ক্লিক করবে, `/coe/options` পেজে মডিউল (`LESEN`, `HÖREN`, `SCHREIBEN`, `SPRECHEN`) সিলেক্ট করে `WEITER >>` চাপবে এবং ফর্ম পেজে এনে থেমে যাবে।
- `http://localhost:3000/admin/429`, `/admin/forbidden`, অথবা `/admin/wicket` দিয়ে যথাক্রমে 429, 403 Forbidden এবং Wicket concurrent booking conflict এরর হ্যান্ডলিং টেস্ট করা যাবে।

### লোকাল ডেমো প্রক্সি দিয়ে টেস্ট করা (`mock-proxy.js`)
পেইড প্রক্সি ছাড়াই লোকালহোস্টে প্রক্সি ও `username:password` অথেনটিকেশন টেস্ট করতে চাইলে:
1. **টার্মিনাল ১ (Mock Portal):** `npm run mock`
2. **টার্মিনাল ২ (Demo Proxy):** `npm run mock:proxy` *(পোর্ট `8888` ও `8889` চালু হবে)*
3. `ip.json`-এ নিচের এন্ট্রি দুটো বসাও:
   ```json
   [
     "127.0.0.1:8888:demo:demo123",
     "127.0.0.1:8889:demo:demo123"
   ]
   ```
   তারপর `npm run check:proxies` চালালে প্রতিটি প্রক্সির Exit IP ও `goethe.de` স্ট্যাটাস (`200 OK` / `403` / `FAIL`) আগে থেকেই যাচাই করা যাবে।
4. `config.mock.json`-এ `"useCustomProxies": true` করো, তারপর **টার্মিনাল ৩**-এ `npm run start:mock` চালাও — টার্মিনাল ২-এ প্রতি চ্যানেলের রিকোয়েস্ট প্রক্সি দিয়ে যেতে দেখবে।

---

## ২. কনফিগারেশন গাইড (`bot-client/config.json`)

| ফিল্ড | কাজ |
| :--- | :--- |
| `targetUrl` | যে ওয়েবসাইটের পেজ মনিটর করতে হবে |
| `clickKeywords` | বাটন বা লিংকের টেক্সট লিস্ট (যেমন `["Module wählen", "Zur Buchung", "Book Now"]`) |
| `customSelector` | নির্দিষ্ট কোনো CSS selector (যেমন `"button.book-slot"`) |
| `matchText` | শহর বা সাধারণ টেক্সট ফিল্টার (যেমন `"Bangkok"`) |
| `dateHint` | নির্দিষ্ট পরীক্ষার তারিখ ফিল্টার (ফাঁকা রাখলে যেকোনো তারিখ; চাইলে `"25.11.2026"`, `"25/11/2026"` বা কমা দিয়ে একাধিক তারিখ দেওয়া যাবে) |
| `formatHint` | পরীক্ষার ধরন ফিল্টার (যেমন `"Papier"` বা `"Laptop"`) |
| `workers` | সমান্তরাল ব্রাউজার চ্যানেল সংখ্যা |
| `maxStandbyReserve` | সর্বোচ্চ কয়টি রিজার্ভ উইন্ডো খোলা রাখবে (ডিফল্ট `1` — একাধিক বুকিং ব্লক এড়াতে) |
| `rotateProxyEveryPolls` | কয়টি চেক পরপর নতুন প্রক্সি দিয়ে নতুন ফুল ব্রাউজার খুলবে (ডিফল্ট `5`; `0` দিলে শুধু ব্লক হলেই রোটেশন হবে) |
| `closeOtherBrowsersOnMatch` | `false` হলে স্লট পাওয়ার পর অন্য চ্যানেলের উইন্ডো খোলাই থাকবে (শুধু পোলিং থামবে); `true` হলে বন্ধ হবে |
| `autoSelectModules` | `false` হলে `READING / LISTENING / WRITING / SPEAKING` পেজে গিয়ে অটোমেশন থেমে যাবে |
| `modulesToSelect` | `autoSelectModules: true` হলে যেসব মডিউল সিলেক্ট করবে (`["LESEN", "HÖREN", "SCHREIBEN", "SPRECHEN"]`) |
| `autoClickProceed` | `false` হলে মডিউল সিলেকশন পেজে থামবে; `true` হলে `WEITER >>` / `CONTINUE >>` ক্লিক করে পরের ধাপে যাবে |
| `reloadMode` | `"goto"` (পূর্ণ পেজ লোড) অথবা `"reload"` (লগইন/ফিল্টার স্টেট ধরে রিলোড) |
| `useCustomProxies` | `false` (`ip.json`-এ `host:port:user:pass` বসিয়ে `true` করা যাবে) |

---

## ৩. Node.js ছাড়া চালানোর জন্য ডিস্ট্রিবিউশন বিল্ড (`bot-client/`)

### অপশন ১: Portable Bundle (সবচেয়ে রিলায়েবল — সাইনড `node.exe` সহ)
Windows Smart App Control / Application Control অন থাকলেও এটা চলে:
```bash
npm run build:portable
```
এতে `dist-portable/` ফোল্ডার তৈরি হবে (`node.exe`, `app/bot.cjs`, `node_modules/playwright-core`, `config.json`, `ip.json`, `Start-BookingAssistant.bat`)—ক্লায়েন্টকে এই ফোল্ডার দিলেই `Start-BookingAssistant.bat` ডাবল-ক্লিক করে চালাতে পারবে।

### অপশন ২: Standalone `.exe`
```bash
npm run build:exe
```
এতে `dist/BookingAssistant.exe` (সাথে `config.json`, `ip.json`) তৈরি হবে। *(নোট: আনসাইনড `.exe` হওয়ায় যেসব Windows 11 পিসিতে Application Control / Smart App Control অন থাকে, সেখানে কোড-সাইনিং ছাড়া `.exe` ব্লক হতে পারে—সেসব ক্ষেত্রে `dist-portable/` ব্যবহার করবে।)*

