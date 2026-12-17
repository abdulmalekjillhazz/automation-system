# Complete Code & Website Flow Guide (A-to-Z with Parameters & Arguments)

এই গাইডটা বানানো হয়েছে প্রজেক্টের **সম্পূর্ণ কোড ফ্লো, ওয়েবসাইট ইন্টিগ্রেশন, প্রতিটি ফাংশনের প্যারামিটার-আর্গুমেন্ট, কোথায় কল হয় (`Called by`), এবং ভেতরে লাইন-বাই-লাইন কী কাজ করে (`Inside`)**—সব এক জায়গায় পরিষ্কারভাবে বোঝার জন্য (৮০% English + ২০% বাংলা)।

---

## ১. End-to-End System Flow (শুরু থেকে শেষ পর্যন্ত পুরো ছবি)

1. **Launch:** ইউজার `Start-BookingAssistant.bat` (অথবা `npm start` / `BookingAssistant.exe`) চালায় → `bot-client/src/index.js`-এর `main()` চালু হয়।
2. **Config & Proxy Loading:** `main()` কল করে `loadConfig()` (`src/config.js`) → `config.json` ও `ip.json` পড়ে ভ্যালিডেট করে একটি `config` অবজেক্ট তৈরি করে।
3. **Managers Setup:** `main()` দুটো শেয়ার্ড ম্যানেজার বানায়:
   - `coordinator = createReservationCoordinator(config.maxStandbyReserve)` — একাধিক চ্যানেল যেন একসাথে ডাবল বুকিং না করে।
   - `proxyPool = createProxyPool(...)` — প্রতি চ্যানেলে প্রক্সি বণ্টন ও ব্লক/পিরিয়ডিক রোটেশন সামলানোর জন্য।
4. **Spawn Workers:** `main()` `1..config.workers` পর্যন্ত লুপ চালিয়ে সমান্তরালভাবে `runWorker({...})` (`src/worker.js`) চালু করে।
5. **Browser Monitoring Loop:** প্রতিটি ওয়ার্কার আসল **Google Chrome** খোলে (`openWorkerBrowser`), নির্দিষ্ট বিরতিতে `targetUrl` লোড করে, `inspectPageState()` দিয়ে ব্লক/লগইন চেক করে, এবং `findClickableTarget()` দিয়ে ওপেন স্লট খোঁজে।
6. **Website Handover:** ওপেন স্লট (`Select modules` / `Module wählen`) পেলে লক নিয়ে বাটনে ক্লিক করে, `/coe/options` (`READING / LISTENING / WRITING / SPEAKING`) পেজ পর্যন্ত পৌঁছেই **অটোমেশন থামিয়ে Chrome উইন্ডো ইউজারের হাতে ছেড়ে দেয়**।

---

## ২. ফাইল-বাই-ফাইল ফাংশন, প্যারামিটার ও আর্গুমেন্ট রেফারেন্স

---

### File A: [bot-client/src/logger.js](bot-client/src/logger.js)

টার্মিনালে সময়সহ সুন্দর ফরম্যাটে লগ দেখানোর জন্য এই ফাইল।

- **`getTimestamp()`** *(no parameters)*
  - **Called by:** `logger.info`, `logger.success`, `logger.warn`, `logger.error`, `logger.channel`.
  - **Inside:** `new Date().toLocaleTimeString("en-US", { hour12: true, hour: "2-digit", minute: "2-digit", second: "2-digit" })` দিয়ে `"08:48:30 PM"` ফরম্যাটের সময় রিটার্ন করে।
- **`logger.info(message)` / `logger.success(message)` / `logger.warn(message)` / `logger.error(message)`**
  - **Parameter:** `message` (string) — লগ টেক্সট।
  - **Output:** `[TIME] [INFO] ...`, `[TIME] [READY] ...`, `[TIME] [WARN] ...`, `[TIME] [ERROR] ...`.
- **`logger.channel(workerId, message)`**
  - **Parameters:** `workerId` (number, e.g. `1`, `2`), `message` (string).
  - **Output:** `[TIME] [Channel 1] ...` — কোন চ্যানেল কী করছে তা আলাদা করে দেখায়।

