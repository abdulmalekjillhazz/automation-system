# গল্পের মতো করে পুরো প্রজেক্টের কোড ও ওয়েবসাইট ফ্লো (A-to-Z)

ধরো তুমি একজন স্টুডেন্ট, শুধু বেসিক JavaScript আর CRUD জানো। এই গাইডটা পড়ার সময় ভাববে তোমার সামনে **দুটি জিনিস** আছে:
1. **তোমার পিসির প্রজেক্ট (`bot-client/`)**, আর
2. **দূরের Goethe-Institut Thailand ওয়েবসাইট (`https://www.goethe.de/ins/th/en/spr/prf/gzb2.cfm`)**।

আমরা এখন একটা **বাস্তব গল্প** ধরে শুরু থেকে শেষ পর্যন্ত দেখবো—ক্লায়েন্ট যখন `Start-BookingAssistant.bat` (বা `npm start`) এ ক্লিক করে, তখন ভেতরের প্রতিটা ফাইল, ফাংশন, প্যারামিটার, আর্গুমেন্ট, আর ওয়েবসাইটের স্ক্রিন কীভাবে একটার পর একটা কাজ করে।

---

## গল্পের পটভূমি (আমাদের উদাহরণ সেটআপ)

ধরো ক্লায়েন্ট তার [config.json](bot-client/config.json) আর [ip.json](bot-client/ip.json)-এ নিচের সেটিংস দিয়েছে:

- `targetUrl`: `"https://www.goethe.de/ins/th/en/spr/prf/gzb2.cfm"`
- `clickKeywords`: `["Select modules", "Module wählen"]`
- `dateHint`: `"22/01/2027"` (ধরো ক্লায়েন্ট `/` দিয়ে লিখেছে)
- `formatHint`: `"Computer-based"`
- `workers`: `2` (২টা সমান্তরাল Chrome ব্রাউজার চলবে)
- `maxStandbyReserve`: `1` (যেকোনো ১টা উইন্ডো বুকিং পেজে গেলেই যথেষ্ট)
- `rotateProxyEveryPolls`: `5` (প্রতি ৫ বার চেক পরপর নতুন প্রক্সি দিয়ে নতুন ব্রাউজার খুলবে)
- `autoSelectModules`: `false` (মডিউল সিলেকশন পেজে গিয়ে থামবে)
- `ip.json`: `["103.10.20.1:8000:user1:pass1", "103.10.20.2:8000:user2:pass2", "103.10.20.3:8000:user3:pass3"]`

এখন ক্লায়েন্ট বট চালু করলো। গল্প শুরু!

---

## অধ্যায় ১: ঘুম ভাঙা — `src/index.js` থেকে শুরু

যখনই তুমি `node src/index.js` অথবা `Start-BookingAssistant.bat` (`node.exe app/bot.cjs`) চালাও, কম্পিউটার সবার আগে [bot-client/src/index.js](bot-client/src/index.js)-এর একদম নিচের এই অংশে আসে:

```js
const isDirectRun =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("index.js") || process.argv[1].endsWith("bot.cjs") || Boolean(process.pkg));

if (isDirectRun) {
  main().catch((err) => {
    logger.error(err.message);
    process.exit(1);
  });
}
```

**এখানে কী হচ্ছে?**
- `process.argv[1]` মানে হলো যে ফাইলটা তুমি Node দিয়ে চালিয়েছো তার পাথ (যেমন `.../src/index.js` বা `.../app/bot.cjs`)।
- যদি অন্য কোনো ফাইল এই ফাইলকে শুধু ইমপোর্ট করে (যেমন টেস্ট স্ক্রিপ্ট), তখন `isDirectRun` মিথ্যা হবে আর `main()` চলবে না।
- যেহেতু তুমি সরাসরি বট চালিয়েছো, `isDirectRun` সত্য হলো এবং **`main()`** ফাংশন কল হলো!
- `.catch((err) => ...)` রাখা হয়েছে যাতে কোনো বড় ভুল হলে টার্মিনালে লাল `[ERROR]` দেখিয়ে প্রোগ্রামটা পরিষ্কারভাবে (`process.exit(1)`) বন্ধ হয়।

`main()` ঢুকেই সবার প্রথম লাইন চালায়:
```js
const config = await loadConfig();
```
চলো দেখি `loadConfig()` ভেতরে গিয়ে কী করে!

---

## অধ্যায় ২: ব্যাগ গোছানো — `src/config.js` কীভাবে সেটিংস আর প্রক্সি সাজায়

