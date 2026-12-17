# BD Automated Booking Assistant + MongoDB Kill-Switch

এই প্রজেক্টে দুটি অংশ রয়েছে:
1. **`access-server/`** — Express.js + MongoDB রিমোট অ্যাক্সেস কন্ট্রোল ও Kill-Switch API (ক্লায়েন্ট পেমেন্ট না করলে তাৎক্ষণিক অ্যাক্সেস বন্ধ করার জন্য)।
2. **`bot-client/`** — জেনেরিক Node.js + Playwright ব্রাউজার মনিটরিং ও সেমি-অটোমেটেড বুকিং অ্যাসিস্ট্যান্ট (ফাঁকা `ip.json` এবং লোকাল `mock-server.js` সহ)।

---

## ১. Access Server সেটআপ (`access-server/`)

```bash
cd access-server
npm install
cp .env.example .env
```

`.env` ফাইলে তোমার MongoDB Atlas `MONGODB_URI` এবং একটি শক্তিশালী `ADMIN_SECRET` বসাও, তারপর সার্ভার রান করো:

```bash
npm start
```

### ক্লায়েন্টের জন্য Access Key তৈরি করা
```bash
curl -X POST http://localhost:4000/api/admin/keys \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: YOUR_ADMIN_SECRET" \
  -d '{"accessKey":"BD-CLIENT-001","clientName":"Client 1","maxWorkers":2,"sessionLimitHours":2}'
```

### তাৎক্ষণিক অ্যাক্সেস ব্লক / আনব্লক করা (Kill-Switch)
- **ব্লক করতে (`isActive: false`):**
```bash
curl -X PATCH http://localhost:4000/api/admin/keys/BD-CLIENT-001/toggle \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: YOUR_ADMIN_SECRET" \
  -d '{"isActive":false,"blockMessage":"Payment pending. Access paused."}'
```
- **পেমেন্ট পেলে আনব্লক করতে (`isActive: true`):**
```bash
curl -X PATCH http://localhost:4000/api/admin/keys/BD-CLIENT-001/toggle \
  -H "Content-Type: application/json" \
  -H "x-admin-secret: YOUR_ADMIN_SECRET" \
  -d '{"isActive":true}'
```

---

## ২. Bot Client সেটআপ ও লোকাল টেস্টিং (`bot-client/`)

```bash
cd bot-client
npm install
```

### ধাপ ১: লোকাল Mock Server চালু করো (টার্মিনাল ১)
```bash
npm run mock
```

### ধাপ ২: বট চালু করো (টার্মিনাল ২)
```bash
npm start
```

### ধাপ ৩: লাইভ টেস্ট করো
- ব্রাউজারে `http://localhost:3000/admin/open` ওপেন করো — বট সাথে সাথে `Book Now` বাটন ডিটেক্ট করে ক্লিক করবে এবং বুকিং পেজে নিয়ে গিয়ে থেমে যাবে।
- `http://localhost:3000/admin/429` ওপেন করলে বটের exponential backoff লগ দেখতে পাবে।
- Kill-Switch টেস্ট করতে `toggle` API দিয়ে `isActive: false` করো — পরের হার্টবিটেই বটের সব ব্রাউজার অটোমেটিক বন্ধ হয়ে যাবে।

---

## ৩. যেকোনো টার্গেট ওয়েবসাইটে ব্যবহারের নিয়ম (`bot-client/config.json`)

| ফিল্ড | কাজ |
| :--- | :--- |
| `targetUrl` | যে ওয়েবসাইটের পেজ মনিটর করতে হবে |
| `clickKeywords` | বাটন বা লিংকের টেক্সট লিস্ট (যেমন `["Book Now", "Select Slot"]`) |
| `customSelector` | নির্দিষ্ট কোনো CSS selector (যেমন `"button.book-slot"`) |
| `matchText` | নির্দিষ্ট তারিখ বা শহর ফিল্টার (যেমন `"Dhaka"` বা `"25 Dec 2026"`) |
| `useCustomProxies` | `false` (ফাঁকা `ip.json` — চাইলে পরে `host:port:user:pass` বসিয়ে `true` করা যাবে) |
| `accessServerUrl` | তোমার হোস্ট করা `access-server`-এর লাইভ URL (যেমন Render/Railway) |
