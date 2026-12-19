import { loadConfig } from "./config.js";
import { runWorker } from "./worker.js";
import { logger } from "./logger.js";

const activeContexts = new Set();
let shuttingDown = false;
let workersStarted = false;
let allWorkersDone = false;
let sessionTimer = null;
let keepAliveTimer = null;

function isShuttingDown() {
  return shuttingDown;
}

async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.warn(`Shutting down: ${reason}`);
  if (sessionTimer) clearTimeout(sessionTimer);
  if (keepAliveTimer) clearInterval(keepAliveTimer);

  const closeTasks = [];
  for (const ctx of activeContexts) {
    closeTasks.push(ctx.close().catch(() => {}));
  }
  await Promise.allSettled(closeTasks);
  activeContexts.clear();

  logger.info("All browser windows closed cleanly.");
  process.exit(exitCode);
}

process.on("SIGINT", () => shutdown("User pressed Ctrl+C", 0));
process.on("SIGTERM", () => shutdown("Termination signal received", 0));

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
    hasConfirmed(workerId) {
      return confirmed.has(workerId);
    },
    isQuotaFull() {
      return confirmed.size >= maxStandbyReserve;
    },
    totalConfirmed() {
      return confirmed.size;
    },
  };
}

export function createProxyPool(proxies = [], cooldownMs = 60000) {
  const inUse = new Map();
  const blockedUntil = new Map();

  function keyOf(proxy) {
    if (!proxy) return "";
    return `${proxy.server}|${proxy.username || ""}`;
  }

  return {
    hasMultiple() {
      return proxies.length > 1;
    },
    acquireInitial(workerId) {
      if (proxies.length === 0) return null;
      const proxy = proxies[(workerId - 1) % proxies.length];
      inUse.set(workerId, keyOf(proxy));
      return proxy;
    },
    rotate(currentProxy, workerId, { markBlocked = true } = {}) {
      if (proxies.length <= 1) return currentProxy;

      const curKey = keyOf(currentProxy);
      if (markBlocked && curKey) {
        blockedUntil.set(curKey, Date.now() + cooldownMs);
      }

      const now = Date.now();
      const usedByOthers = new Set(
        Array.from(inUse.entries())
          .filter(([id]) => id !== workerId)
          .map(([, k]) => k)
      );

      const curIndex = proxies.findIndex((p) => keyOf(p) === curKey);
      const startIndex = curIndex >= 0 ? curIndex + 1 : 0;
      const ordered = [];
      for (let offset = 0; offset < proxies.length; offset++) {
        ordered.push(proxies[(startIndex + offset) % proxies.length]);
      }

      // Prefer a proxy that is neither blocked nor currently used by another worker
      let candidate = ordered.find((p) => {
        const k = keyOf(p);
        return k !== curKey && !usedByOthers.has(k) && (blockedUntil.get(k) || 0) <= now;
      });

      // Fallback: any unblocked proxy other than the current one
      if (!candidate) {
        candidate = ordered.find((p) => {
          const k = keyOf(p);
          return k !== curKey && (blockedUntil.get(k) || 0) <= now;
        });
      }

      // Final fallback: proxy whose cooldown expires soonest (excluding current)
      if (!candidate) {
        candidate = ordered
          .filter((p) => keyOf(p) !== curKey)
          .sort((a, b) => (blockedUntil.get(keyOf(a)) || 0) - (blockedUntil.get(keyOf(b)) || 0))[0];
      }

      const chosen = candidate || currentProxy;
      inUse.set(workerId, keyOf(chosen));
      return chosen;
    },
    release(workerId) {
      inUse.delete(workerId);
    },
  };
}

async function main() {
  console.log("=====================================================");
  console.log("         AUTOMATED BOOKING ASSISTANT (CLI)           ");
  console.log("=====================================================");

  const config = await loadConfig();
  const workerCount = config.workers;
  const sessionHours = config.sessionLimitHours;
  const filters = [config.matchText, config.dateHint, config.formatHint].filter(Boolean);

  console.log("-----------------------------------------------------");
  console.log(` Target URL      : ${config.targetUrl}`);
  console.log(
    ` Click Target    : ${
      config.customSelector
        ? `CSS(${config.customSelector})`
        : config.clickKeywords.join(" | ")
    }`
  );
  console.log(` Match Filter    : ${filters.join(" + ") || "(Any available slot)"}`);
  console.log(` Active Channels : ${workerCount} parallel worker(s)`);
  console.log(` Max Standby Win : ${config.maxStandbyReserve} window(s)`);
  console.log(
    ` Auto Modules    : ${
      config.autoSelectModules
        ? `${config.modulesToSelect.join(", ")}${config.autoClickProceed ? " + Auto Continue" : ""}`
        : "Off (stops at Module Selection page)"
    }`
  );
  console.log(` Reload Mode     : ${config.reloadMode}`);
  const retryMinSec = Math.round(config.retryMinMs / 1000);
  const retryMaxSec = Math.round(config.retryMaxMs / 1000);
  const proxyPolicy = [
    config.rotateOnBlock
      ? "rotate on block"
      : `pinned per worker (retry ${retryMinSec}-${retryMaxSec}s on block${
          config.restartBrowserAfterForbidden > 0
            ? `, reopen same proxy after ${config.restartBrowserAfterForbidden}x 403`
            : ""
        })`,
    config.rotateProxyEveryPolls > 0 ? `rotate every ${config.rotateProxyEveryPolls} polls` : null,
  ]
    .filter(Boolean)
    .join(" + ");

  console.log(
    ` Proxy Mode      : ${
      config.useCustomProxies
        ? `Enabled (${config.proxies.length} proxies, ${proxyPolicy})`
        : "Direct connection (ip.json empty/disabled)"
    }`
  );
  console.log(` Session Limit   : ${sessionHours} hour(s) (polling only)`);
  console.log("-----------------------------------------------------");

  const coordinator = createReservationCoordinator(config.maxStandbyReserve);
  const proxyPool = createProxyPool(config.useCustomProxies ? config.proxies : []);

  sessionTimer = setTimeout(() => {
    if (coordinator.totalConfirmed() === 0) {
      shutdown(`Polling session limit of ${sessionHours} hour(s) reached`, 0);
    }
  }, sessionHours * 60 * 60 * 1000);

  keepAliveTimer = setInterval(() => {
    if (allWorkersDone && activeContexts.size === 0 && !shuttingDown) {
      shutdown("No active browser windows remaining", 0);
    }
  }, 15000);

  const workerPromises = [];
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

  workersStarted = true;
  await Promise.allSettled(workerPromises);
  allWorkersDone = true;

  if (activeContexts.size === 0 && !shuttingDown) {
    await shutdown("No active browser windows remaining", 0);
  } else {
    logger.info(
      "Active booking window(s) handed over to you. Close Chrome or press Ctrl+C when finished."
    );
  }
}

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