[bot-client/src/config.js](bot-client/src/config.js)-এর কাজ হলো হার্ডডিস্ক থেকে `config.json` ও `ip.json` খুঁজে পড়ে সেগুলোকে পরিষ্কার JavaScript অবজেক্ট বানিয়ে `main()`-কে ফেরত দেওয়া।

### ১. ফাইলটা কোথায় আছে খুঁজে বের করা: `resolveConfigPath(preferredPathOrDir)`

এই ফাংশন প্রথমে দেখে তুমি কমান্ডে `--config config.mock.json` টাইপের কোনো আলাদা ফাইল দিয়েছো কিনা:

```js
export function getCliConfigArg(argv = process.argv.slice(2)) {
  const idx = argv.indexOf("--config");
  if (idx !== -1 && argv[idx + 1]) {
    return argv[idx + 1];
  }
  return null;
}
```
- `process.argv` হলো তোমার কমান্ডের শব্দগুলোর লিস্ট: `["node.exe", "src/index.js", "--config", "config.mock.json"]`।
- `.slice(2)` প্রথম ২টা বাদ দিয়ে শুধু `["--config", "config.mock.json"]` নেয়।
- `--config` পেলে তার পরের শব্দ `"config.mock.json"` রিটার্ন করে।
- আর `--config` না দিলে (আমাদের গল্পে দেয়নি, তাই `null` আসবে), `resolveConfigPath()` পরপর এই ৪টা জায়গায় `config.json` খোঁজে:

```js
const candidates = Array.from(
  new Set([process.cwd(), path.dirname(process.execPath), CURRENT_DIR, MODULE_ROOT])
);
```
**কেন ৪ জায়গায় খোঁজে?**
কারণ বট কখনো `npm start` দিয়ে চলে, কখনো `dist-portable/app/bot.cjs` থেকে চলে, আবার কখনো `BookingAssistant.exe` (`process.pkg === true`) হিসেবে চলে। `process.pkg` সত্য হলে আসল ফোল্ডার থাকে `path.dirname(process.execPath)`-এ। তাই যে জায়গায়ই থাকুক, `resolveConfigPath()` ঠিকই `{ baseDir, configPath }` খুঁজে বের করে!

### ২. প্রক্সির লাইনগুলোকে Playwright-এর ভাষায় অনুবাদ: `parseProxyEntry(raw)`

`loadConfig()` যখন `ip.json` পড়ে নেয়, তখন সে পায় একটা স্ট্রিং অ্যারে:
`["103.10.20.1:8000:user1:pass1", ...]`।
কিন্তু Chrome/Playwright এই এক লাইনের স্ট্রিং সরাসরি বোঝে না—Playwright চায় `{ server, username, password }` আকারের অবজেক্ট। এই অনুবাদের কাজটাই করে `parseProxyEntry(raw)`:

```js
export function parseProxyEntry(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("socks5://")
  ) {
    try {
      const u = new URL(trimmed);
      const entry = { server: `${u.protocol}//${u.host}` };
      if (u.username) entry.username = decodeURIComponent(u.username);
      if (u.password) entry.password = decodeURIComponent(u.password);
      return entry;
    } catch {
      return { server: trimmed };
    }
  }
  ...
  const parts = trimmed.split(":");
  if (parts.length === 2) {
    return { server: `http://${parts[0]}:${parts[1]}` };
  }
  if (parts.length >= 4) {
    const [host, port, username, ...passwordParts] = parts;
    return {
      server: `http://${host}:${port}`,
      username,
      password: passwordParts.join(":"),
    };
  }
  return null;
}
```

**আমাদের উদাহরণ দিয়ে ট্রেস করো:**
- প্রথম `raw` এলো `"103.10.20.1:8000:user1:pass1"`।
- এটা `http://` দিয়ে শুরু হয়নি, `@`-ও নেই। তাই নিচে এসে `trimmed.split(":")` হয়ে বানালো:
  `["103.10.20.1", "8000", "user1", "pass1"]`।
- অ্যারে ডিস্ট্রাকচারিং হলো: `host = "103.10.20.1"`, `port = "8000"`, `username = "user1"`, `passwordParts = ["pass1"]`।
- ধরো কারো পাসওয়ার্ডের ভেতর নিজেই কোলন আছে (`pass:123`), তখন `...passwordParts` বাকি সবগুলোকে ধরে `passwordParts.join(":")` দিয়ে আবার `"pass:123"` বানিয়ে নেবে!
- রিটার্ন করলো: `{ server: "http://103.10.20.1:8000", username: "user1", password: "pass1" }`।
- আর যদি কেউ `http://user1:pass1@103.10.20.1:8000` ফরম্যাটে দেয়, উপরের `new URL(trimmed)` ঠিক একই `{ server, username, password }` বের করে দেয়।