---

### File B: [bot-client/src/config.js](bot-client/src/config.js)

এই ফাইল `config.json` (অথবা `--config` দিয়ে দেওয়া ফাইল) ও `ip.json` খুঁজে পড়ে এবং নিরাপদ বাউন্ডের মধ্যে সেট করে।

#### Constants ([L6-L13](bot-client/src/config.js#L6-L13))
- `CURRENT_DIR`: CommonJS বান্ডেলে (`bot.cjs`) `__dirname` নেয়, আর ESM (`node src/index.js`)-এ `path.dirname(fileURLToPath(import.meta.url))` নেয়।
- `MODULE_ROOT`: `@yao-pkg/pkg` `.exe`-এর ভেতরে `process.pkg` সত্য হলে `path.dirname(process.execPath)` নেয় (যাতে `.exe`-এর পাশের আসল ফোল্ডারে `config.json` খোঁজে), নাহলে `CURRENT_DIR` থেকে এক ধাপ উপরে (`..`) যায়।

#### ১. `parseProxyEntry(raw)` ([L15-L61](bot-client/src/config.js#L15-L61))
- **Parameter:** `raw` (string) — `ip.json`-এর একটি আইটেম (যেমন `"103.1.2.3:8000:user:pass"` বা `"http://user:pass@103.1.2.3:8000"` বা `"socks5://..."`)।
- **Called by:** `loadConfig()` (`parsedList.map(parseProxyEntry).filter(Boolean)`) এবং `scripts/check-proxies.mjs`.
- **Inside:**
  1. `http://`, `https://`, বা `socks5://` দিয়ে শুরু হলে `new URL(trimmed)` দিয়ে `server` (`protocol//host`), `username`, এবং `password` আলাদা করে।
  2. স্কিম ছাড়া `@` থাকলে (`user:pass@host:port`) সামনে `http://` লাগিয়ে `URL` দিয়ে ভাঙে।
  3. কোলন (`:`) দিয়ে ভাগ করে: ২ অংশ হলে `{ server: "http://host:port" }`; ৪+ অংশ হলে প্রথম দুইটা `host:port`, তৃতীয়টা `username`, আর বাকিগুলো `passwordParts.join(":")` (যাতে পাসওয়ার্ডে `:` থাকলেও না ভাঙে)।
- **Returns:** `{ server, username?, password? }` অথবা ভুল ফরম্যাট হলে `null`।

#### ২. `getCliConfigArg(argv = process.argv.slice(2))` ([L63-L69](bot-client/src/config.js#L63-L69))
- **Parameter:** `argv` (string array, default CLI arguments after `node script.js`).
- **Called by:** `resolveConfigPath()`.
- **Inside:** `argv.indexOf("--config")` খোঁজে; পেলে তার পরের আর্গুমেন্ট (`argv[idx + 1]`, যেমন `"config.mock.json"`) রিটার্ন করে, নাহলে `null`।

#### ৩. `resolveConfigPath(preferredPathOrDir)` ([L71-L105](bot-client/src/config.js#L71-L105))
- **Parameter:** `preferredPathOrDir` (optional string — ডিরেক্টরি বা ফাইলের পাথ; `main()` থেকে `undefined` আসে তাই `getCliConfigArg()` দেখে)।
- **Called by:** `loadConfig()`.
- **Inside:** `--config` পাওয়া গেলে সেই ফাইল/ফোল্ডার চেক করে; নাহলে `[process.cwd(), path.dirname(process.execPath), CURRENT_DIR, MODULE_ROOT]`-এ পরপর `config.json` খোঁজে।
- **Returns:** `{ baseDir, configPath }` (`baseDir`-এর ভেতরেই `ip.json` ও `user_data_multi/` রাখা হয়)।

