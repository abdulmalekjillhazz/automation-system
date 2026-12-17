import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./logger.js";

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseProxyEntry(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const trimmed = raw.trim();

  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("socks5://")
  ) {
    return { server: trimmed };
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

async function resolveBaseDir(preferredDir) {
  const candidates = [preferredDir, process.cwd(), MODULE_ROOT].filter(Boolean);
  for (const dir of candidates) {
    try {
      await fs.access(path.join(dir, "config.json"));
      return dir;
    } catch {
      // try next candidate
    }
  }
  throw new Error(`config.json not found in ${process.cwd()} or ${MODULE_ROOT}`);
}

export async function loadConfig(preferredDir) {
  const baseDir = await resolveBaseDir(preferredDir);
  const configPath = path.join(baseDir, "config.json");
  const rawConfig = await fs.readFile(configPath, "utf-8");
  const config = JSON.parse(rawConfig);

  if (!config.targetUrl || typeof config.targetUrl !== "string") {
    throw new Error('config.json: "targetUrl" is required.');
  }

  const hasKeywords = Array.isArray(config.clickKeywords) && config.clickKeywords.length > 0;
  const hasSelector =
    typeof config.customSelector === "string" && config.customSelector.trim().length > 0;
  if (!hasKeywords && !hasSelector) {
    throw new Error(
      'config.json: provide at least one item in "clickKeywords" or set "customSelector".'
    );
  }

  const workers = Math.max(1, Math.min(Number(config.workers) || 1, 10));
  const pollIntervalMs = Math.max(3000, Number(config.pollIntervalMs) || 5000);
  const highDemandRetryMs = Math.max(5000, Number(config.highDemandRetryMs) || 10000);
  const pageTimeoutMs = Math.max(10000, Number(config.pageTimeoutMs) || 35000);
  const sessionLimitHours = Math.max(0.1, Number(config.sessionLimitHours) || 2);
  const heartbeatIntervalMs = Math.max(15000, Number(config.heartbeatIntervalMs) || 120000);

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
    browserChannel: config.browserChannel || "chrome",
    targetUrl: config.targetUrl.trim(),
    clickKeywords: hasKeywords
      ? config.clickKeywords.map((k) => String(k).trim()).filter(Boolean)
      : [],
    customSelector: hasSelector ? config.customSelector.trim() : "",
    matchText: typeof config.matchText === "string" ? config.matchText.trim() : "",
    workers,
    pollIntervalMs,
    highDemandRetryMs,
    pageTimeoutMs,
    sessionLimitHours,
    useCustomProxies: Boolean(config.useCustomProxies) && proxies.length > 0,
    proxies,
    requireAccessServer: config.requireAccessServer !== false,
    accessServerUrl: (config.accessServerUrl || "").replace(/\/+$/, ""),
    accessKey: (config.accessKey || "").trim(),
    heartbeatIntervalMs,
  };
}
