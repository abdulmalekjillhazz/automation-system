import path from "node:path";
import { chromium } from "playwright-core";
import { logger } from "./logger.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function addJitter(baseMs) {
  const jitter = Math.floor(Math.random() * 1200);
  return baseMs + jitter;
}

function getRetryDelayMs(config) {
  const minMs = config.retryMinMs || 5000;
  const maxMs = Math.max(minMs, config.retryMaxMs || 12000);
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

async function dismissCookieBanner(page) {
  const rejectBtn = page
    .locator(
      '#usercentrics-root button[data-testid="uc-deny-all-button"], button:has-text("Deny"), button:has-text("Reject all"), button:has-text("Reject All"), button:has-text("Ablehnen")'
    )
    .first();
  if (await rejectBtn.isVisible().catch(() => false)) {
    await rejectBtn.click({ timeout: 3000 }).catch(() => {});
    await sleep(300);
  }
}

async function isElementClickable(locator) {
  const visible = await locator.isVisible().catch(() => false);
  if (!visible) return false;
  const disabled = await locator.isDisabled().catch(() => false);
  if (disabled) return false;
  const ariaDisabled = await locator.getAttribute("aria-disabled").catch(() => null);
  return ariaDisabled !== "true";
}

async function getContainerText(locator) {
  return locator
    .evaluate((node) => {
      const semantic = node.parentElement?.closest(
        'tr, li, article, section, .card, .slot, .row, [class*="exam"], [class*="termin"], [class*="module"], [class*="item"]'
      );
      if (semantic && semantic.innerText) {
        if (semantic.tagName === "TR") {
          const parts = [];
          const prev = semantic.previousElementSibling;
          if (prev && !prev.querySelector("th, button, a")) {
            parts.push(prev.innerText || "");
          }
          parts.push(semantic.innerText || "");
          const next = semantic.nextElementSibling;
          if (next && !next.querySelector("th, button, a")) {
            parts.push(next.innerText || "");
          }
          return parts.join("\n");
        }
        return semantic.innerText;
      }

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

function normalizeDateSeparators(text) {
  return text.replace(/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/g, (_m, d, mo, y) =>
    y ? `${d}.${mo}.${y}` : `${d}.${mo}`
  );
}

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

async function matchesHints(locator, config) {
  const textHints = [config.matchText, config.formatHint].filter(Boolean);
  if (textHints.length === 0 && !config.dateHint) return true;

  const containerText = (await getContainerText(locator)).toLowerCase();
  const textOk = textHints.every((hint) => containerText.includes(hint.toLowerCase()));
  if (!textOk) return false;

  return matchesDateHint(containerText, config.dateHint);
}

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

const MODULE_ALIASES = {
  LESEN: ["lesen", "reading"],
  "HÖREN": ["hören", "hoeren", "listening"],
  SCHREIBEN: ["schreiben", "writing"],
  SPRECHEN: ["sprechen", "speaking"],
};

function matchesRequestedModule(labelText, requestedModules) {
  const normalized = labelText.toLowerCase();
  return requestedModules.some((mod) => {
    const key = mod.toUpperCase();
    const aliases = MODULE_ALIASES[key] || [mod.toLowerCase()];
    return aliases.some((alias) => normalized.includes(alias));
  });
}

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

async function openWorkerBrowser({ workerId, config, proxy, activeContexts, onUserClosed }) {
  const profileDir = path.join(config.baseDir, "user_data_multi", `profile_${workerId}`);
  const launchArgs = [
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
  ];
  const targetHost = new URL(config.targetUrl).hostname.toLowerCase();
  if (proxy && (targetHost === "localhost" || targetHost === "127.0.0.1")) {
    // Allow local proxy testing against localhost/127.0.0.1 targets
    launchArgs.push("--proxy-bypass-list=<-loopback>");
  }

  const launchOptions = {
    headless: config.headless,
    channel: config.browserChannel,
    viewport: null,
    timeout: 60000,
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
    if (state.rotating) return;
    state.closedByUser = true;
    if (onUserClosed) onUserClosed(workerId);
  });

  const existingPages = context.pages();
  state.page = existingPages[0] || (await context.newPage());
  for (let i = 1; i < existingPages.length; i++) {
    await existingPages[i].close().catch(() => {});
  }
  return state;
}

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

  try {
    try {
      browserState = await openWorkerBrowser({
        workerId,
        config,
        proxy: currentProxy,
        activeContexts,
        onUserClosed: onContextClosed,
      });
    } catch {
      await sleep(1500);
      browserState = await openWorkerBrowser({
        workerId,
        config,
        proxy: currentProxy,
        activeContexts,
        onUserClosed: onContextClosed,
      });
    }
  } catch (err) {
    logger.channel(
      workerId,
      `Failed to launch browser (${config.browserChannel}). Ensure Google Chrome is installed. Error: ${err.message}`
    );
    if (proxyPool) proxyPool.release(workerId);
    return;
  }

  let hasLoadedOnce = false;
  let authNoticePrinted = false;
  let pollsOnCurrentProxy = 0;
  let consecutiveForbidden = 0;

  async function reopenSameProxyBrowser(reason) {
    logger.warn(
      `[Channel ${workerId}] ${reason} -> closing window & reopening fresh browser with SAME proxy ${
        currentProxy?.server || "direct"
      }...`
    );

    browserState.rotating = true;
    await browserState.context.clearCookies().catch(() => {});
    await browserState.context.close().catch(() => {});
    await sleep(500);

    hasLoadedOnce = false;
    consecutiveForbidden = 0;

    try {
      browserState = await openWorkerBrowser({
        workerId,
        config,
        proxy: currentProxy,
        activeContexts,
        onUserClosed: onContextClosed,
      });
    } catch {
      await sleep(1500);
      browserState = await openWorkerBrowser({
        workerId,
        config,
        proxy: currentProxy,
        activeContexts,
        onUserClosed: onContextClosed,
      });
    }
  }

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
    pollsOnCurrentProxy = 0;

    try {
      browserState = await openWorkerBrowser({
        workerId,
        config,
        proxy: currentProxy,
        activeContexts,
        onUserClosed: onContextClosed,
      });
    } catch {
      await sleep(1500);
      browserState = await openWorkerBrowser({
        workerId,
        config,
        proxy: currentProxy,
        activeContexts,
        onUserClosed: onContextClosed,
      });
    }
    return true;
  }

  logger.channel(
    workerId,
    `Started monitoring ${config.targetUrl} (${currentProxy ? `proxy: ${currentProxy.server}` : "direct connection"})`
  );

  let targetPath = "/";
  try {
    targetPath = new URL(config.targetUrl).pathname.toLowerCase();
  } catch {
    // keep default
  }

  while (!isShuttingDown() && !browserState.closedByUser && !coordinator.isQuotaFull()) {
    const { context, page } = browserState;
    try {
      const currentlyOnTarget = page.url().toLowerCase().includes(targetPath);
      const response =
        !hasLoadedOnce || config.reloadMode === "goto" || !currentlyOnTarget
          ? await page.goto(config.targetUrl, {
              waitUntil: "domcontentloaded",
              timeout: config.pageTimeoutMs,
            })
          : await page.reload({
              waitUntil: "domcontentloaded",
              timeout: config.pageTimeoutMs,
            });

      hasLoadedOnce = true;
      await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      await dismissCookieBanner(page);
      const status = response ? response.status() : 0;
      const issue = await inspectPageState(page, config.targetUrl, status);

      if (issue && (issue.type === "forbidden" || issue.type === "rate_limit" || issue.type === "concurrent_booking")) {
        if (issue.type === "forbidden") {
          consecutiveForbidden += 1;
        }
        if (
          config.rotateOnBlock &&
          (issue.type === "forbidden" || issue.type === "rate_limit") &&
          (await rotateProxyAndBrowser(issue.detail))
        ) {
          consecutiveForbidden = 0;
          await sleep(1000);
          continue;
        }
        const waitMs = getRetryDelayMs(config);
        const viaLabel = currentProxy ? ` via ${currentProxy.server}` : "";
        if (
          issue.type === "forbidden" &&
          config.restartBrowserAfterForbidden > 0 &&
          consecutiveForbidden >= config.restartBrowserAfterForbidden
        ) {
          await reopenSameProxyBrowser(
            `${issue.detail} (${consecutiveForbidden}x in a row)`
          );
          logger.channel(
            workerId,
            `Fresh browser ready${viaLabel}. Waiting ${Math.round(waitMs / 1000)}s before retry...`
          );
          await sleep(waitMs);
          continue;
        }
        const streakLabel =
          issue.type === "forbidden" && config.restartBrowserAfterForbidden > 0
            ? ` [${consecutiveForbidden}/${config.restartBrowserAfterForbidden}]`
            : "";
        logger.channel(
          workerId,
          `${issue.detail}${viaLabel}${streakLabel}. Waiting ${Math.round(waitMs / 1000)}s before reload...`
        );
        await sleep(waitMs);
        continue;
      }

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

      authNoticePrinted = false;
      consecutiveForbidden = 0;

      const targetButton = await findClickableTarget(page, config);
      if (targetButton) {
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

          try {
            await targetButton.click({ timeout: 5000 });
          } catch {
            await dismissCookieBanner(page);
            await targetButton.click({ force: true, timeout: 5000 });
          }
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

        const postClickStatus = clickOutcome?.kind === "nav" && clickOutcome.response ? clickOutcome.response.status() : 200;
        const postClickIssue = await inspectPageState(activePage, config.targetUrl, postClickStatus);

        if (
          postClickIssue &&
          (postClickIssue.type === "forbidden" ||
            postClickIssue.type === "rate_limit" ||
            postClickIssue.type === "concurrent_booking")
        ) {
          coordinator.release(workerId);
          if (popupPage) await popupPage.close().catch(() => {});
          if (postClickIssue.type === "forbidden") {
            consecutiveForbidden += 1;
          }
          if (
            config.rotateOnBlock &&
            (postClickIssue.type === "forbidden" || postClickIssue.type === "rate_limit") &&
            (await rotateProxyAndBrowser(postClickIssue.detail))
          ) {
            consecutiveForbidden = 0;
            await sleep(1000);
            continue;
          }
          const waitMs = getRetryDelayMs(config);
          if (
            postClickIssue.type === "forbidden" &&
            config.restartBrowserAfterForbidden > 0 &&
            consecutiveForbidden >= config.restartBrowserAfterForbidden
          ) {
            await reopenSameProxyBrowser(
              `Slot click hit ${postClickIssue.detail} (${consecutiveForbidden}x in a row)`
            );
            logger.warn(
              `[Channel ${workerId}] Released lock & reopened fresh browser${
                currentProxy ? ` via ${currentProxy.server}` : ""
              }. Waiting ${Math.round(waitMs / 1000)}s before retry...`
            );
            await sleep(waitMs);
            continue;
          }
          logger.warn(
            `[Channel ${workerId}] Slot click hit ${postClickIssue.detail}${
              currentProxy ? ` via ${currentProxy.server}` : ""
            }. Released lock & waiting ${Math.round(waitMs / 1000)}s before reload...`
          );
          await sleep(waitMs);
          continue;
        }

        const moduleInfo = await handleModuleSelectionPage(activePage, config, workerId);
        coordinator.confirm(workerId);

        process.stdout.write("\x07");
        const handoverLabel =
          !config.autoClickProceed || !moduleInfo.handled
            ? "Module selection / booking page is ready"
            : "Booking page is ready";
        logger.success(
          `[Channel ${workerId}] ${handoverLabel} (${activePage.url()}). Select your modules / complete details manually in this Chrome window!`
        );
        return;
      }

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
      if (config.rotateOnBlock && isProxyFailureMessage(err.message) && (await rotateProxyAndBrowser("Proxy/network error"))) {
        await sleep(1000);
        continue;
      }
      const waitMs = getRetryDelayMs(config);
      logger.channel(
        workerId,
        `Page check interrupted (${err.message.split("\n")[0]}). Waiting ${Math.round(waitMs / 1000)}s before reload...`
      );
      await sleep(waitMs);
    }
  }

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
