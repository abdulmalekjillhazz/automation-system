import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_DIR = path.join(ROOT, "build");
const DIST_DIR = path.join(ROOT, "dist");

function runNodeScript(scriptPath, args, cwd = ROOT) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    stdio: "inherit",
    shell: false,
  });
  if (res.status !== 0) {
    throw new Error(`Command failed: node ${scriptPath} ${args.join(" ")} (exit ${res.status})`);
  }
}

async function main() {
  await fs.mkdir(BUILD_DIR, { recursive: true });
  await fs.mkdir(DIST_DIR, { recursive: true });

  console.log("1/3 Bundling source with esbuild...");
  const { build } = await import("esbuild");
  const bundlePath = path.join(BUILD_DIR, "bot.cjs");

  await build({
    entryPoints: [path.join(ROOT, "src", "index.js")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: bundlePath,
    external: ["playwright-core"],
    logOverride: { "empty-import-meta": "silent" },
    minify: true,
  });

  console.log("2/3 Packaging standalone Windows .exe with @yao-pkg/pkg...");
  const pkgBinJs = path.join(ROOT, "node_modules", "@yao-pkg", "pkg", "lib-es5", "bin.js");
  const outExe = path.join(DIST_DIR, "BookingAssistant.exe");

  runNodeScript(pkgBinJs, [
    bundlePath,
    "--config",
    path.join(ROOT, "pkg.json"),
    "--targets",
    "node22-win-x64",
    "--no-bytecode",
    "--public",
    "--output",
    outExe,
  ]);

  console.log("3/3 Copying runtime config files into dist/...");
  await fs.copyFile(path.join(ROOT, "config.json"), path.join(DIST_DIR, "config.json"));
  await fs.copyFile(path.join(ROOT, "ip.json"), path.join(DIST_DIR, "ip.json"));

  console.log(`Done! Standalone build ready at: ${outExe}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
