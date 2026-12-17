import path from "node:path";
import { chromium } from "playwright-core";
import { logger } from "./logger.js";

/**
 * Pause execution for `ms` milliseconds.
 * Called by: `handleModuleSelectionPage()` and `runWorker()` (wait between page checks / backoffs).
 * Inside: Creates a Promise that finishes after `setTimeout` triggers, letting `await sleep(ms)` pause
 * this worker without blocking other parallel workers.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Add a small random delay (0 to 1199 ms) on top of `baseMs`.
 * Called by: `runWorker()` before sleeping on backoff or between poll checks.
 * Inside: `Math.random() * 1200` picks a random decimal under 1200, `Math.floor(...)` turns it into
 * a whole millisecond number, and adds it to `baseMs` so every worker refreshes at slightly different times.
 */
function addJitter(baseMs) {
  const jitter = Math.floor(Math.random() * 1200);
  return baseMs + jitter;
}

/**
 * Check whether a button, link, or checkbox is visible and enabled right now.
 * Called by: `findClickableTarget()` and `handleModuleSelectionPage()`.
 * Inside:
 * 1. `locator.isVisible()` asks Playwright if the element is actually drawn on screen (not hidden via CSS).
 * 2. `locator.isDisabled()` checks if the HTML `disabled` attribute is present.
 * 3. `locator.getAttribute("aria-disabled")` checks accessibility disabled state.
 * `.catch(() => ...)` prevents crashes if the element disappears mid-check (returns safe fallback instead).
 */
async function isElementClickable(locator) {
  const visible = await locator.isVisible().catch(() => false);
  if (!visible) return false;
  const disabled = await locator.isDisabled().catch(() => false);
  if (disabled) return false;
  const ariaDisabled = await locator.getAttribute("aria-disabled").catch(() => null);
  return ariaDisabled !== "true";
}

/**
 * Read the full text of the exam row or card surrounding a button.
 * Called by: `matchesHints()` (which is called by `findClickableTarget()`).
 * Inside:
 * - `locator.evaluate((node) => ...)` sends this callback into the real Chrome webpage DOM so `node`
 *   is the actual HTML button element on the page.
 * - `node.closest(...)` walks upward in the HTML tree to find the enclosing `<tr>`, `<li>`, `.card`,
 *   `.slot`, etc. (skipping bare `<div>` wrappers so we don't stop too early).
 * - If no semantic container exists, the `for` loop walks up to 4 parent elements until it finds
 *   parent text larger than the button's own label; last fallback is the whole `document.body.innerText`.
 */
async function getContainerText(locator) {
  return locator
    .evaluate((node) => {
      // First look for semantic row/card containers in the webpage DOM.
      const semantic = node.closest(
        'tr, li, article, section, .card, .slot, [class*="exam"], [class*="termin"], [class*="module"], [class*="row"], [class*="item"]'
      );
      if (semantic && semantic.innerText) return semantic.innerText;

      // Fallback: climb up to 4 parent tags to collect surrounding row text.
      let cur = node.parentElement;
      for (let depth = 0; depth < 4 && cur; depth++) {
        if (cur.innerText && cur.innerText.trim().length > (node.innerText || "").trim().length) {
          return cur.innerText;
        }
        cur = cur.parentElement;
      }
      return document.body?.innerText || "";
    })
    .catch(() => "");
}

/**
 * Convert "/" or "-" date separators into "." (e.g. "25/11/2026" or "25-11-2026" -> "25.11.2026").
 * Called by: `matchesDateHint()`.
 * Inside: Uses a regex matching 1-2 digits (`d`), separator (`/` or `-`), 1-2 digits (`mo`), and
 * optional 2-4 digit year (`y`), then rebuilds the string using dots.
 */
function normalizeDateSeparators(text) {
  return text.replace(/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/g, (_m, d, mo, y) =>
    y ? `${d}.${mo}.${y}` : `${d}.${mo}`
  );
}

