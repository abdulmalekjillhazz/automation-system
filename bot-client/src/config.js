import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./logger.js";

const CURRENT_DIR =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));
const MODULE_ROOT = process.pkg
  ? path.dirname(process.execPath)
  : path.resolve(CURRENT_DIR, "..");
const DEFAULT_MODULES = ["LESEN", "HÖREN", "SCHREIBEN", "SPRECHEN"];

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

  // Handle user:pass@host:port without scheme
  if (trimmed.includes("@")) {
    try {
      const u = new URL(`http://${trimmed}`);
      const entry = { server: `http://${u.host}` };
      if (u.username) entry.username = decodeURIComponent(u.username);
      if (u.password) entry.password = decodeURIComponent(u.password);
      return entry;
    } catch {
      return null;
    }
  }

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

export function getCliConfigArg(argv = process.argv.slice(2)) {
  const idx = argv.indexOf("--config");
  if (idx !== -1 && argv[idx + 1]) {
    return argv[idx + 1];
  }
  return null;
}

async function resolveConfigPath(preferredPathOrDir) {
  const customArg = preferredPathOrDir || getCliConfigArg();
  if (customArg) {
    const resolved = path.isAbsolute(customArg)
      ? customArg
      : path.resolve(process.cwd(), customArg);
    try {
      const stat = await fs.stat(resolved);
      if (stat.isDirectory()) {
        const inside = path.join(resolved, "config.json");
        await fs.access(inside);
        return { baseDir: resolved, configPath: inside };
      }
      return { baseDir: path.dirname(resolved), configPath: resolved };
    } catch {
      const fallback = path.resolve(MODULE_ROOT, customArg);
      await fs.access(fallback);
      return { baseDir: path.dirname(fallback), configPath: fallback };
    }
  }

  const candidates = Array.from(
    new Set([process.cwd(), path.dirname(process.execPath), CURRENT_DIR, MODULE_ROOT])
  );
  for (const dir of candidates) {
    const candidatePath = path.join(dir, "config.json");
    try {
      await fs.access(candidatePath);
      return { baseDir: dir, configPath: candidatePath };
    } catch {
      // try next candidate
    }
  }
  throw new Error(`config.json not found in ${process.cwd()} or ${MODULE_ROOT}`);
}

export async function loadConfig(preferredPathOrDir) {
  const { baseDir, configPath } = await resolveConfigPath(preferredPathOrDir);
  const rawConfig = await fs.readFile(configPath, "utf-8");
  const config = JSON.parse(rawConfig);

  const targetUrl = (config.targetUrl || config.url || "").trim();
  if (!targetUrl) {
    throw new Error(`${path.basename(configPath)}: "targetUrl" is required.`);
  }

  const hasKeywords = Array.isArray(config.clickKeywords) && config.clickKeywords.length > 0;
  const hasSelector =
    typeof config.customSelector === "string" && config.customSelector.trim().length > 0;
  if (!hasKeywords && !hasSelector) {
    throw new Error(
      `${path.basename(configPath)}: provide at least one item in "clickKeywords" or set "customSelector".`
    );
  }

  const workers = Math.max(1, Math.min(Number(config.workers) || 1, 10));
  const maxStandbyReserve = Math.max(
    1,
    Math.min(Number(config.maxStandbyReserve) || 1, workers)
  );
  const pollIntervalMs = Math.max(3000, Number(config.pollIntervalMs) || 5000);
  const highDemandRetryMs = Math.max(5000, Number(config.highDemandRetryMs) || 10000);
  const retryMinMs = Math.max(1000, Number(config.retryMinMs) || 5000);
  const retryMaxMs = Math.max(retryMinMs, Number(config.retryMaxMs) || 12000);
  const pageTimeoutMs = Math.max(10000, Number(config.pageTimeoutMs) || 35000);
  const sessionLimitHours = Math.max(0.1, Number(config.sessionLimitHours) || 2);
  const reloadMode = config.reloadMode === "reload" ? "reload" : "goto";
  const rotateProxyEveryPolls = Math.max(0, Math.floor(Number(config.rotateProxyEveryPolls) || 0));
  const rotateOnBlock = Boolean(config.rotateOnBlock);
  const restartBrowserAfterForbidden =
    config.restartBrowserAfterForbidden === undefined
      ? 3
      : Math.max(0, Math.floor(Number(config.restartBrowserAfterForbidden) || 0));

  const modulesToSelect =
    Array.isArray(config.modulesToSelect) && config.modulesToSelect.length > 0
      ? config.modulesToSelect.map((m) => String(m).trim()).filter(Boolean)
      : DEFAULT_MODULES;

  let proxies = [];
  if (config.useCustomProxies) {
    const proxyPath = path.join(baseDir, config.proxyFile || "ip.json");
    try {
      const rawProxies = await fs.readFile(proxyPath, "utf-8");
      const parsedList = JSON.parse(rawProxies);
      if (Array.isArray(parsedList)) {
        proxies = parsedList.map(parseProxyEntry).filter(Boolean);
      }
    } catch {
      logger.warn(`Could not read proxy file (${proxyPath}). Falling back to direct connection.`);
    }

    if (proxies.length === 0) {
      logger.warn("useCustomProxies is true, but ip.json is empty. Running on direct connection.");
    }
  }

  return {
    baseDir,
    configPath,
    browserChannel: config.browserChannel || config.browser || "chrome",
    targetUrl,
    clickKeywords: hasKeywords
      ? config.clickKeywords.map((k) => String(k).trim()).filter(Boolean)
      : [],
    customSelector: hasSelector ? config.customSelector.trim() : "",
    matchText: typeof config.matchText === "string" ? config.matchText.trim() : "",
    dateHint: typeof config.dateHint === "string" ? config.dateHint.trim() : "",
    formatHint: typeof config.formatHint === "string" ? config.formatHint.trim() : "",
    workers,
    maxStandbyReserve,
    pollIntervalMs,
    highDemandRetryMs,
    retryMinMs,
    retryMaxMs,
    pageTimeoutMs,
    sessionLimitHours,
    reloadMode,
    rotateProxyEveryPolls,
    rotateOnBlock,
    restartBrowserAfterForbidden,
    closeOtherBrowsersOnMatch: Boolean(config.closeOtherBrowsersOnMatch),
    autoSelectModules: Boolean(config.autoSelectModules),
    modulesToSelect,
    autoClickProceed: Boolean(config.autoClickProceed),
    headless: Boolean(config.headless),
    useCustomProxies: Boolean(config.useCustomProxies) && proxies.length > 0,
    proxyFile: config.proxyFile || "ip.json",
    proxies,
  };
}
