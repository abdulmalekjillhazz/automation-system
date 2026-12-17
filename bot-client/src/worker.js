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

async function isElementClickable(locator) {
  const visible = await locator.isVisible().catch(() => false);
  if (!visible) return false;
  const disabled = await locator.isDisabled().catch(() => false);
  if (disabled) return false;
  const ariaDisabled = await locator.getAttribute("aria-disabled").catch(() => null);
  return ariaDisabled !== "true";
}

async function findClickableTarget(page, config) {
  if (config.customSelector) {
    const el = page.locator(config.customSelector).first();
    if (await isElementClickable(el)) {
      if (!config.matchText) return el;
      const bodyText = await page.locator("body").innerText().catch(() => "");
      if (bodyText.toLowerCase().includes(config.matchText.toLowerCase())) {
        return el;
      }
    }
    return null;
  }

  for (const keyword of config.clickKeywords) {
    const escaped = keyword.replace(/"/g, '\\"');
    const candidates = page.locator(
      `button:has-text("${escaped}"), a:has-text("${escaped}"), input[type="submit"][value*="${escaped}" i]`
    );

    const count = await candidates.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const candidate = candidates.nth(i);
      if (!(await isElementClickable(candidate))) continue;

      if (config.matchText) {
        const containerText = await candidate
          .evaluate((node) => {
            const row = node.closest("tr, li, article, section, .card, .slot, div") || document.body;
            return row.innerText || "";
          })
          .catch(() => "");

        if (!containerText.toLowerCase().includes(config.matchText.toLowerCase())) {
          continue;
        }
      }

      return candidate;
    }
  }

  return null;
}

export async function runWorker({
  workerId,
  config,
  proxy,
  activeContexts,
  isShuttingDown,
  onContextClosed,
}) {
  const profileDir = path.join(config.baseDir, "user_data_multi", `profile_${workerId}`);
  const launchOptions = {
    headless: false,
    channel: config.browserChannel,
    viewport: null,
  };

  if (proxy) {
    launchOptions.proxy = proxy;
  }

  let context;
  let closedByUser = false;

  try {
    context = await chromium.launchPersistentContext(profileDir, launchOptions);
    activeContexts.add(context);
    context.on("close", () => {
      closedByUser = true;
      activeContexts.delete(context);
      if (onContextClosed) onContextClosed(workerId);
    });
  } catch (err) {
    logger.channel(
      workerId,
      `Failed to launch browser (${config.browserChannel}). Ensure Google Chrome is installed. Error: ${err.message}`
    );
    return;
  }

  const page = context.pages()[0] || (await context.newPage());
  let backoffStep = 0;

  logger.channel(
    workerId,
    `Started monitoring ${config.targetUrl} (${proxy ? `proxy: ${proxy.server}` : "direct connection"})`
  );

  while (!isShuttingDown() && !closedByUser) {
    try {
      const response = await page.goto(config.targetUrl, {
        waitUntil: "domcontentloaded",
        timeout: config.pageTimeoutMs,
      });

      const status = response ? response.status() : 0;

      if (status === 429 || status === 403) {
        backoffStep = Math.min(backoffStep + 1, 5);
        const waitMs = addJitter(config.highDemandRetryMs * Math.pow(2, backoffStep - 1));
        logger.channel(
          workerId,
          `Server returned HTTP ${status} (rate limit/access restriction). Backing off for ${Math.round(
            waitMs / 1000
          )}s...`
        );
        await sleep(waitMs);
        continue;
      }

      backoffStep = 0;

      const targetButton = await findClickableTarget(page, config);
      if (targetButton) {
        logger.channel(workerId, "OPEN SLOT FOUND! Clicking target button...");
        await targetButton.scrollIntoViewIfNeeded().catch(() => {});

        // Support both same-tab navigation and target="_blank" popup tabs
        const popupPromise = context
          .waitForEvent("page", { timeout: 5000 })
          .catch(() => null);

        await targetButton.click({ timeout: 10000 });
        const popupPage = await popupPromise;
        const activePage = popupPage || page;
        await activePage
          .waitForLoadState("domcontentloaded", { timeout: config.pageTimeoutMs })
          .catch(() => {});

        process.stdout.write("\x07");
        logger.success(
          `[Channel ${workerId}] Booking/selection page is ready (${activePage.url()}). Complete your details manually in this Chrome window!`
        );
        return;
      }

      logger.channel(
        workerId,
        `No open slot matched (${config.matchText || "any"}). Re-checking in ${Math.round(
          config.pollIntervalMs / 1000
        )}s...`
      );
      await sleep(addJitter(config.pollIntervalMs));
    } catch (err) {
      if (isShuttingDown() || closedByUser) break;
      const waitMs = addJitter(config.highDemandRetryMs);
      logger.channel(
        workerId,
        `Page check interrupted (${err.message.split("\n")[0]}). Retrying in ${Math.round(waitMs / 1000)}s...`
      );
      await sleep(waitMs);
    }
  }
}
