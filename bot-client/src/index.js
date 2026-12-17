import { loadConfig } from "./config.js";
import { verifyAccess, startAccessHeartbeat } from "./accessGuard.js";
import { runWorker } from "./worker.js";
import { logger } from "./logger.js";

const activeContexts = new Set();
let shuttingDown = false;
let workersStarted = false;
let heartbeatTimer = null;
let sessionTimer = null;

function isShuttingDown() {
  return shuttingDown;
}

async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.warn(`Shutting down: ${reason}`);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (sessionTimer) clearTimeout(sessionTimer);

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

async function main() {
  console.log("=====================================================");
  console.log("        BD AUTOMATED BOOKING ASSISTANT (CLI)         ");
  console.log("=====================================================");

  const config = await loadConfig();

  logger.info("Verifying access authorization...");
  const license = await verifyAccess(config);
  logger.success(`Access ACTIVE — Client: ${license.clientName}`);

  const workerCount = Math.min(config.workers, license.maxWorkers);
  const sessionHours = Math.min(config.sessionLimitHours, license.sessionLimitHours);

  console.log("-----------------------------------------------------");
  console.log(` Target URL      : ${config.targetUrl}`);
  console.log(
    ` Click Target    : ${
      config.customSelector
        ? `CSS(${config.customSelector})`
        : config.clickKeywords.join(" | ")
    }`
  );
  console.log(` Match Filter    : ${config.matchText || "(Any available slot)"}`);
  console.log(` Active Channels : ${workerCount} parallel worker(s)`);
  console.log(
    ` Proxy Mode      : ${
      config.useCustomProxies
        ? `Enabled (${config.proxies.length} proxies loaded)`
        : "Direct connection (ip.json empty/disabled)"
    }`
  );
  console.log(` Session Limit   : ${sessionHours} hour(s)`);
  console.log("-----------------------------------------------------");

  heartbeatTimer = startAccessHeartbeat(config, async (message) => {
    await shutdown(`Remote access revoked — ${message}`, 1);
  });

  sessionTimer = setTimeout(() => {
    shutdown(`Session limit of ${sessionHours} hour(s) reached`, 0);
  }, sessionHours * 60 * 60 * 1000);

  const workerPromises = [];
  for (let i = 1; i <= workerCount; i++) {
    const proxy = config.useCustomProxies
      ? config.proxies[(i - 1) % config.proxies.length]
      : null;

    workerPromises.push(
      runWorker({
        workerId: i,
        config,
        proxy,
        activeContexts,
        isShuttingDown,
        onContextClosed: (id) => {
          logger.channel(id, "Browser window closed.");
          if (workersStarted && activeContexts.size === 0 && !shuttingDown) {
            shutdown("All browser windows were closed by the user", 0);
          }
        },
      })
    );
  }

  workersStarted = true;
  await Promise.allSettled(workerPromises);

  if (activeContexts.size === 0 && !shuttingDown) {
    await shutdown("No active browser windows remaining", 0);
  } else {
    logger.info(
      "Active booking window(s) handed over to you. Close Chrome or press Ctrl+C when finished."
    );
  }
}

main().catch((err) => {
  logger.error(err.message);
  process.exit(1);
});