### ৩. সেফটি চেক ও কনফিগ রিটার্ন: `loadConfig()`

`loadConfig()` শেষে কিছু ভুল ঠেকানোর লিমিট বসায়—যেমন `workers` কখনোই ১০-এর বেশি বা ১-এর কম হতে দেবে না (`Math.max(1, Math.min(..., 10))`), `pollIntervalMs` কমপক্ষে `3000` মিলিসেকেন্ড (৩ সেকেন্ড) রাখবে যাতে ভুল করে `0` দিলে সাইট ক্র্যাশ বা ব্যান না হয়। শেষে পুরো `config` অবজেক্ট `main()`-এর হাতে তুলে দেয়।

---

## অধ্যায় ৩: ম্যানেজারের পরিকল্পনা — `src/index.js`-এ লক ও প্রক্সি পুল তৈরি

এখন `main()`-এর হাতে `config` চলে এসেছে। ২টা Chrome একসাথে চালাতে গেলে ২টা বড় সমস্যা হতে পারে:
- **সমস্যা ১:** ২টা Chrome যদি একই সাথে ওপেন সিট দেখে ক্লিক করে, Goethe সাইট বলবে *"আপনি অলরেডি একটা বুকিং শুরু করেছেন, নতুনটা করা যাবে না!"* (`Bitte beenden Sie andere begonnene Buchungen`)।
- **সমস্যা ২:** কোনো প্রক্সি `403` খেলে বা ৫ বার চেক হয়ে গেলে, পরের চ্যানেল যেন অন্যের ব্যবহৃত বা ব্লকড প্রক্সি না নিয়ে ফ্রেশ প্রক্সি পায়!

এই দুটো সমস্যার জন্য `main()` দুজন **বডিগার্ড (Manager)** বানায়:

### বডিগার্ড ১: `createReservationCoordinator(maxStandbyReserve)`

এখানে `maxStandbyReserve = 1` পাঠানো হলো। ভেতরের কোড দেখো:

```js
function createReservationCoordinator(maxStandbyReserve) {
  const pending = new Set();
  const confirmed = new Set();

  return {
    tryAcquire(workerId) {
      if (pending.has(workerId) || confirmed.has(workerId)) return true;
      if (pending.size + confirmed.size >= maxStandbyReserve) return false;
      pending.add(workerId);
      return true;
    },
    confirm(workerId) {
      pending.delete(workerId);
      confirmed.add(workerId);
      if (sessionTimer) {
        clearTimeout(sessionTimer);
        sessionTimer = null;
      }
    },
    release(workerId) {
      pending.delete(workerId);
    },
    ...
```

**এটা বাস্তবে কীভাবে কাজ করে?**
- `pending` হলো *"চেষ্টা করছি"* তালিকা, আর `confirmed` হলো *"স্লট পেয়ে গেছি"* তালিকা।
- ধরো Channel 2 আগে স্লট দেখলো। সে `tryAcquire(2)` কল করলো। তখন `pending.size + confirmed.size` হলো `0 + 0 = 0`, যা `1`-এর কম। তাই Channel 2 পাস পেলো (`true`), আর `pending`-এ `2` যুক্ত হলো।
- ঠিক ১ সেকেন্ড পর Channel 1-ও বাটন দেখলো। সে `tryAcquire(1)` কল করলো। এবার `pending.size + confirmed.size` হলো `1`, যা `maxStandbyReserve (1)`-এর সমান! তাই Channel 1-কে সে `false` বলে আটকে দিলো।
- এবার ধরো Channel 2 ক্লিক করার পর `/coe/entry` পেজে গিয়ে **`403 Forbidden`** খেলো! তখন Channel 2 সাথে সাথে **`release(2)`** কল করে `pending` খালি করে দেবে—ফলে পরের মুহূর্তে Channel 1 আবার চেষ্টা করার সুযোগ পাবে!
- আর যদি Channel 2 সফলভাবে `/coe/options` পেজে ঢুকে পড়ে, তখন সে **`confirm(2)`** কল করবে। সাথে সাথে `confirmed`-এ `2` ঢুকবে, `isQuotaFull()` সত্য হবে, আর `clearTimeout(sessionTimer)` হয়ে যাবে—যাতে ক্লায়েন্ট ধীরেসুস্থে পেমেন্ট করার সময় ২ ঘণ্টার টাইমার শেষ হয়ে Chrome বন্ধ না হয়ে যায়!

### বডিগার্ড ২: `createProxyPool(proxies, cooldownMs = 60000)`

আমাদের গল্পে `ip.json`-এ ৩টা প্রক্সি আছে (`P1`, `P2`, `P3`), আর `workers` হলো `2`:

```js
    acquireInitial(workerId) {
      if (proxies.length === 0) return null;
      const proxy = proxies[(workerId - 1) % proxies.length];
      inUse.set(workerId, keyOf(proxy));
      return proxy;
    },
```
- Channel `1` (`workerId = 1`): `(1 - 1) % 3 = 0` → পায় **`P1`**।
- Channel `2` (`workerId = 2`): `(2 - 1) % 3 = 1` → পায় **`P2`**।
- আর **`P3`** এখন ফ্রি পড়ে আছে ব্যাকআপে!

এবার দেখো `rotate(currentProxy, workerId, { markBlocked = true } = {})` কীভাবে কাজ করে:
```js
      const curKey = keyOf(currentProxy);
      if (markBlocked && curKey) {
        blockedUntil.set(curKey, Date.now() + cooldownMs);
      }
      ...
      const curIndex = proxies.findIndex((p) => keyOf(p) === curKey);
      const startIndex = curIndex >= 0 ? curIndex + 1 : 0;
      const ordered = [];
      for (let offset = 0; offset < proxies.length; offset++) {
        ordered.push(proxies[(startIndex + offset) % proxies.length]);
      }
```
- ধরো Channel 1-এর `P1` ব্লক (`403`) খেলো। সে `rotate(P1, 1, { markBlocked: true })` কল করলো।
- প্রথমেই `P1`-কে `Date.now() + 60000` (মানে ৬০ সেকেন্ডের জেল/কুলডাউন) দেওয়া হলো।
- তারপর `ordered` লিস্ট বানানো হলো বর্তমানটার ঠিক পরের অবস্থান থেকে: `[P2, P3, P1]`।
- প্রথম চেক: এমন প্রক্সি খোঁজো যেটা অন্য কেউ ব্যবহার করছে না (`!usedByOthers.has(k)`) এবং কুলডাউনে নেই। `P2` তো Channel 2 ব্যবহার করছে, তাই সেটা বাদ! **`P3`** ফ্রি এবং সুস্থ—তাই Channel 1 সাথে সাথে **`P3`** পেয়ে গেলো!
- আর ধরো কেউ ব্লক খায়নি, শুধু `rotateProxyEveryPolls = 5` পূর্ণ হয়েছে (`markBlocked: false`), তখন `P1`-কে জেলে না পাঠিয়েই লিস্ট ঘুরে পরের ফ্রি প্রক্সি `P3` নেবে।

### ওয়ার্কারদের মাঠে নামানো (`main()` লুপ)

```js
  for (let i = 1; i <= workerCount; i++) {
    const initialProxy = proxyPool.acquireInitial(i);

    workerPromises.push(
      runWorker({
        workerId: i,
        config,
        proxy: initialProxy,
        proxyPool,
        activeContexts,
        isShuttingDown,
        coordinator,
        onContextClosed: (id) => {
          logger.channel(id, "Browser window closed.");
          if (allWorkersDone && activeContexts.size === 0 && !shuttingDown) {
            shutdown("All browser windows were closed by the user", 0);
          }
        },
      })
    );
  }
```
লক্ষ্য করো `main()` প্রতিটা ওয়ার্কারের হাতে একই সাথে এই ৮টা জিনিস তুলে দিচ্ছে:
1. `workerId` (`1` অথবা `2`) — আমার পরিচয় কী।
2. `config` — সব সেটিংস।
3. `proxy` — শুরুতে কোন প্রক্সি নিয়ে নামবো (`P1` বা `P2`)।
4. `proxyPool` — প্রক্সি বদলাতে চাইলে কাকে বলবো।
5. `activeContexts` — একটি শেয়ার্ড `Set`, যাতে `Ctrl+C` চাপলে `shutdown()` সব খোলা Chrome একসাথে বন্ধ করতে পারে।
6. `isShuttingDown` — একটা ফাংশন যেটা বলবে অ্যাপ বন্ধ হচ্ছে কিনা।
7. `coordinator` — আমাদের রিজার্ভেশন তালা।
8. `onContextClosed` — ইউজার নিজে Chrome-এর লাল `X` চেপে বন্ধ করলে `index.js`-কে খবর দেওয়ার কলব্যাক।

---

## অধ্যায় ৪: যুদ্ধের মাঠ — `src/worker.js` কীভাবে ব্রাউজার চালায় ও স্লট ধরে

এবার আমরা `runWorker({...})` ফাংশনের ভেতরে ঢুকে গেলাম।

### Act 1: আসল Chrome উইন্ডো খোলা (`openWorkerBrowser`)

