import path from "node:path";
import { chromium } from "playwright-core";
import { logger } from "./logger.js";

/**
 * Pause execution for `ms` milliseconds.
 * Think of this like `await delay(5000)` before the bot checks the website again.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Add a small random delay (0 to 1199 ms) on top of `baseMs`.
 * Why: Real humans don't refresh a page at exact robot-like 8.000s intervals;
 * random jitter makes polling look natural and helps avoid bot detection.
 */
function addJitter(baseMs) {
  const jitter = Math.floor(Math.random() * 1200);
  return baseMs + jitter;
}

/**
 * Check whether a button or link on the page can actually be clicked right now.
 * Returns false if the element is hidden, disabled, or has aria-disabled="true".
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
 * Read the full text of the exam row or card that surrounds a button.
 * Why: A button only says "Select modules", while the date ("22.01.2027"),
 * city ("Bangkok"), and format ("Laptop" / "Papier") live in its parent row/card.
 */
async function getContainerText(locator) {
  return locator
    .evaluate((node) => {
      // First look for semantic row/card containers (skipping bare wrapper <div>s).
      const semantic = node.closest(
        'tr, li, article, section, .card, .slot, [class*="exam"], [class*="termin"], [class*="module"], [class*="row"], [class*="item"]'
      );
      if (semantic && semantic.innerText) return semantic.innerText;

      // Fallback: walk up to 4 parent elements until we find surrounding text.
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
 * Convert "/" or "-" date separators into "." (e.g. "25/11/2026" -> "25.11.2026").
 * Why: Goethe portals display dates like "25.11.2026", so users who type slashes
 * or dashes in config.json will still match cleanly.
 */
function normalizeDateSeparators(text) {
  return text.replace(/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/g, (_m, d, mo, y) =>
    y ? `${d}.${mo}.${y}` : `${d}.${mo}`
  );
}

/**
 * Check whether the exam row matches `config.dateHint`.
 * - If `dateHint` is empty (""), ANY date matches (returns true).
 * - Supports comma/pipe separated dates like "25.11.2026, 07.12.2026" (OR logic).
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
 * Verify that an exam row satisfies ALL active filters from config.json:
 * `matchText` (AND) `formatHint` (AND) `dateHint`.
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
 * Search the current page for the first clickable target button/link.
 * 1. If `customSelector` is set in config.json, check matching CSS elements.
 * 2. Otherwise loop through `clickKeywords` (e.g. "Select modules", "Module wählen")
 *    and return the first visible, enabled button whose row passes `matchesHints()`.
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
 * Inspect HTTP status, page URL, title, and body text to detect blockers/errors:
 * - `forbidden`: IP/WAF blocked (HTTP 403 or "Your request was forbidden")
 * - `rate_limit`: Too many requests (HTTP 429)
 * - `concurrent_booking`: Goethe error when two bookings overlap (/coe/wicket)
 * - `challenge`: Cloudflare / bot verification screen
 * - `auth`: Redirected to a login/SSO page
 * Returns null if the page looks normal.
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

// Maps German and English exam module names so config works on both /de/ and /en/ pages.
const MODULE_ALIASES = {
  LESEN: ["lesen", "reading"],
  "HÖREN": ["hören", "hoeren", "listening"],
  SCHREIBEN: ["schreiben", "writing"],
  SPRECHEN: ["sprechen", "speaking"],
};

/**
 * Check if a checkbox's label text matches any module listed in `requestedModules`.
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
 * Optional step on Goethe's `/coe/options` (SELECTION) page:
 * - If `autoSelectModules` is false (default), returns immediately so the user
 *   can choose Reading/Listening/Writing/Speaking manually in Chrome.
 * - If `autoSelectModules` is true, ticks matching checkboxes and (if `autoClickProceed`
 *   is also true) clicks "WEITER >>" / "CONTINUE >>".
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
    await sleep(400);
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
 * Detect whether a thrown Playwright error was caused by a dead/broken proxy or network drop,
 * so the worker knows it should rotate to a fresh proxy instead of just waiting.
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
 * Launch a persistent Google Chrome browser window for a worker channel.
 * - Uses `user_data_multi/profile_<workerId>` so cookies/logins persist across runs.
 * - Attaches the assigned proxy (if any) and sets anti-automation flags.
 * - Tracks `state.rotating` so intentional closes during proxy rotation do NOT
 *   fool the app into thinking the user manually closed Chrome.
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
    // By default Chrome bypasses proxies for localhost; this enables local mock-proxy testing.
    launchArgs.push("--proxy-bypass-list=<-loopback>");
  }

  const launchOptions = {
    headless: config.headless,
    channel: config.browserChannel,
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation"],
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
    if (state.rotating) return; // Ignore closes triggered intentionally by proxy rotation.
    state.closedByUser = true;
    if (onUserClosed) onUserClosed(workerId);
  });

  // Reuse the first tab and close any leftover blank tabs from previous sessions.
  const existingPages = context.pages();
  state.page = existingPages[0] || (await context.newPage());
  for (let i = 1; i < existingPages.length; i++) {
    await existingPages[i].close().catch(() => {});
  }
  return state;
}

/**
 * Main worker loop for one channel (Channel 1, Channel 2, ...).
 * Lifecycle:
 * 1. Opens a full Chrome window (with its assigned proxy if enabled).
 * 2. Repeatedly loads `targetUrl` and inspects the page for blocks, login prompts, or open slots.
 * 3. Rotates to a fresh proxy in a brand new full Chrome window when blocked (403/429/proxy error)
 *    or after `rotateProxyEveryPolls` checks.
 * 4. When an open slot matches, acquires the shared `coordinator` lock so only `maxStandbyReserve`
 *    windows proceed, clicks the button, verifies no post-click error occurred, and hands over
 *    the Chrome window to the user.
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

  // Step 1: Launch initial Chrome browser for this channel.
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

  let backoffStep = 0;
  let hasLoadedOnce = false;
  let authNoticePrinted = false;
  let pollsOnCurrentProxy = 0;

  /**
   * Close the current Chrome window and open a brand new full Chrome window
   * using the next available proxy from `proxyPool`.
   * Note: Playwright cannot swap proxies inside an already-open browser context.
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
    await sleep(350); // Brief pause so Windows releases the Chrome profile lock cleanly.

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

  // Step 2: Monitoring loop — runs until shutdown, user closes Chrome, or reservation quota fills.
  while (!isShuttingDown() && !browserState.closedByUser && !coordinator.isQuotaFull()) {
    const { context, page } = browserState;
    try {
      // Load the target page (either fresh navigation or reload if `reloadMode === "reload"`).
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

      // Step 2a: Handle server blocks (403, 429, or Goethe Wicket conflict).
      if (issue && (issue.type === "forbidden" || issue.type === "rate_limit" || issue.type === "concurrent_booking")) {
        if ((issue.type === "forbidden" || issue.type === "rate_limit") && (await rotateProxyAndBrowser(issue.detail))) {
          await sleep(1000);
          continue;
        }
        // If no alternate proxy is available, wait longer each consecutive failure (exponential backoff).
        backoffStep = Math.min(backoffStep + 1, 5);
        const waitMs = addJitter(config.highDemandRetryMs * Math.pow(2, backoffStep - 1));
        logger.channel(
          workerId,
          `${issue.detail}. Backing off for ${Math.round(waitMs / 1000)}s...`
        );
        await sleep(waitMs);
        continue;
      }

      // Step 2b: Pause polling if the user needs to log in or solve a challenge manually.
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

      backoffStep = 0;
      authNoticePrinted = false;

      // Step 3: Look for an open slot button matching config filters.
      const targetButton = await findClickableTarget(page, config);
      if (targetButton) {
        // Acquire reservation lock so multiple workers don't open duplicate bookings at once.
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

        // Race popup tab vs same-tab navigation so we detect whichever the website triggers.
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
          coordinator.release(workerId);
          throw clickErr;
        }

        const popupPage = clickOutcome?.kind === "popup" ? clickOutcome.page : null;
        const activePage = popupPage || page;
        await activePage
          .waitForLoadState("domcontentloaded", { timeout: config.pageTimeoutMs })
          .catch(() => {});

        // Check if clicking the slot landed on a 403 Forbidden or Wicket error page.
        const postClickStatus = clickOutcome?.kind === "nav" && clickOutcome.response ? clickOutcome.response.status() : 200;
        const postClickIssue = await inspectPageState(activePage, config.targetUrl, postClickStatus);

        if (
          postClickIssue &&
          (postClickIssue.type === "forbidden" ||
            postClickIssue.type === "rate_limit" ||
            postClickIssue.type === "concurrent_booking")
        ) {
          // Release lock so another standby worker (or this worker on retry) can try again.
          coordinator.release(workerId);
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

        // Step 4: Optionally handle module checkboxes, then confirm reservation & hand over to user.
        const moduleInfo = await handleModuleSelectionPage(activePage, config, workerId);
        coordinator.confirm(workerId);

        process.stdout.write("\x07"); // Terminal beep to alert the user.
        const handoverLabel =
          !config.autoClickProceed || !moduleInfo.handled
            ? "Module selection / booking page is ready"
            : "Booking page is ready";
        logger.success(
          `[Channel ${workerId}] ${handoverLabel} (${activePage.url()}). Select your modules / complete details manually in this Chrome window!`
        );
        return;
      }

      // Step 5: No open slot yet — check if it's time for scheduled IP rotation, otherwise sleep & retry.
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

  // Step 6: Cleanup — close unconfirmed standby browsers only if `closeOtherBrowsersOnMatch` is true.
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