/**
 * Check whether the exam row text matches `config.dateHint`.
 * Called by: `matchesHints()`.
 * Inside:
 * 1. If `dateHint` is empty (`""`), returns `true` right away (accepts any date).
 * 2. Splits `dateHint` on `,` or `|` into an array of date strings (e.g. `"25.11.2026, 07.12.2026"`).
 * 3. `.some(...)` returns `true` if ANY listed date matches either raw text or dot-normalized text.
 */
function matchesDateHint(containerText, dateHint) {
  if (!dateHint) return true;
  const normalizedContainer = normalizeDateSeparators(containerText);
  const dateCandidates = dateHint
    .split(/[,|]+/)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);

  if (dateCandidates.length === 0) return true;
  return dateCandidates.some((candidate) => {
    const normalizedCandidate = normalizeDateSeparators(candidate);
    return (
      containerText.includes(candidate) ||
      normalizedContainer.includes(normalizedCandidate)
    );
  });
}

/**
 * Verify that an exam row passes ALL filters configured in `config.json`.
 * Called by: `findClickableTarget()` for each visible clickable button found.
 * Inside:
 * 1. Collects non-empty `matchText` and `formatHint` into `textHints`.
 * 2. Reads the button's row text via `getContainerText(locator)` and lowercases it.
 * 3. `.every(...)` ensures EVERY text hint is present in that row, then calls `matchesDateHint()`.
 */
async function matchesHints(locator, config) {
  const textHints = [config.matchText, config.formatHint].filter(Boolean);
  if (textHints.length === 0 && !config.dateHint) return true;

  const containerText = (await getContainerText(locator)).toLowerCase();
  const textOk = textHints.every((hint) => containerText.includes(hint.toLowerCase()));
  if (!textOk) return false;

  return matchesDateHint(containerText, config.dateHint);
}

/**
 * Find the first clickable slot button/link on the loaded webpage that matches config filters.
 * Called by: `runWorker()` on every normal page load inside the monitoring loop.
 * Inside:
 * - Branch 1 (`config.customSelector` is set): Builds a Playwright locator for that CSS selector,
 *   counts all matches (`candidates.count()`), loops `i = 0..count-1` using `candidates.nth(i)`,
 *   and returns the first one passing `isElementClickable()` + `matchesHints()`.
 * - Branch 2 (default `config.clickKeywords`): Loops through each keyword (e.g. `"Select modules"`),
 *   queries matching `<button>`, `<a>`, `[role="button"]`, and `<input>` elements via Playwright's
 *   `:has-text(...)` selector, and returns the first clickable element whose row matches hints.
 * - Returns `null` if no open slot matched yet.
 */
async function findClickableTarget(page, config) {
  if (config.customSelector) {
    const candidates = page.locator(config.customSelector);
    const count = await candidates.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const el = candidates.nth(i);
      if (!(await isElementClickable(el))) continue;
      if (await matchesHints(el, config)) {
        return el;
      }
    }
    return null;
  }

  for (const keyword of config.clickKeywords) {
    // Escape double quotes inside keyword so the Playwright selector string stays valid.
    const escaped = keyword.replace(/"/g, '\\"');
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
  }

  return null;
}

/**
 * Inspect the current page's HTTP status, URL, title, and visible text to detect errors or pauses.
 * Called by: `runWorker()` in two places:
 *   1) Right after loading/reloading `targetUrl` (before searching for buttons)
 *   2) Right after clicking a slot button (to verify the click didn't hit 403 or Wicket error)
 * Inside:
 * - Reads `page.url()`, `page.title()`, and the first 1500 chars of `body` text.
 * - Checks conditions in priority order:
 *   1. `forbidden` (HTTP 403 or "Your request was forbidden by the server")
 *   2. `rate_limit` (HTTP 429 or "Too many requests")
 *   3. `concurrent_booking` (Goethe `/coe/wicket` or "begonnene Buchungen" double-booking error)
 *   4. `challenge` (Cloudflare / WAF "Just a moment" screen)
 *   5. `auth` (redirected away from `targetHost` or to a `/login`, `auth.`, `sso.` URL)
 * - Returns `{ type, detail }` on any match, or `null` when the page is healthy.
 */