```js
async function openWorkerBrowser({ workerId, config, proxy, activeContexts, onUserClosed }) {
  const profileDir = path.join(config.baseDir, "user_data_multi", `profile_${workerId}`);
  const launchArgs = [
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
  ];
  const targetHost = new URL(config.targetUrl).hostname.toLowerCase();
  if (proxy && (targetHost === "localhost" || targetHost === "127.0.0.1")) {
    launchArgs.push("--proxy-bypass-list=<-loopback>");
  }

  const launchOptions = {
    headless: config.headless,
    channel: config.browserChannel,
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation"],
    args: launchArgs,
  };
```

**এখানে প্রতিটা লাইনের আসল রহস্য:**
1. **`profileDir`**: `user_data_multi/profile_1` নামে আলাদা ফোল্ডার। এর ফলে Channel 1 ও Channel 2-এর কুকিজ, লগইন সেশন আলাদা থাকে—একজন `MeinGoethe.de`-তে লগইন থাকলে পরের বার বট চালালেও লগইন সেভ থাকে।
2. **`--disable-blink-features=AutomationControlled` + `ignoreDefaultArgs: ["--enable-automation"]`**: সাধারণত Playwright দিয়ে Chrome খুললে ব্রাউজার ওয়েবসাইটকে বলে দেয় *"আমি একজন রোবট"* (`navigator.webdriver = true`) এবং উপরে *"Chrome is being controlled..."* ব্যানার দেখায়। এই দুটো ফ্ল্যাগ দিয়ে বটকে দেখতে স্বাভাবিক মানুষের Chrome-এর মতো করা হয়।
3. **`--proxy-bypass-list=<-loopback>`**: Chrome-এর স্বভাব হলো `localhost` বা `127.0.0.1` সাইটে সে প্রক্সি ব্যবহার করে না। তাই তুমি যখন `mock-proxy.js` দিয়ে লোকালি টেস্ট করবে, তখনই শুধু এই ফ্ল্যাগ যোগ হয়ে `localhost`-কেও প্রক্সির ভেতর দিয়ে পাঠায়।
4. **`context.on("close", ...)` ও `state.rotating`**:
   ```js
   context.on("close", () => {
     activeContexts.delete(context);
     if (state.rotating) return;
     state.closedByUser = true;
     if (onUserClosed) onUserClosed(workerId);
   });
   ```
   কল্পনা করো বট যখন প্রক্সি বদলানোর জন্য পুরনো Chrome বন্ধ করবে, তখন Chrome বলবে *"আমি বন্ধ হলাম!"*—তখন `index.js` ভাবতে পারতো ইউজার পুরো প্রোগ্রাম বন্ধ করে দিয়েছে! এজন্য প্রক্সি বদলানোর আগে বট `state.rotating = true` করে নেয়, যাতে এই `if (state.rotating) return;` লাইনটা সেই মিথ্যা অ্যালার্ম থামিয়ে দেয়।
5. **বাড়তি `about:blank` ট্যাব ক্লিনআপ:** `existingPages[0]` রেখে বাকি পুরনো/খালি ট্যাব লুপ করে `close()` করে দেয়।

### Act 2: অবিরাম পাহারা লুপ ও পেজ চেক (`while` loop + `inspectPageState`)

এবার শুরু হলো মূল লুপ:
```js
while (!isShuttingDown() && !browserState.closedByUser && !coordinator.isQuotaFull())
```
এই লুপ চলতেই থাকবে যতক্ষণ না: (ক) `Ctrl+C` চাপা হয়, (খ) ইউজার Chrome বন্ধ করে, অথবা (গ) অন্য কেউ স্লট কনফার্ম করে ফেলে (`isQuotaFull()`)।

লুপের ভেতরে প্রথমেই `page.goto(config.targetUrl, ...)` দিয়ে Goethe-র পেজ লোড হয়। এরপর `page.waitForLoadState("networkidle", { timeout: 4000 })` অপেক্ষা করে (যাতে জাভাস্ক্রিপ্ট দিয়ে টেবিলের বাটনগুলো রেন্ডার হয়), এবং `dismissCookieBanner(page)` দিয়ে `#usercentrics-root` কুকি পপআপ থাকলে তা সরিয়ে দেয়। লোড হওয়ার সাথে সাথে **`inspectPageState(page, config.targetUrl, status)`** পেজটাকে এক্স-রে করে দেখে:

```js
  if (httpStatus === 403 || title === "forbidden" || bodySample.includes("your request was forbidden by the server")) {
    return { type: "forbidden", detail: "HTTP 403 / Server Forbidden" };
  }
  if (httpStatus === 429 || bodySample.includes("too many requests")) {
    return { type: "rate_limit", detail: "HTTP 429 / Too Many Requests" };
  }
  if (currentUrl.includes("/coe/wicket") || bodySample.includes("begonnene buchungen") || bodySample.includes("started bookings")) {
    return { type: "concurrent_booking", detail: "..." };
  }
  if (title.includes("just a moment") || title.includes("attention required") || title.includes("access denied")) {
    return { type: "challenge", detail: "bot verification challenge detected" };
  }
  if (currentUrl.includes("/login") || currentUrl.includes("/signin") || currentUrl.includes("auth.") || currentUrl.includes("sso.") || (!currentUrl.includes(targetHost) && !currentUrl.startsWith("about:"))) {
    return { type: "auth", detail: "login/auth redirect detected" };
  }
```
**এখানে ৩ ধরনের প্রতিক্রিয়া হয়:**
1. **যদি `forbidden` (403) বা `rate_limit` (429) আসে:**
   বট সাথে সাথে **`rotateProxyAndBrowser(issue.detail)`** কল করে। Playwright-এ চালু ব্রাউজারের ভেতর প্রক্সি বদলানো যায় না, তাই `rotateProxyAndBrowser` করে:
   - `proxyPool.rotate(...)` থেকে পরের প্রক্সি নেয় (`P1` → `P3`),
   - `browserState.rotating = true` করে পুরনো Chrome বন্ধ করে `350ms` অপেক্ষা করে (যাতে Windows প্রোফাইল ফাইল ছেড়ে দেয়),
   - `openWorkerBrowser()` দিয়ে **নতুন প্রক্সিতে একদম নতুন ফুল Chrome উইন্ডো** খুলে আবার `targetUrl`-এ ঢুকে পড়ে!
   - *(যদি `ip.json`-এ আর কোনো প্রক্সি না থাকে, তখন `backoffStep` বাড়িয়ে `12s -> 24s -> 48s` করে Exponential Backoff দেয়।)*
2. **যদি `auth` (লগইন পেজ) বা `challenge` (Cloudflare ক্যাপচা) আসে:**
   বট পোলিং থামিয়ে প্রতি ৪ সেকেন্ড পরপর চুপচাপ অপেক্ষা করে আর কনসোলে ওয়ার্নিং দেয়—যাতে তুমি Chrome উইন্ডোতে আরামে লগইন বা ক্যাপচা শেষ করতে পারো। লগইন শেষ হয়ে যেইমাত্র মূল পেজে ফিরবে, বট পরের লাইনে চলে যাবে!
3. **যদি পেজ একদম সুস্থ (`issue === null`) হয়:**
   এবার শুরু হয় আসল স্লট খোঁজা!

### Act 3: খোলা সিট, সঠিক ফরম্যাট আর তারিখ খোঁজা (`findClickableTarget` → `getContainerText` → `matchesHints`)

Goethe-র ওয়েবসাইটে টেবিলের ভেতর একাধিক পরীক্ষার তারিখ থাকে, যেমন:
- রো ১: `22.01.2027 | Bangkok | Paper-based | [Select modules]`
- রো ২: `22.01.2027 | Bangkok | Computer-based | [Select modules]`

এখন আমাদের গল্পে `dateHint = "22/01/2027"` আর `formatHint = "Computer-based"`। বট কীভাবে ভুল রো ১-এ ক্লিক না করে ঠিক রো ২-ই ধরে?

১. প্রথমে **`findClickableTarget(page, config)`** পেজের সব `"Select modules"` বাটন/লিংক খুঁজে বের করে:
```js
const candidates = page.locator(
  `button:has-text("${escaped}"), a:has-text("${escaped}"), [role="button"]:has-text("${escaped}"), input[type="submit"][value*="${escaped}" i], input[type="button"][value*="${escaped}" i]`
);
const count = await candidates.count().catch(() => 0);
for (let i = 0; i < count; i++) {
  const candidate = candidates.nth(i);
  if (!(await isElementClickable(candidate))) continue;
  if (await matchesHints(candidate, config)) {
    return candidate;
  }
}
```
- `candidates.count()` বলে দিলো পেজে ২টা `"Select modules"` বাটন আছে।
- `i = 0` (`candidates.nth(0)` = রো ১-এর বাটন): `isElementClickable()` দেখলো এটা visible এবং disabled না (`true`)।
- এবার `matchesHints(candidate, config)` ডাকে **`getContainerText(locator)`**:
  ```js
  return locator.evaluate((node) => {
    const semantic = node.parentElement?.closest(
      'tr, li, article, section, .card, .slot, .row, [class*="exam"], [class*="termin"], [class*="module"], [class*="item"]'
    );
    if (semantic && semantic.innerText) {
      if (semantic.tagName === "TR") {
        // Goethe-তে ১টা পরীক্ষা ৩টি <tr>-এ ভাগ করা থাকে (Date -> Button -> Format)
        ...
      }
      return semantic.innerText;
    }
    ...
  });
  ```
  - `locator.evaluate` এই কোডটুকুকে পাঠিয়ে দেয় **সরাসরি Chrome পেজের ভেতরে (DOM-এ)**! সেখানে `node` হলো ওই আসল `<button>` বা `<a>` ট্যাগ।
  - `node.parentElement?.closest(...)` বাটন থেকে উপরের দিকে উঠে পুরো `<tr>` (টেবিলের সারি) খুঁজে আনে—আর Goethe-তে যেহেতু তারিখ উপরের `<tr>`-এ এবং ধরন (`Computer-based`/`Paper-based`) নিচের `<tr>`-এ থাকে, তাই বাটনহীন আগের ও পরের `<tr>`-কেও একসাথে জোড়া দেয়!
  - রো ১-এর টেক্সট পেলো: `"22.01.2027 bangkok paper-based select modules"`।
  - `matchesHints()` দেখলো `formatHint` হলো `"computer-based"` — যা রো ১-এ **নেই**! তাই `false`, রো ১ বাদ!
