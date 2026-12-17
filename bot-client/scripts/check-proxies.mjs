import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { loadConfig, parseProxyEntry } from "../src/config.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function testProxy(proxy, targetUrl, index, total) {
  const launchArgs = ["--disable-blink-features=AutomationControlled"];
  const host = new URL(targetUrl).hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1") {
    launchArgs.push("--proxy-bypass-list=<-loopback>");
  }

  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      channel: "chrome",
      proxy,
      args: launchArgs,
    });
    const page = await browser.newPage();

    let exitIp = "unknown";
    if (host !== "localhost" && host !== "127.0.0.1") {
      try {
        await page.goto("https://api.ipify.org?format=json", {
          waitUntil: "domcontentloaded",
          timeout: 15000,
        });
        const body = await page.locator("body").innerText();
        exitIp = JSON.parse(body).ip || body.trim();
      } catch {
        exitIp = "ipify-unreachable";
      }
    } else {
      exitIp = "localhost-test";
    }

    const resp = await page.goto(targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: 25000,
    });
    const status = resp ? resp.status() : 0;
    const ok = status >= 200 && status < 400;
    console.log(
      `[${index}/${total}] ${ok ? "OK" : "BLOCKED"} | Proxy: ${proxy.server} | Exit IP: ${exitIp} | ${targetUrl} -> HTTP ${status}`
    );
    return ok;
  } catch (err) {
    console.log(
      `[${index}/${total}] FAIL | Proxy: ${proxy.server} | Error: ${err.message.split("\n")[0]}`
    );
    return false;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function main() {
  const config = await loadConfig();
  const proxyFile = path.join(config.baseDir, config.proxyFile || "ip.json");
  const raw = await fs.readFile(proxyFile, "utf-8");
  const list = JSON.parse(raw);

  if (!Array.isArray(list) || list.length === 0) {
    console.log(`ip.json (${proxyFile}) is empty. Add proxies like ["ip:port:user:pass"] and retry.`);
    process.exit(1);
  }

  const parsed = list.map(parseProxyEntry).filter(Boolean);
  console.log(`Testing ${parsed.length} proxy(ies) against ${config.targetUrl}...`);

  let passed = 0;
  for (let i = 0; i < parsed.length; i++) {
    const ok = await testProxy(parsed[i], config.targetUrl, i + 1, parsed.length);
    if (ok) passed += 1;
  }

  console.log(`Summary: ${passed}/${parsed.length} proxy(ies) passed.`);
  process.exit(passed > 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