async function inspectPageState(page, targetUrl, httpStatus = 200) {
  const currentUrl = page.url().toLowerCase();
  const targetHost = new URL(targetUrl).hostname.toLowerCase();
  const title = (await page.title().catch(() => "")).toLowerCase();
  const bodySample = (await page.locator("body").innerText().catch(() => ""))
    .slice(0, 1500)
    .toLowerCase();

  if (
    httpStatus === 403 ||
    title === "forbidden" ||
    bodySample.includes("your request was forbidden by the server")
  ) {
    return { type: "forbidden", detail: "HTTP 403 / Server Forbidden" };
  }

  if (httpStatus === 429 || bodySample.includes("too many requests")) {
    return { type: "rate_limit", detail: "HTTP 429 / Too Many Requests" };
  }

  if (
    currentUrl.includes("/coe/wicket") ||
    bodySample.includes("begonnene buchungen") ||
    bodySample.includes("started bookings")
  ) {
    return {
      type: "concurrent_booking",
      detail: "Goethe active-booking conflict (finish/clear prior booking session)",
    };
  }

  if (
    title.includes("just a moment") ||
    title.includes("attention required") ||
    title.includes("access denied")
  ) {
    return { type: "challenge", detail: "bot verification challenge detected" };
  }

  if (
    currentUrl.includes("/login") ||
    currentUrl.includes("/signin") ||
    currentUrl.includes("auth.") ||
    currentUrl.includes("sso.") ||
    (!currentUrl.includes(targetHost) && !currentUrl.startsWith("about:"))
  ) {
    return { type: "auth", detail: "login/auth redirect detected" };
  }

  return null;
}

// Maps German module names to English equivalents so matching works on both /de/ and /en/ pages.
const MODULE_ALIASES = {
  LESEN: ["lesen", "reading"],
  "HÖREN": ["hören", "hoeren", "listening"],
  SCHREIBEN: ["schreiben", "writing"],
  SPRECHEN: ["sprechen", "speaking"],
};

/**
 * Check if a checkbox's label text corresponds to one of `requestedModules`.
 * Called by: `handleModuleSelectionPage()`.
 * Inside: Looks up known German/English aliases for each requested module and returns `true`
 * if any alias substring appears inside `labelText`.
 */
function matchesRequestedModule(labelText, requestedModules) {
  const normalized = labelText.toLowerCase();
  return requestedModules.some((mod) => {
    const key = mod.toUpperCase();
    const aliases = MODULE_ALIASES[key] || [mod.toLowerCase()];
    return aliases.some((alias) => normalized.includes(alias));
  });
}

/**
 * Handle Goethe's `/coe/options` (Module Selection) page after clicking a slot.
 * Called by: `runWorker()` right after a slot click succeeds without 403/Wicket errors.
 * Inside:
 * 1. Checks URL (`/coe/options`) or page text to confirm we landed on the module selection screen.
 * 2. If `config.autoSelectModules` is `false` (default), exits immediately with `{ handled: false }`
 *    so the human user can manually pick Reading/Listening/Writing/Speaking in Chrome.
 * 3. If `config.autoSelectModules` is `true`, loops over all `input[type="checkbox"]` elements,
 *    reads each checkbox's label via `.evaluate(...)`, ticks unchecked matching boxes (`box.check()`),
 *    and if `config.autoClickProceed` is also `true`, clicks `WEITER >>` / `Continue` to move forward.
 */