- `i = 1` (`candidates.nth(1)` = রো ২-এর বাটন):
  - `getContainerText` পেলো: `"22.01.2027 bangkok computer-based select modules"`।
  - `formatHint` (`"computer-based"`) মিলে গেলো!
  - এবার **`matchesDateHint(containerText, "22/01/2027")`** চললো:
    `normalizeDateSeparators("22/01/2027")` স্ল্যাশটাকে ডট বানিয়ে করলো `"22.01.2027"`। সেটা রো ২-এর টেক্সটে মিলে গেলো → **`true`**!
  - `findClickableTarget()` সাথে সাথে **রো ২-এর বাটনটা** ফেরত দিলো!

### Act 4: লক নেওয়া, ক্লিক রেস, পোস্ট-ক্লিক পরীক্ষা, এবং হ্যান্ডওভার

বাটন পাওয়ার সাথে সাথে যা ঘটে:
1. **লক নেওয়া:** `if (!coordinator.tryAcquire(workerId))` — অনুমতি পেলে এগোয়, নাহলে `1s` অপেক্ষা করে স্ট্যান্ডবাই থাকে।
2. **পপআপ বনাম সেম-ট্যাব রেস:**
   ```js
   const popupPromise = context
     .waitForEvent("page", { timeout: config.pageTimeoutMs })
     .then((p) => ({ kind: "popup", page: p }))
     .catch(() => null);
   const navPromise = page
     .waitForNavigation({ waitUntil: "domcontentloaded", timeout: config.pageTimeoutMs })
     .then((r) => ({ kind: "nav", response: r }))
     .catch(() => null);

   await targetButton.click({ timeout: 10000 });
   clickOutcome = await Promise.race([popupPromise, navPromise]);
   ```
   কেন `Promise.race`? কারণ কোনো সাইটে বাটন ক্লিক করলে নতুন ট্যাব (`popup`) খোলে, আবার Goethe-তে একই ট্যাবে `/coe/entry?...` পেজে (`nav`) চলে যায়। `Promise.race` দুটোর মধ্যে **যেটা আগে ঘটবে** সাথে সাথে সেটা ধরে নেয়—অকারণে ৩৫ সেকেন্ড অপেক্ষা করে বসে থাকে না!
3. **ক্লিক করার পরের নিরাপত্তা চেক:**
   Goethe অনেক সময় মূল পেজে `200 OK` দিলেও `"Select modules"` ক্লিক করার পর `/coe/entry`-তে গিয়ে `403 Forbidden` বা `/coe/wicket` এরর দেয়!
   তাই `activePage` লোড হওয়ার পর বট আবার `inspectPageState(activePage, ...)` চালায়:
   - যদি `403`/`429`/`wicket` এরর পায়, সাথে সাথে **`coordinator.release(workerId)`** করে তালা খুলে দেয় (যাতে অন্য চ্যানেল সুযোগ পায়), আর নিজে `rotateProxyAndBrowser()` বা ব্যাকঅফ করে!
