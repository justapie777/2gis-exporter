#!/usr/bin/env node
/**
 * Останавливает portable/установщик, чистит артефакты сборки в корне репозитория,
 * затем (если не передан --clean-only) запускает electron-builder.
 *
 * Папки: dist, dist-build-*, dist--was-locked-*, __stale_*, win-unpacked, release.
 */

const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.resolve(__dirname, "..");
const argv = process.argv.slice(2);
const cleanOnly = argv.includes("--clean-only");

function sleepSyncMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* busy-wait */
  }
}

function killWindowsCaptureExe() {
  if (process.platform !== "win32") return;
  const images = ["2GIS-Capture.exe", "2GIS Capture.exe"];
  for (let round = 0; round < 2; round++) {
    for (const im of images) {
      spawnSync("taskkill", ["/IM", im, "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    sleepSyncMs(1500);
  }
}

/** Путь для PowerShell в одинарных кавычках (LiteralPath). */
function psSingleQuoted(p) {
  return `'${String(p).replace(/'/g, "''")}'`;
}

function removeViaPowerShell(target) {
  if (process.platform !== "win32") return false;
  const lit = psSingleQuoted(target);
  const cmd = `if (Test-Path -LiteralPath ${lit}) { Remove-Item -LiteralPath ${lit} -Recurse -Force }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
    stdio: "ignore",
    windowsHide: true,
  });
  return r.status === 0 && !fs.existsSync(target);
}

/**
 * Удалить каталог: Node rm → PowerShell → переименовать в __stale_* (часто срабатывает при EBUSY на asar).
 */
function purgeDir(absPath, displayName) {
  if (!fs.existsSync(absPath)) return "absent";

  try {
    fs.rmSync(absPath, { recursive: true, force: true });
    console.log(`[ok] удалено: ${displayName}`);
    return "removed";
  } catch (err) {
    const code = err && err.code;
    if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
      console.warn(`[warn] ${displayName}: ${err.message}`);
    }
  }

  if (removeViaPowerShell(absPath)) {
    console.log(`[ok] удалено (PowerShell): ${displayName}`);
    return "removed";
  }

  const base = path.basename(absPath);
  const junkName = `__stale_${Date.now()}_${base}`.replace(/[/\\?*:"<>|]/g, "_");
  const junkPath = path.join(root, junkName);
  try {
    fs.renameSync(absPath, junkPath);
    console.warn(
      `[warn] не удалось стереть «${displayName}» — переименовано в «${junkName}». Удали вручную, когда отпустит блокировка (Проводник / антивирус).`,
    );
    return "renamed";
  } catch (err2) {
    console.error(`[fail] «${displayName}»: не удалить и не переименовать — ${err2.message}`);
    return "blocked";
  }
}

function isStaleRootBuildDir(name) {
  if (name === "dist") return true;
  if (name === "win-unpacked" || name === "release") return true;
  if (name === "mac" || name === "linux-unpacked") return true;
  if (name.startsWith("mac-")) return true;
  if (name.startsWith("dist-build-")) return true;
  if (name.startsWith("dist--was-locked-")) return true;
  if (name.startsWith("__stale_")) return true;
  return false;
}

function listStaleDirsAtRoot() {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  return entries.filter((e) => e.isDirectory() && isStaleRootBuildDir(e.name)).map((e) => e.name);
}

function cleanDistArtifacts() {
  for (let pass = 0; pass < 2; pass++) {
    const names = listStaleDirsAtRoot();
    for (const name of names) {
      purgeDir(path.join(root, name), name);
    }
    if (pass === 0) sleepSyncMs(800);
  }
}

function printFinalReport() {
  const left = listStaleDirsAtRoot();
  console.log("");
  console.log("========== отчёт по папкам сборки ==========");
  if (left.length === 0) {
    console.log("В корне проекта не осталось dist / dist-build-* / __stale_* / win-unpacked / mac* / release.");
  } else {
    console.log("Остались каталоги (закрой Проводник/Finder внутри них и снова: npm run clean:dist):");
    for (const n of left) {
      console.log(`  - ${path.join(root, n)}`);
    }
  }
  console.log("============================================");
  console.log("");
}

function defaultElectronBuilderArgs() {
  if (process.platform === "darwin") return ["--mac"];
  if (process.platform === "win32") return ["--win", "portable"];
  return ["--linux"];
}

function defaultNpmBuildScript() {
  if (process.platform === "darwin") return "build:mac";
  return "build";
}

function runBuild() {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

  const distPath = path.join(root, "dist");
  const distStillThere = fs.existsSync(distPath);

  if (distStillThere) {
    const outDir = `dist-fresh-${Date.now()}`;
    const cfgPath = path.join(os.tmpdir(), `2gis-capture-eb-out-${Date.now()}.json`);
    const cfg = {
      directories: { output: outDir },
    };
    if (process.platform === "win32") {
      cfg.portable = { artifactName: "2GIS-Capture.exe" };
    }
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf8");
    console.warn(
      `Папка dist занята — собираю в «${outDir}» (см. лог electron-builder для пути к артефакту).`,
    );
    const ebCli = path.join(root, "node_modules", "electron-builder", "cli.js");
    const ebArgs = [...defaultElectronBuilderArgs(), "-c", cfgPath];
    const r = spawnSync(process.execPath, [ebCli, ...ebArgs], {
      cwd: root,
      stdio: "inherit",
      shell: false,
      env: process.env,
    });
    try {
      fs.unlinkSync(cfgPath);
    } catch (_) {
      /* ignore */
    }
    if (r.error) {
      console.error(r.error.message);
      process.exit(1);
    }
    process.exit(r.status ?? 1);
  }

  const buildScript = defaultNpmBuildScript();
  const r = spawnSync(npmCmd, ["run", buildScript], {
    cwd: root,
    stdio: "inherit",
    shell: false,
    env: process.env,
  });
  if (r.error) {
    console.error(r.error.message);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}

killWindowsCaptureExe();
console.log("Чистка старых артефактов сборки в корне проекта...");
cleanDistArtifacts();
printFinalReport();

if (cleanOnly) {
  const left = listStaleDirsAtRoot();
  process.exit(left.length ? 1 : 0);
}

console.log(`Запуск npm run ${defaultNpmBuildScript()}...`);
runBuild();