async function handleModuleSelectionPage(page, config, workerId) {
  const url = page.url().toLowerCase();
  const bodyText = (await page.locator("body").innerText().catch(() => "")).toLowerCase();

  const isOptionsPage =
    url.includes("/coe/options") ||
    bodyText.includes("verfügbare module") ||
    bodyText.includes("available modules") ||
    bodyText.includes("gesamtpreis der auswahl");

  if (!isOptionsPage || !config.autoSelectModules) {
    return { handled: false, selected: [] };
  }

  const checkboxes = page.locator('input[type="checkbox"]');
  const count = await checkboxes.count().catch(() => 0);
  const selected = [];

  for (let i = 0; i < count; i++) {
    const box = checkboxes.nth(i);
    if (!(await isElementClickable(box))) continue;

    // Grab surrounding row/label text inside the browser DOM to see which module this checkbox is for.
    const rowText = await box
      .evaluate((node) => {
        const container = node.closest("tr, li, label, .row, .module, section, div") || node.parentElement;
        return container?.innerText || "";
      })
      .catch(() => "");

    if (!matchesRequestedModule(rowText, config.modulesToSelect)) continue;

    const alreadyChecked = await box.isChecked().catch(() => false);
    if (!alreadyChecked) {
      await box.check({ timeout: 5000 }).catch(() => {});
    }
    const labelName = rowText.split("\n").map((s) => s.trim()).filter(Boolean)[0] || `Module ${i + 1}`;
    selected.push(labelName);
  }

  if (selected.length > 0) {
    logger.channel(workerId, `Selected module(s): ${selected.join(", ")}`);
  }

  if (config.autoClickProceed && selected.length > 0) {
    await sleep(400); // Allow dynamic total price / button state to settle before clicking.
    const proceedBtn = page
      .locator(
        'button:has-text("WEITER"), a:has-text("WEITER"), input[type="submit"][value*="WEITER" i], button:has-text("Continue"), a:has-text("Continue"), button:has-text("Next")'
      )
      .first();

    if (await isElementClickable(proceedBtn)) {
      logger.channel(workerId, 'Clicking "WEITER >>" to advance to personal details...');
      await proceedBtn.click({ timeout: 10000 }).catch(() => {});
      await page
        .waitForLoadState("domcontentloaded", { timeout: config.pageTimeoutMs })
        .catch(() => {});
    }
  }

  return { handled: true, selected };
}

/**
 * Check whether an error message thrown by `page.goto` / `page.reload` is a proxy/network failure.
 * Called by: `runWorker()` inside the `catch (err)` block of the monitoring loop.
 * Inside: Looks for Chromium proxy/connection error codes (`err_proxy`, `err_tunnel`, `net::err_...`)
 * so `runWorker()` knows to switch to another proxy immediately.
 */
function isProxyFailureMessage(message = "") {
  const lower = message.toLowerCase();
  return (
    lower.includes("err_proxy") ||
    lower.includes("err_tunnel") ||
    lower.includes("proxy") ||
    lower.includes("net::err_connection_reset") ||
    lower.includes("net::err_connection_closed") ||
    lower.includes("net::err_timed_out")
  );
}

/**
 * Launch a new full Google Chrome window with a persistent profile folder and optional proxy.
 * Called by: `runWorker()` at startup AND inside `rotateProxyAndBrowser()` whenever rotating proxies.
 * Inside:
 * 1. Builds Chrome launch arguments (`--disable-blink-features=AutomationControlled`, `--no-first-run`,
 *    plus `--proxy-bypass-list=<-loopback>` when testing a proxy against `localhost`/`127.0.0.1`).
 * 2. Calls Playwright's `chromium.launchPersistentContext(profileDir, launchOptions)` which opens a real
 *    Chrome window saving cookies/logins inside `user_data_multi/profile_<workerId>`.
 * 3. Registers the `context` inside the shared `activeContexts` Set (used by `shutdown()` in `index.js`).
 * 4. Attaches `context.on("close", ...)` listener: if `state.rotating` is false (meaning the user
 *    closed the Chrome window manually), sets `state.closedByUser = true` and notifies `index.js`.
 * 5. Grabs the first open tab (`existingPages[0]`) and closes any extra leftover blank tabs.
 */