#### ৪. `loadConfig(preferredPathOrDir)` ([L107-L190](bot-client/src/config.js#L107-L190))
- **Parameter:** `preferredPathOrDir` (optional string).
- **Called by:** `main()` in `src/index.js` এবং `scripts/check-proxies.mjs`.
- **Inside:**
  - `fs.readFile` + `JSON.parse` দিয়ে কনফিগ পড়ে।
  - ভ্যালিডেশন: `targetUrl` (অথবা `url`) না থাকলে এরর থ্রো করে; `clickKeywords` বা `customSelector` অন্তত একটি থাকতে হবে।
  - রেঞ্জ লকিং: `workers` (1–10), `maxStandbyReserve` (`1..workers`), `pollIntervalMs` (min `3000ms`), `highDemandRetryMs` (min `5000ms`), `pageTimeoutMs` (min `10000ms`), `rotateProxyEveryPolls` (`>= 0`).
  - `useCustomProxies` সত্য হলে `ip.json` পড়ে `parseProxyEntry` দিয়ে `proxies` অ্যারে তৈরি করে।
- **Returns:** সম্পূর্ণ স্যানিটাইজড `config` অবজেক্ট।

---

### File C: [bot-client/src/index.js](bot-client/src/index.js)

এটা হলো **সিস্টেম ম্যানেজার / অর্কেস্ট্রেটর**।

#### ১. `isShuttingDown()` ([L12-L14](bot-client/src/index.js#L12-L14)) & `shutdown(reason, exitCode = 0)` ([L16-L33](bot-client/src/index.js#L16-L33))
- **Parameters (`shutdown`):** `reason` (string — লগে প্রিন্ট হয় কেন বন্ধ হলো), `exitCode` (number, default `0`).
- **Called by:** `SIGINT` (`Ctrl+C`), `SIGTERM`, `sessionTimer` (polling timeout), `keepAliveTimer`, এবং `onContextClosed`.
- **Inside:** `shuttingDown = true` সেট করে সব টাইমার (`clearTimeout`, `clearInterval`) বন্ধ করে, `activeContexts`-এ থাকা সব Chrome কনটেক্সট `ctx.close()` করে, তারপর `process.exit(exitCode)` করে।

