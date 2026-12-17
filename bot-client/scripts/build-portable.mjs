import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTABLE_DIR = path.join(ROOT, "dist-portable");
const APP_DIR = path.join(PORTABLE_DIR, "app");

async function copyIfNotLocked(src, dest) {
  try {
    await fs.copyFile(src, dest);
  } catch (err) {
    if (err.code === "EBUSY" || err.code === "EPERM") {
      console.warn(`Skipped locked file (${path.basename(dest)}): close running instance to refresh.`);
      return;
    }
    throw err;
  }
}

async function main() {
  await fs.mkdir(APP_DIR, { recursive: true });

  console.log("1/4 Bundling source with esbuild...");
  const { build } = await import("esbuild");
  await build({
    entryPoints: [path.join(ROOT, "src", "index.js")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: path.join(APP_DIR, "bot.cjs"),
    external: ["playwright-core"],
    logOverride: { "empty-import-meta": "silent" },
    minify: true,
  });

  console.log("2/4 Ensuring signed node.exe runtime...");
  await copyIfNotLocked(process.execPath, path.join(PORTABLE_DIR, "node.exe"));

  console.log("3/4 Syncing playwright-core runtime...");
  await fs.cp(
    path.join(ROOT, "node_modules", "playwright-core"),
    path.join(PORTABLE_DIR, "node_modules", "playwright-core"),
    { recursive: true }
  );

  console.log("4/4 Writing launcher and config files...");
  await fs.copyFile(path.join(ROOT, "config.json"), path.join(PORTABLE_DIR, "config.json"));
  await fs.copyFile(path.join(ROOT, "ip.json"), path.join(PORTABLE_DIR, "ip.json"));

  const batContent = [
    "@echo off",
    "cd /d \"%~dp0\"",
    "\"%~dp0node.exe\" \"%~dp0app\\bot.cjs\" %*",
    "if errorlevel 1 pause",
    "",
  ].join("\r\n");

  await fs.writeFile(path.join(PORTABLE_DIR, "Start-BookingAssistant.bat"), batContent, "utf-8");

  console.log(`Done! Portable bundle ready at: ${PORTABLE_DIR}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