async function openWorkerBrowser({ workerId, config, proxy, activeContexts, onUserClosed }) {
  const profileDir = path.join(config.baseDir, "user_data_multi", `profile_${workerId}`);
  const launchArgs = [
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
  ];
  const targetHost = new URL(config.targetUrl).hostname.toLowerCase();
  if (proxy && (targetHost === "localhost" || targetHost === "127.0.0.1")) {
    // By default Chromium skips proxies for localhost; this flag routes localhost traffic through the proxy too.
    launchArgs.push("--proxy-bypass-list=<-loopback>");
  }

  const launchOptions = {
    headless: config.headless,
    channel: config.browserChannel,
    viewport: null, // Lets the Chrome window resize naturally instead of locking a fixed viewport.
    ignoreDefaultArgs: ["--enable-automation"], // Removes Chrome's "controlled by automated software" banner.
    args: launchArgs,
  };

  if (proxy) {
    launchOptions.proxy = proxy;
  }

  const state = { rotating: false, closedByUser: false, context: null, page: null };
  const context = await chromium.launchPersistentContext(profileDir, launchOptions);
  state.context = context;
  activeContexts.add(context);

  context.on("close", () => {
    activeContexts.delete(context);
    if (state.rotating) return; // Ignore close event if we closed Chrome ourselves to swap proxies.
    state.closedByUser = true;
    if (onUserClosed) onUserClosed(workerId);
  });

  // Reuse the first tab and close any extra tabs restored from a previous Chrome session.
  const existingPages = context.pages();
  state.page = existingPages[0] || (await context.newPage());
  for (let i = 1; i < existingPages.length; i++) {
    await existingPages[i].close().catch(() => {});
  }
  return state;
}

/**
 * Main exported entry point for each worker channel (`Channel 1`, `Channel 2`, ...).
 * Called by: `main()` in `src/index.js` once per configured worker (`1..config.workers`) via `Promise.allSettled`.
 * Parameters come from `src/index.js`:
 * - `workerId`: Channel number (`1`, `2`, ...)
 * - `config`: Parsed settings object returned by `loadConfig()` in `src/config.js`
 * - `proxy`: Initial `{ server, username, password }` object from `proxyPool.acquireInitial(i)` (or `null`)
 * - `proxyPool`: Shared proxy manager from `createProxyPool()` in `src/index.js`
 * - `activeContexts`: Shared `Set` in `src/index.js` tracking all open Chrome windows
 * - `isShuttingDown`: Callback returning `true` if `Ctrl+C` / `shutdown()` in `src/index.js` was triggered
 * - `coordinator`: Shared lock manager from `createReservationCoordinator()` in `src/index.js`
 * - `onContextClosed`: Callback in `src/index.js` notified if the user closes Chrome manually
 */