#### ২. `createReservationCoordinator(maxStandbyReserve)` ([L38-L70](bot-client/src/index.js#L38-L70))
- **Parameter:** `maxStandbyReserve` (number — সর্বোচ্চ কয়টা উইন্ডো বুকিং পেজে রাখতে পারবে, যেমন `1`)।
- **Called by:** `main()` ([L186](bot-client/src/index.js#L186))।
- **Inside State:** `pending = new Set()` (যারা এই মুহূর্তে স্লটে ক্লিক করছে) এবং `confirmed = new Set()` (যারা সফলভাবে বুকিং পেজে পৌঁছেছে)।
- **Returned Methods & Arguments:**
  - `tryAcquire(workerId)`: `pending.size + confirmed.size >= maxStandbyReserve` হলে `false` দেয় (অন্য ওয়ার্কারকে আটকায়); জায়গা থাকলে `pending.add(workerId)` করে `true` দেয়।
  - `confirm(workerId)`: `pending` থেকে সরিয়ে `confirmed`-এ নেয় এবং `sessionTimer` ক্যানসেল করে (যাতে ফর্ম পূরণের মাঝখানে টাইমআউট হয়ে Chrome বন্ধ না হয়)।
  - `release(workerId)`: ক্লিক করার পর `403` বা `Wicket` এরর এলে `pending.delete(workerId)` করে লক ছেড়ে দেয়।
  - `hasConfirmed(workerId)`: এই `workerId` কনফার্ম করেছে কিনা (`true`/`false`).
  - `isQuotaFull()`: `confirmed.size >= maxStandbyReserve` কিনা (`true` হলে বাকি ওয়ার্কারদের লুপ থেমে যায়)।
  - `totalConfirmed()`: মোট কতটি স্লট কনফার্ম হয়েছে।

#### ৩. `createProxyPool(proxies = [], cooldownMs = 60000)` ([L72-L142](bot-client/src/index.js#L72-L142))
- **Parameters:** `proxies` (array of parsed proxy objects from `config.proxies`), `cooldownMs` (number, default `60000ms` = ৬০ সেকেন্ড ব্লক কুলডাউন)।
- **Called by:** `main()` ([L187](bot-client/src/index.js#L187))।
- **Inside State:** `inUse = new Map()` (`workerId -> proxyKey`) এবং `blockedUntil = new Map()` (`proxyKey -> timestamp`)।
- **Returned Methods & Arguments:**
  - `hasMultiple()`: `proxies.length > 1` কিনা (`true` হলেই রোটেশন সম্ভব)।
  - `acquireInitial(workerId)`: `proxies[(workerId - 1) % proxies.length]` দিয়ে প্রতিটি ওয়ার্কারকে শুরুতে আলাদা প্রক্সি দেয় এবং `inUse`-এ সেভ করে।
  - `rotate(currentProxy, workerId, { markBlocked = true } = {})`:
    - `markBlocked: true` হলে (যেমন `403`/`429`) বর্তমান প্রক্সিকে `Date.now() + cooldownMs` পর্যন্ত ব্লকড মার্ক করে। `markBlocked: false` হলে (পিরিয়ডিক রোটেশন) কুলডাউনে দেয় না।
    - বর্তমান প্রক্সির ইনডেক্সের পরের ইনডেক্স (`startIndex = curIndex + 1`) থেকে রাউন্ড-রবিন লিস্ট বানায় (`P1 -> P2 -> P3 -> ... -> P1`)।
    - প্রায়োরিটি: (১) অন্য কেউ ব্যবহার করছে না এবং কুলডাউনে নেই → (২) কুলডাউনে নেই → (৩) যার কুলডাউন সবার আগে শেষ হবে। নির্বাচিত প্রক্সি `inUse`-এ আপডেট করে রিটার্ন করে।
  - `release(workerId)`: ওয়ার্কার বন্ধ হলে `inUse.delete(workerId)` করে।

#### ৪. `main()` ([L144-L235](bot-client/src/index.js#L144-L235))
- **Called by:** Bottom entry guard `if (isDirectRun)` ([L237-L248](bot-client/src/index.js#L237-L248)) — যাতে অন্য স্ক্রিপ্ট `createProxyPool` ইমপোর্ট করলে `main()` দুর্ঘটনাবশত না চলে।
- **Inside:** `loadConfig()` ডাকে, কনসোলে স্টার্টআপ সামারি প্রিন্ট করে, `sessionTimer` (শুধু পোলিংয়ের জন্য) ও `keepAliveTimer` সেট করে, `1..workerCount` লুপ চালিয়ে `runWorker({...})` প্যারালালভাবে শুরু করে (`Promise.allSettled(workerPromises)`), এবং শেষে হ্যান্ডওভার মেসেজ দেখায়।

---

### File D: [bot-client/src/worker.js](bot-client/src/worker.js)

সব ব্রাউজার অটোমেশন এই ফাইলেই হয়। নিচে প্রতিটি ফাংশন সিরিয়াল অনুযায়ী ব্যাখ্যা করা হলো:

#### ১. `sleep(ms)` ([L5-L7](bot-client/src/worker.js#L5-L7))
- **Parameter:** `ms` (number, milliseconds).
- **Called by:** `handleModuleSelectionPage()`, `rotateProxyAndBrowser()`, `runWorker()`.
- **Inside:** `new Promise((resolve) => setTimeout(resolve, ms))` — নির্দিষ্ট মিলিসেকেন্ড এই ওয়ার্কারকে পজ রাখে।

#### ২. `addJitter(baseMs)` ([L9-L12](bot-client/src/worker.js#L9-L12))
- **Parameter:** `baseMs` (number — যেমন `pollIntervalMs` বা `highDemandRetryMs`).
- **Called by:** `runWorker()` (স্লিপ ও ব্যাকঅফের আগে)।
- **Inside:** `baseMs + Math.floor(Math.random() * 1200)` — ০ থেকে ১.২ সেকেন্ড র‍্যান্ডম সময় যোগ করে যাতে রিকোয়েস্ট প্যাটার্ন রোবোটিক না হয়।

#### ৩. `isElementClickable(locator)` ([L14-L21](bot-client/src/worker.js#L14-L21))
- **Parameter:** `locator` (Playwright `Locator` object).
- **Called by:** `findClickableTarget()`, `handleModuleSelectionPage()`.
- **Inside:** পরপর তিনটি চেক করে: `locator.isVisible()` (স্ক্রিনে দেখা যাচ্ছে কিনা), `!locator.isDisabled()` (`disabled` অ্যাট্রিবিউট নেই তো), এবং `locator.getAttribute("aria-disabled") !== "true"`। এলিমেন্ট হঠাৎ গায়েব হলে `.catch(() => false)` দিয়ে সেফ ফলব্যাক দেয়।

#### ৪. `getContainerText(locator)` ([L23-L41](bot-client/src/worker.js#L23-L41))
- **Parameter:** `locator` (Playwright `Locator` pointing to a button/link).
- **Called by:** `matchesHints()`.
- **Inside:** `locator.evaluate((node) => ...)` দিয়ে **সরাসরি Chrome পেজের DOM-এর ভেতরে** JavaScript চালায়:
  1. `node.closest('tr, li, article, section, .card, .slot, [class*="exam"], ...')` দিয়ে বাটনের আসল রো/কার্ড খোঁজে (খালি `<div>` র‍্যাপার স্কিপ করে)।
  2. না পেলে `for` লুপে সর্বোচ্চ ৪ ধাপ `parentElement` ওপরে ওঠে যতক্ষণ না বাটনের নিজের টেক্সটের চেয়ে বড় প্যারেন্ট টেক্সট পায়।
  3. শেষ fallback হিসেবে `document.body.innerText` নেয়।

#### ৫. `normalizeDateSeparators(text)` ([L43-L47](bot-client/src/worker.js#L43-L47))
- **Parameter:** `text` (string).
- **Called by:** `matchesDateHint()`.
- **Inside:** Regex `/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/g` দিয়ে `"25/11/2026"` বা `"25-11-2026"`-কে `"25.11.2026"` বানায়।

#### ৬. `matchesDateHint(containerText, dateHint)` ([L49-L65](bot-client/src/worker.js#L49-L65))
- **Parameters:** `containerText` (lowercased row text), `dateHint` (string from `config.dateHint`, e.g. `""` or `"25.11.2026, 07/12/2026"`).
- **Called by:** `matchesHints()`.
- **Inside:** `dateHint` খালি হলে `true` দেয়। নাহলে `,` বা `|` দিয়ে ভাগ করে `.some(...)` দিয়ে চেক করে অন্তত একটি তারিখ রো-এর টেক্সটে (সরাসরি অথবা `.` ফরম্যাটে) মিলছে কিনা।

#### ৭. `matchesHints(locator, config)` ([L67-L76](bot-client/src/worker.js#L67-L76))
- **Parameters:** `locator`, `config`.
- **Called by:** `findClickableTarget()`.
- **Inside:** `[config.matchText, config.formatHint].filter(Boolean)` নিয়ে চেক করে `.every(...)` টেক্সট হিন্ট রো-তে আছে কিনা, তারপর `matchesDateHint()` চেক করে (অর্থাৎ `matchText` AND `formatHint` AND `dateHint` সব মিললে তবেই `true`)।

#### ৮. `findClickableTarget(page, config)` ([L78-L109](bot-client/src/worker.js#L78-L109))
- **Parameters:** `page` (Playwright `Page`), `config`.
- **Called by:** `runWorker()` ([L419](bot-client/src/worker.js#L419))।
- **Inside:**
  - `config.customSelector` থাকলে: `page.locator(config.customSelector)` দিয়ে সব এলিমেন্ট গুনে (`count()`), `nth(i)` লুপ করে প্রথম যেটি `isElementClickable` + `matchesHints` পাশ করে সেটি রিটার্ন করে।
  - নাহলে `config.clickKeywords`-এর প্রতিটি শব্দে (`"Select modules"`, `"Module wählen"`, ইত্যাদি) `button:has-text(...)`, `a:has-text(...)`, `[role="button"]:has-text(...)`, `input[type="submit"]`, `input[type="button"]` খুঁজে প্রথম ম্যাচিং clickable বাটন রিটার্ন করে; না পেলে `null`।

#### ৯. `inspectPageState(page, targetUrl, httpStatus = 200)` ([L111-L161](bot-client/src/worker.js#L111-L161))
- **Parameters:** `page`, `targetUrl` (string), `httpStatus` (number, default `200`).
- **Called by:** `runWorker()` — (১) পেজ লোডের পর ([L388](bot-client/src/worker.js#L388)), এবং (২) বাটন ক্লিকের পর ([L458](bot-client/src/worker.js#L458))।
- **Inside:** `page.url()`, `page.title()`, এবং `body`-এর প্রথম ১৫০০ অক্ষর পড়ে ৫টি অবস্থা চেক করে:
  1. `forbidden` (`403` বা `"your request was forbidden by the server"`)
  2. `rate_limit` (`429` বা `"too many requests"`)
  3. `concurrent_booking` (URL-এ `/coe/wicket` বা `"begonnene buchungen"`)
  4. `challenge` (`"just a moment"`, `"attention required"`, `"access denied"`)
  5. `auth` (`/login`, `/signin`, `auth.`, `sso.`, অথবা ডোমেইন পরিবর্তন)
- **Returns:** `{ type, detail }` অথবা পেজ ঠিক থাকলে `null`।

#### ১০. `matchesRequestedModule(labelText, requestedModules)` ([L170-L177](bot-client/src/worker.js#L170-L177))
- **Parameters:** `labelText` (checkbox row text), `requestedModules` (array like `["LESEN", "HÖREN", ...]`).
- **Called by:** `handleModuleSelectionPage()`.
- **Inside:** `MODULE_ALIASES` ম্যাপ ব্যবহার করে জার্মান (`LESEN`, `HÖREN`, `SCHREIBEN`, `SPRECHEN`) ও ইংরেজি (`reading`, `listening`, `writing`, `speaking`) দুই নামই চিনতে পারে।

#### ১১. `handleModuleSelectionPage(page, config, workerId)` ([L179-L240](bot-client/src/worker.js#L179-L240))
- **Parameters:** `page`, `config`, `workerId`.
- **Called by:** `runWorker()` ([L486](bot-client/src/worker.js#L486))।
- **Inside:**
  - প্রথমে দেখে পেজটা `/coe/options` (বা `VERFÜGBARE MODULE` / `AVAILABLE MODULES`) কিনা।
  - `config.autoSelectModules === false` (বর্তমান ডিফল্ট) হলে সাথে সাথে `{ handled: false, selected: [] }` রিটার্ন করে, যাতে ক্লায়েন্ট নিজে `READING / LISTENING / WRITING / SPEAKING` সিলেক্ট করতে পারে।
  - `true` হলে প্রতিটি clickable checkbox-এর টেক্সট `matchesRequestedModule` দিয়ে মিলিয়ে `box.check()` করে, এবং `config.autoClickProceed` ও `true` হলে `WEITER` / `Continue` / `Next` বাটন ক্লিক করে।

#### ১২. `isProxyFailureMessage(message = "")` ([L242-L252](bot-client/src/worker.js#L242-L252))
- **Parameter:** `message` (error message string).
- **Called by:** `runWorker()`-এর `catch (err)` ব্লকে ([L531](bot-client/src/worker.js#L531))।
- **Inside:** Chromium প্রক্সি/নেটওয়ার্ক এরর (`err_proxy`, `err_tunnel`, `net::err_connection_reset`, ইত্যাদি) ম্যাচ করলে `true` দেয় যাতে বট প্রক্সি বদলে নিতে পারে।

#### ১৩. `openWorkerBrowser({ workerId, config, proxy, activeContexts, onUserClosed })` ([L254-L297](bot-client/src/worker.js#L254-L297))
- **Parameters (destructured object):**
  - `workerId` (number) → `user_data_multi/profile_<workerId>` ফোল্ডার বানায়।
  - `config` → `headless`, `browserChannel`, `targetUrl` নেয়।
  - `proxy` (`{ server, username?, password? } | null`) → `launchOptions.proxy`-তে সেট হয়।
  - `activeContexts` (`Set`) → খোলা সব ব্রাউজার কনটেক্সট ট্র্যাক করে।
  - `onUserClosed` (`onContextClosed` callback) → ইউজার হাত দিয়ে Chrome বন্ধ করলে `index.js`-কে জানায়।
- **Called by:** `runWorker()` শুরুতে ([L313](bot-client/src/worker.js#L313)) এবং `rotateProxyAndBrowser()`-এ ([L357](bot-client/src/worker.js#L357))।
- **Inside:** `chromium.launchPersistentContext(...)` দিয়ে আসল Chrome খোলে (`--disable-blink-features=AutomationControlled`, `ignoreDefaultArgs: ["--enable-automation"]`, এবং লোকাল প্রক্সি টেস্টের জন্য `--proxy-bypass-list=<-loopback>`), `context.on("close")` লিসেনার লাগায় (যেটি `state.rotating === true` হলে ইগনোর করে), প্রথম ট্যাব রেখে বাড়তি ব্ল্যাঙ্ক ট্যাব বন্ধ করে, এবং `{ rotating, closedByUser, context, page }` রিটার্ন করে।

#### ১৪. `rotateProxyAndBrowser(reason, { markBlocked = true } = {})` ([L334-L365](bot-client/src/worker.js#L334-L365))
- **Parameters:** `reason` (string — লগে কারণ দেখানোর জন্য), options `{ markBlocked }` (`true` হলে পুরনো প্রক্সিতে ৬০ সেকেন্ড কুলডাউন বসে)।
- **Called by:** `runWorker()`-এর ভেতর ৩ জায়গায়: `403`/`429` লোডে ([L391](bot-client/src/worker.js#L391)), পোস্ট-ক্লিক `403`/`429` এ ([L470](bot-client/src/worker.js#L470)), পিরিয়ডিক চেক পূর্ণ হলে ([L508](bot-client/src/worker.js#L508)), এবং প্রক্সি নেটওয়ার্ক এররে ([L531](bot-client/src/worker.js#L531))।
- **Inside:** `proxyPool.rotate(...)` থেকে নতুন প্রক্সি নেয়, `browserState.rotating = true` করে পুরনো Chrome বন্ধ করে, `sleep(350)` দেয় (যাতে Windows ফাইল লক ছাড়ে), কাউন্টার রিসেট করে, আর `openWorkerBrowser()` দিয়ে **নতুন প্রক্সিতে নতুন ফুল Chrome উইন্ডো** খোলে।

#### ১৫. `runWorker({ workerId, config, proxy, proxyPool, activeContexts, isShuttingDown, coordinator, onContextClosed })` ([L299-L556](bot-client/src/worker.js#L299-L556))
- **Called by:** `main()` in `src/index.js` ([L206](bot-client/src/index.js#L206))।
- **Inside Loop Lifecycle:**
  1. `page.goto` (বা `page.reload`) করে এবং `inspectPageState()` চেক করে।
  2. `403`/`429` পেলে প্রক্সি রোটেট করে অথবা exponential backoff (`highDemandRetryMs * 2^(step-1)`) দেয়; `auth`/`challenge` পেলে পোলিং পজ করে ইউজারের জন্য অপেক্ষা করে।
  3. `findClickableTarget()` বাটন পেলে `coordinator.tryAcquire(workerId)` লক নেয়।
  4. `Promise.race([popupPromise, navPromise])` দিয়ে পপআপ ট্যাব অথবা সেইম-ট্যাব নেভিগেশন দুটোর যেকোনো একটি দ্রুত ধরে `targetButton.click()` করে।
  5. ক্লিকের পর `inspectPageState()` চেক করে — `403`/`Wicket` এরর হলে `coordinator.release(workerId)` করে লক ছাড়ে; সুস্থ হলে `handleModuleSelectionPage()`, `coordinator.confirm(workerId)`, বীপ সাউন্ড (`\x07`) দিয়ে হ্যান্ডওভার করে `return` করে।
  6. স্লট না পেলে `pollsOnCurrentProxy++` করে; `rotateProxyEveryPolls` পূর্ণ হলে `rotateProxyAndBrowser(..., { markBlocked: false })` চালায়, নাহলে `pollIntervalMs + jitter` ঘুম দিয়ে পরের চেক শুরু করে।
  7. লুপ শেষে `closeOtherBrowsersOnMatch` সত্য হলেই কেবল অন্য স্ট্যান্ডবাই উইন্ডো বন্ধ করে, নাহলে খোলাই রাখে।

---

## ৩. লাইভ Goethe ওয়েবসাইটের সাথে কোডের মিল (Website Flow Mapping)

| ওয়েবসাইটের ধাপ | ব্রাউজার / URL-এ যা ঘটে | কোডের যে অংশ কাজ করে |
| :--- | :--- | :--- |
| **১. Exam List Page** | `https://www.goethe.de/ins/th/en/spr/prf/gzb2.cfm` লোড হয়; পরীক্ষার তারিখ, শহর (`Bangkok`), ধরন (`Computer-based`/`Paper-based`) ও `Select modules` বাটন থাকে। | `runWorker()`-এ `page.goto()` → `inspectPageState()` → `findClickableTarget()` → `matchesHints()` |
| **২. WAF / Rate Limit** | কোনো IP বেশি হিট করলে `403 Forbidden` বা `429` আসে। | `inspectPageState()` → `rotateProxyAndBrowser()` (নতুন প্রক্সিতে নতুন Chrome) অথবা exponential backoff |
| **৩. Slot Entry** | `Select modules` ক্লিক করলে `/coe/entry?...` হয়ে নতুন সেশন শুরু হয়। | `coordinator.tryAcquire()` → `Promise.race([popupPromise, navPromise])` |
| **৪. Double Booking Guard** | একই সাথে ২টা বুকিং চালু হলে `/coe/wicket/page` এরর দেয় (*"begonnene Buchungen"*). | `coordinator` (`maxStandbyReserve: 1`) + পোস্ট-ক্লিক `inspectPageState()` → `coordinator.release()` |
| **৫. Selection Page** | `/coe/options?coessionid=...` পেজে `READING`, `LISTENING`, `WRITING`, `SPEAKING` চেকবক্স আসে। | `handleModuleSelectionPage()` (`autoSelectModules: false` থাকায় থেমে যায়) → `coordinator.confirm()` → Handover to User |
| **৬. Checkout (Manual)** | ইউজার মডিউল বেছে `CONTINUE >>` ক্লিক করে `PERSONAL DATA` ও `PAYMENT` নিজে সম্পন্ন করে। | বট তখন চুপচাপ Chrome উইন্ডো খোলা রাখে যতক্ষণ না ইউজার ব্রাউজার বন্ধ করে (`onContextClosed`)। |

---

## ৪. টেস্টিং ও ডিস্ট্রিবিউশন স্ক্রিপ্টস

- **[bot-client/mock-server.js](bot-client/mock-server.js):** Node `http` সার্ভার (পোর্ট `3000`) — `/admin/open`, `/admin/close`, `/admin/429`, `/admin/forbidden`, `/admin/wicket`, `/coe/entry`, `/coe/options`, `/coe/personal-details` রুট দিয়ে অফলাইনে পুরো Goethe ফ্লো নকল করে।
- **[bot-client/mock-proxy.js](bot-client/mock-proxy.js):** Node `http` + `net` সার্ভার (পোর্ট `8888`, `8889`) — `Proxy-Authorization: Basic` (`demo:demo123`) চেক করে HTTP ও HTTPS (`CONNECT`) প্রক্সি টানেল চালায়।
- **[bot-client/scripts/check-proxies.mjs](bot-client/scripts/check-proxies.mjs):** `ip.json`-এর প্রতিটি প্রক্সি দিয়ে `chromium.launch` করে `api.ipify.org` থেকে Exit IP এবং `targetUrl` থেকে HTTP স্ট্যাটাস চেক করে।
- **[bot-client/scripts/build-portable.mjs](bot-client/scripts/build-portable.mjs):** `esbuild` দিয়ে `src/index.js` বান্ডিল করে `dist-portable/app/bot.cjs` বানায় + সাইনড `node.exe` + `playwright-core` + `Start-BookingAssistant.bat` কপি করে।
- **[bot-client/scripts/build-exe.mjs](bot-client/scripts/build-exe.mjs):** `esbuild` + `@yao-pkg/pkg` (`bot-client/pkg.json` অ্যাসেটস সহ) দিয়ে সিঙ্গেল `dist/BookingAssistant.exe` তৈরি করে।
