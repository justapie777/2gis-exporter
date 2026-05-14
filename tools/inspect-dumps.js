#!/usr/bin/env node
/**
 * Inspect tile-raw-dumps session folders (requests.ndjson + *.bin).
 * Usage:
 *   node tools/inspect-dumps.js <path-to-session-folder>
 *   node tools/inspect-dumps.js              # latest session-* under userData
 *   node tools/inspect-dumps.js --latest
 * Env TILE_RAW_DUMPS_ROOT: optional base (.../tile-raw-dumps) prepended to search.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");

const ROFL_U32_LE = 0x4c464f52;

function usage(exitCode) {
  console.error(`Usage:
  node tools/inspect-dumps.js              (latest session-*)
  node tools/inspect-dumps.js <session-dir>
  node tools/inspect-dumps.js --latest

Optional env: TILE_RAW_DUMPS_ROOT = parent of session-* (default: probe userData paths).`);
  process.exit(exitCode ?? 1);
}

function candidateDumpRoots() {
  const out = [];
  if (process.env.TILE_RAW_DUMPS_ROOT) {
    out.push(path.resolve(process.env.TILE_RAW_DUMPS_ROOT));
  }
  const h = os.homedir();
  if (process.platform === "win32") {
    const roaming = process.env.APPDATA || path.join(h, "AppData", "Roaming");
    out.push(path.join(roaming, "2GIS Capture", "tile-raw-dumps"));
    out.push(path.join(roaming, "2gis-capture", "tile-raw-dumps"));
    out.push(path.join(roaming, "mapgl-capture-app", "tile-raw-dumps"));
  } else if (process.platform === "darwin") {
    out.push(path.join(h, "Library", "Application Support", "2GIS Capture", "tile-raw-dumps"));
  } else {
    out.push(path.join(h, ".config", "2GIS Capture", "tile-raw-dumps"));
  }
  return [...new Set(out)];
}

function findLatestSessionDir() {
  let bestPath = null;
  let bestMtime = 0;
  for (const root of candidateDumpRoots()) {
    if (!fs.existsSync(root)) continue;
    const names = fs.readdirSync(root, { withFileTypes: true });
    for (const ent of names) {
      if (!ent.isDirectory() || !ent.name.startsWith("session-")) continue;
      const full = path.join(root, ent.name);
      const st = fs.statSync(full);
      if (st.mtimeMs >= bestMtime) {
        bestMtime = st.mtimeMs;
        bestPath = full;
      }
    }
  }
  return bestPath;
}

function hexHead(buf, n) {
  const slice = buf.subarray(0, Math.min(n, buf.length));
  return Buffer.from(slice).toString("hex");
}

function isMostlyPrintable(buf, max) {
  const n = Math.min(buf.length, max);
  if (n === 0) return false;
  let printable = 0;
  for (let i = 0; i < n; i++) {
    const b = buf[i];
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)) printable++;
  }
  return printable / n > 0.92;
}

function sniffBody(buf) {
  if (buf.length === 0) return "empty";
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return "gzip";
  if (
    buf.length >= 2 &&
    buf[0] === 0x78 &&
    (buf[1] === 0x01 || buf[1] === 0x5e || buf[1] === 0x9c || buf[1] === 0xda)
  ) {
    return "zlib";
  }
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) return "png";
  if (
    buf.length >= 12 &&
    buf.slice(0, 4).toString("ascii") === "RIFF" &&
    buf.slice(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  if (buf.length >= 4 && buf.slice(0, 4).toString("ascii") === "RIFF") return "riff";
  if (buf.length >= 4 && buf.readUInt32LE(0) === ROFL_U32_LE) return "rofl";
  if (buf.length >= 4 && buf[0] === 0x4e && buf[1] === 0x49 && buf[2] === 0x54 && buf[3] === 0x01) {
    return "nit-dem";
  }
  const t = buf.slice(0, Math.min(4096, buf.length)).toString("utf8").trimStart();
  if (t.startsWith("{") || t.startsWith("[")) return "json-text";
  if (isMostlyPrintable(buf, 256)) return "text-like";
  if (buf.length >= 4) {
    const b0 = buf[0];
    if (b0 < 0x08 && buf[1] !== 0x1f) return "protobuf-like";
  }
  return "unknown-binary";
}

function readNdjson(sessionDir) {
  const ndPath = path.join(sessionDir, "requests.ndjson");
  if (!fs.existsSync(ndPath)) {
    throw new Error(`Missing ${ndPath}`);
  }
  const text = fs.readFileSync(ndPath, "utf8");
  const rows = [];
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    try {
      rows.push(JSON.parse(s));
    } catch (_) {
      rows.push({ _parseError: true, _raw: s.slice(0, 200) });
    }
  }
  return rows;
}

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

function printMap(title, map) {
  console.log(`\n=== ${title} ===`);
  const entries = [...map.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  const w = Math.max(8, ...entries.map(([k]) => String(k).length));
  for (const [k, v] of entries) {
    console.log(`${String(k).padEnd(w, " ")}  ${v}`);
  }
}

function resolveSessionArg(argv) {
  const args = argv.slice(2);
  if (args.length === 0 || args[0] === "--latest") {
    const d = findLatestSessionDir();
    if (!d) {
      throw new Error(
        "No session-* found under TILE_RAW_DUMPS_ROOT or default userData paths. Pass explicit <session-dir>.",
      );
    }
    return d;
  }
  if (args[0] === "--help" || args[0] === "-h") usage(0);
  const p = path.resolve(args[0]);
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) {
    throw new Error(`Not a directory: ${p}`);
  }
  return p;
}

function main() {
  const sessionDir = resolveSessionArg(process.argv);
  console.log(`Session: ${sessionDir}`);

  const rows = readNdjson(sessionDir);

  const byKind = new Map();
  const byCt = new Map();
  const byStatus = new Map();
  const byKindSniff = new Map();
  const byEnc = new Map();

  const enriched = [];

  for (const row of rows) {
    if (row._parseError) continue;
    const kind = row.kind != null ? String(row.kind) : "(missing)";
    const ct = row.contentType != null ? String(row.contentType) : "(missing)";
    const st = row.status != null ? String(row.status) : "(missing)";
    const enc = row.contentEncoding != null ? String(row.contentEncoding) : "(not-in-log)";
    bump(byKind, kind);
    bump(byCt, ct);
    bump(byStatus, st);
    bump(byEnc, enc);

    const binName = row.dumpBin || (row.id != null ? `${String(row.id).padStart(8, "0")}-${kind}.bin` : null);
    let sniff = "(no-bin)";
    let size = 0;
    let head = "";
    if (binName) {
      const binPath = path.join(sessionDir, binName);
      if (fs.existsSync(binPath)) {
        const buf = fs.readFileSync(binPath);
        size = buf.length;
        head = hexHead(buf, 16);
        sniff = sniffBody(buf);
      } else {
        sniff = "(missing-file)";
      }
    }
    bump(byKindSniff, `${kind} | ${sniff}`);
    enriched.push({
      ...row,
      _sniff: sniff,
      _head16: head,
      _size: typeof row.byteLength === "number" ? row.byteLength : size,
      _binPath: binName ? path.join(sessionDir, binName) : null,
    });
  }

  printMap("Count by kind", byKind);
  printMap("Count by contentType", byCt);
  printMap("Count by HTTP status", byStatus);
  printMap("Count by kind | body sniff", byKindSniff);
  printMap("Count by contentEncoding (field in ndjson)", byEnc);

  const triple = new Map();
  for (const row of rows) {
    if (row._parseError) continue;
    const k = row.kind != null ? String(row.kind) : "(missing)";
    const c = row.contentType != null ? String(row.contentType) : "(missing)";
    const s = row.status != null ? String(row.status) : "(missing)";
    bump(triple, `${k} | ${c} | ${s}`);
  }
  printMap("Count by kind | contentType | status", triple);

  const bySize = enriched
    .filter((r) => typeof r._size === "number")
    .sort((a, b) => (b._size || 0) - (a._size || 0))
    .slice(0, 20);

  console.log("\n=== Top 20 by byteLength (from ndjson) ===");
  for (const r of bySize) {
    const url = r.url ? String(r.url).slice(0, 100) : "";
    const head = r._head16 ? r._head16.padEnd(32, " ") : "".padEnd(32, " ");
    console.log(
      `${String(r._size).padStart(10, " ")}  ${String(r.kind).padEnd(10, " ")}  ${String(r._sniff).padEnd(18, " ")}  ${head}  ${r.dumpBin || ""}  ${url}`,
    );
  }

  console.log("\n=== URLs (vt) ===");
  const vtUrls = new Set();
  for (const r of enriched) {
    if (r.kind === "vt" && r.url) vtUrls.add(String(r.url));
  }
  [...vtUrls].sort().forEach((u) => console.log(u));

  console.log("\n=== URLs (tile_xhr) ===");
  const txUrls = new Set();
  for (const r of enriched) {
    if (r.kind === "tile_xhr" && r.url) txUrls.add(String(r.url));
  }
  [...txUrls].sort().forEach((u) => console.log(u));

  console.log("\n=== First 16 bytes (hex) sample (first 15 .bin files) ===");
  const bins = fs
    .readdirSync(sessionDir)
    .filter((f) => f.endsWith(".bin"))
    .slice(0, 15);
  for (const f of bins) {
    const buf = fs.readFileSync(path.join(sessionDir, f));
    console.log(`${f}  ${hexHead(buf, 16)}  (${sniffBody(buf)})`);
  }
}

try {
  main();
} catch (e) {
  console.error(e.message || String(e));
  process.exit(1);
}