export async function runWorker({
  workerId,
  config,
  proxy,
  proxyPool,
  activeContexts,
  isShuttingDown,
  coordinator,
  onContextClosed,
}) {
  let currentProxy = proxy;
  let browserState;

  // Step 1: Open the initial Chrome window for this channel.
  try {
    browserState = await openWorkerBrowser({
      workerId,
      config,
      proxy: currentProxy,
      activeContexts,
      onUserClosed: onContextClosed,
    });
  } catch (err) {
    logger.channel(
      workerId,
      `Failed to launch browser (${config.browserChannel}). Ensure Google Chrome is installed. Error: ${err.message}`
    );
    if (proxyPool) proxyPool.release(workerId);
    return;
  }

  let backoffStep = 0; // Increases wait duration (1x, 2x, 4x, ...) on repeated errors.
  let hasLoadedOnce = false; // Used when `reloadMode === "reload"` to do `goto` once then `reload`.
  let authNoticePrinted = false; // Ensures login-pause warning prints once instead of spamming every 4s.
  let pollsOnCurrentProxy = 0; // Counts checks done on `currentProxy` for scheduled IP rotation.

  /**
   * Close the current Chrome window and launch a brand new full Chrome window using the next proxy.
   * Called by: `runWorker()` loop on (a) 403/429 block, (b) proxy/network error, or (c) `rotateProxyEveryPolls`.
   * Inside:
   * 1. Asks `proxyPool.rotate(...)` in `src/index.js` for the next proxy (putting the old one on cooldown if `markBlocked` is true).
   * 2. Sets `browserState.rotating = true` before calling `context.close()`, waits 350ms for Windows file locks to release,
   *    resets per-proxy counters (`hasLoadedOnce`, `backoffStep`, `pollsOnCurrentProxy`), and opens a fresh Chrome window.
   */
  async function rotateProxyAndBrowser(reason, { markBlocked = true } = {}) {
    if (!proxyPool || !proxyPool.hasMultiple()) return false;
    const nextProxy = proxyPool.rotate(currentProxy, workerId, { markBlocked });
    if (
      !nextProxy ||
      (nextProxy.server === currentProxy?.server && nextProxy.username === currentProxy?.username)
    ) {
      return false;
    }

    logger.warn(
      `[Channel ${workerId}] ${reason} on ${currentProxy?.server || "direct"} -> opening new full browser with proxy ${nextProxy.server}...`
    );

    browserState.rotating = true;
    await browserState.context.close().catch(() => {});
    await sleep(350);

    currentProxy = nextProxy;
    hasLoadedOnce = false;
    backoffStep = 0;
    pollsOnCurrentProxy = 0;

    browserState = await openWorkerBrowser({
      workerId,
      config,
      proxy: currentProxy,
      activeContexts,
      onUserClosed: onContextClosed,
    });
    return true;
  }

  logger.channel(
    workerId,
    `Started monitoring ${config.targetUrl} (${currentProxy ? `proxy: ${currentProxy.server}` : "direct connection"})`
  );

  // Step 2: Continuous monitoring loop — stops on app shutdown, manual browser close, or full reservation quota.
  while (!isShuttingDown() && !browserState.closedByUser && !coordinator.isQuotaFull()) {
    const { context, page } = browserState;
    try {
      // Navigate to `targetUrl` (or refresh in-place if `reloadMode === "reload"` and already loaded once).
      const response =
        !hasLoadedOnce || config.reloadMode === "goto"
          ? await page.goto(config.targetUrl, {
              waitUntil: "domcontentloaded",
              timeout: config.pageTimeoutMs,
            })
          : await page.reload({
              waitUntil: "domcontentloaded",
              timeout: config.pageTimeoutMs,
            });

      hasLoadedOnce = true;
      const status = response ? response.status() : 0;
      const issue = await inspectPageState(page, config.targetUrl, status);

      // Step 2a: If blocked (403/429) or Goethe Wicket conflict, rotate proxy if possible or back off exponentially.
      if (issue && (issue.type === "forbidden" || issue.type === "rate_limit" || issue.type === "concurrent_booking")) {
        if ((issue.type === "forbidden" || issue.type === "rate_limit") && (await rotateProxyAndBrowser(issue.detail))) {
          await sleep(1000);
          continue;
        }
        backoffStep = Math.min(backoffStep + 1, 5);
        const waitMs = addJitter(config.highDemandRetryMs * Math.pow(2, backoffStep - 1));
        logger.channel(
          workerId,
          `${issue.detail}. Backing off for ${Math.round(waitMs / 1000)}s...`
        );
        await sleep(waitMs);
        continue;
      }

      // Step 2b: If redirected to login or Cloudflare challenge, pause polling until user completes it in Chrome.
      if (issue && (issue.type === "auth" || issue.type === "challenge")) {
        if (!authNoticePrinted) {
          logger.warn(
            `[Channel ${workerId}] Paused (${issue.detail}). Complete login/verification in the Chrome window; monitoring will resume once back on the target page.`
          );
          authNoticePrinted = true;
        }
        await sleep(4000);
        continue;
      }

      // Page is healthy; reset error counters.
      backoffStep = 0;
      authNoticePrinted = false;

      // Step 3: Search the page for a matching open-slot button.
      const targetButton = await findClickableTarget(page, config);
      if (targetButton) {
        // Ask `coordinator` in `src/index.js` for permission so multiple workers don't double-book at once.
        if (!coordinator.tryAcquire(workerId)) {
          logger.channel(
            workerId,
            "Another worker is currently reserving a slot. Standing by..."
          );
          await sleep(1000);
          continue;
        }

        logger.channel(workerId, "OPEN SLOT FOUND! Clicking target button...");
        await targetButton.scrollIntoViewIfNeeded().catch(() => {});

        // Start listening for EITHER a new popup tab OR a same-tab navigation before clicking,
        // then `Promise.race` resolves immediately with whichever happens first.
        let clickOutcome = null;
        try {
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
        } catch (clickErr) {
          coordinator.release(workerId); // Free lock if the click itself threw an error.
          throw clickErr;
        }

        const popupPage = clickOutcome?.kind === "popup" ? clickOutcome.page : null;
        const activePage = popupPage || page;
        await activePage
          .waitForLoadState("domcontentloaded", { timeout: config.pageTimeoutMs })
          .catch(() => {});

        // Inspect the page we landed on after clicking (Goethe sometimes returns 403 or Wicket error on /coe/entry).
        const postClickStatus = clickOutcome?.kind === "nav" && clickOutcome.response ? clickOutcome.response.status() : 200;
        const postClickIssue = await inspectPageState(activePage, config.targetUrl, postClickStatus);

        if (
          postClickIssue &&
          (postClickIssue.type === "forbidden" ||
            postClickIssue.type === "rate_limit" ||
            postClickIssue.type === "concurrent_booking")
        ) {
          coordinator.release(workerId); // Release lock so another worker (or retry) can try.
          if (popupPage) await popupPage.close().catch(() => {});
          if (
            (postClickIssue.type === "forbidden" || postClickIssue.type === "rate_limit") &&
            (await rotateProxyAndBrowser(postClickIssue.detail))
          ) {
            await sleep(1000);
            continue;
          }
          backoffStep = Math.min(backoffStep + 1, 5);
          const waitMs = addJitter(config.highDemandRetryMs * Math.pow(2, backoffStep - 1));
          logger.warn(
            `[Channel ${workerId}] Slot click hit ${postClickIssue.detail}. Released lock & backing off ${Math.round(
              waitMs / 1000
            )}s...`
          );
          await sleep(waitMs);
          continue;
        }

        // Step 4: Optionally tick/submit modules (disabled by default), mark slot confirmed, and hand over Chrome.
        const moduleInfo = await handleModuleSelectionPage(activePage, config, workerId);
        coordinator.confirm(workerId);

        process.stdout.write("\x07"); // Plays system terminal beep sound.
        const handoverLabel =
          !config.autoClickProceed || !moduleInfo.handled
            ? "Module selection / booking page is ready"
            : "Booking page is ready";
        logger.success(
          `[Channel ${workerId}] ${handoverLabel} (${activePage.url()}). Select your modules / complete details manually in this Chrome window!`
        );
        return; // Exit `runWorker` while leaving this winning Chrome window open for the user.
      }

      // Step 5: No open slot yet — increment poll counter and rotate IP if `rotateProxyEveryPolls` is reached.
      const activeFilters = [config.matchText, config.dateHint, config.formatHint].filter(Boolean);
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

      logger.channel(
        workerId,
        `No open slot matched (${activeFilters.join(" | ") || "any"}) [check ${pollsOnCurrentProxy}${
          config.rotateProxyEveryPolls > 0 && proxyPool?.hasMultiple()
            ? `/${config.rotateProxyEveryPolls}`
            : ""
        }${currentProxy ? ` via ${currentProxy.server}` : ""}]. Re-checking in ${Math.round(
          config.pollIntervalMs / 1000
        )}s...`
      );
      await sleep(addJitter(config.pollIntervalMs));
    } catch (err) {
      if (isShuttingDown() || browserState.closedByUser || coordinator.isQuotaFull()) break;
      // Rotate immediately if the error was caused by a dead proxy/tunnel.
      if (isProxyFailureMessage(err.message) && (await rotateProxyAndBrowser("Proxy/network error"))) {
        await sleep(1000);
        continue;
      }
      const waitMs = addJitter(config.highDemandRetryMs);
      logger.channel(
        workerId,
        `Page check interrupted (${err.message.split("\n")[0]}). Retrying in ${Math.round(waitMs / 1000)}s...`
      );
      await sleep(waitMs);
    }
  }

  // Step 6: Loop ended because quota filled (`!hasConfirmed`) — close browser only if `closeOtherBrowsersOnMatch` is true.
  if (
    config.closeOtherBrowsersOnMatch &&
    coordinator.isQuotaFull() &&
    !coordinator.hasConfirmed(workerId) &&
    browserState.context &&
    !browserState.closedByUser
  ) {
    browserState.rotating = true;
    await browserState.context.close().catch(() => {});
    await sleep(350);
  }
  if (proxyPool) proxyPool.release(workerId);
}