4. **মডিউল পেজ ও হ্যান্ডওভার (`handleModuleSelectionPage`):**
   সব ঠিক থাকলে ব্রাউজার এখন **`/coe/options`** (`BOOKING → SELECTION`, যেখানে `READING`, `LISTENING`, `WRITING`, `SPEAKING` আছে) পেজে দাঁড়িয়ে আছে।
   - আমাদের সেটিংসে `"autoSelectModules": false` আছে, তাই `handleModuleSelectionPage()` কোনো চেকবক্স বা `CONTINUE >>` বাটন না ছুঁয়েই ফিরে আসে।
   - `coordinator.confirm(workerId)` কল হয় (এবং ২ ঘণ্টার `sessionTimer` বাতিল হয়)।
   - `process.stdout.write("\x07")` টার্মিনালে বীপ সাউন্ড বাজায় এবং `logger.success(...)` প্রিন্ট করে `runWorker()` থেকে `return` করে।
   - যেহেতু `"closeOtherBrowsersOnMatch": false`, তাই অন্য ওয়ার্কার (`Channel 1`) শুধু পোলিং থামিয়ে শান্ত হয়ে বসে থাকে—কোনো ব্রাউজারই জোর করে বন্ধ হয় না। এখন ক্লায়েন্ট নিজের মডিউল বেছে, পাসপোর্ট দিয়ে, পেমেন্ট কমপ্লিট করতে পারবে!

### Act 5: যদি এখনো কোনো সিট খোলা না থাকে? (পিরিয়ডিক প্রক্সি রোটেশন)

ধরো `findClickableTarget()`-এ `null` এলো (মানে এখনো সিট ছাড়েনি)। তখন এই অংশ চলে:

```js
pollsOnCurrentProxy += 1;

if (
  config.rotateProxyEveryPolls > 0 &&
  pollsOnCurrentProxy >= config.rotateProxyEveryPolls &&
  proxyPool?.hasMultiple()
) {
  const rotated = await rotateProxyAndBrowser(
    `Scheduled IP rotation after ${pollsOnCurrentProxy} checks`,
    { markBlocked: false }
  );
  if (rotated) {
    await sleep(1000);
    continue;
  }
}
```
- ১ম থেকে ৪র্থ বার পর্যন্ত টার্মিনালে দেখায়: `[check 1/5 via http://103.10.20.1:8000]. Re-checking in 8s...`।
- প্রতিবার ঘুমানোর আগে `addJitter(config.pollIntervalMs)` ডাকে, মানে কখনো ৮.১ সেকেন্ড, কখনো ৮.৯ সেকেন্ড ঘুমায়।
- ৫ম বারে (`pollsOnCurrentProxy >= 5`) পৌঁছালেই বট নিজেই `{ markBlocked: false }` দিয়ে পরের প্রক্সি নেয়, পুরনো Chrome বন্ধ করে **নতুন প্রক্সিতে একদম নতুন ফুল Chrome উইন্ডো** খুলে আবার লিংক হিট করা শুরু করে—যাতে একই IP-তে দীর্ঘক্ষণ হিট হয়ে সাইট সন্দেহ না করে!

---

## অধ্যায় ৫: অফলাইনে টেস্ট ও প্যাকেজিং কীভাবে কাজ করে?

1. **[mock-server.js](bot-client/mock-server.js):** Node-এর `http.createServer` দিয়ে `localhost:3000`-এ নকল Goethe সাইট বানায় (`/admin/open`, `/admin/429`, `/admin/forbidden`, `/admin/wicket`, `/coe/options`)।
2. **[mock-proxy.js](bot-client/mock-proxy.js):** `127.0.0.1:8888` ও `8889`-এ নকল প্রক্সি চালায়। প্রতি রিকোয়েস্টে `Proxy-Authorization: Basic` হেডার (`demo:demo123`) না পেলে `407 Proxy Authentication Required` ফেরত দেয়, আর সঠিক দিলে মূল সার্ভারে পাঠিয়ে টার্মিনালে লগ দেখায়।
3. **[scripts/check-proxies.mjs](bot-client/scripts/check-proxies.mjs):** `ip.json`-এর প্রতিটি প্রক্সি দিয়ে `headless: true` মোডে Chrome খুলে `api.ipify.org` থেকে আসল Exit IP এবং `targetUrl`-এ `HTTP 200` আসছে নাকি `403` আসছে তা আগে থেকেই টেস্ট করে দেখায়।
4. **[scripts/build-portable.mjs](bot-client/scripts/build-portable.mjs):** `esbuild` দিয়ে `src/`-এর সব JS ফাইলকে একসাথে `app/bot.cjs`-এ মিনিফাই করে, সাথে ডিজিটাল-সাইনড `node.exe`, `playwright-core`, `config.json`, `ip.json`, আর `Start-BookingAssistant.bat` দিয়ে `dist-portable/` তৈরি করে—যাতে Node.js ছাড়া এবং Windows App Protector চালু থাকা পিসিতেও ডাবল-ক্লিক করেই চলে!
