const fs = require("node:fs");
const path = require("node:path");

const defaultDir = path.join(
  __dirname,
  "decoded",
  "mapgl-captures-2026-05-06T09-37-32-934Z",
);

const target = process.argv[2] ? path.resolve(process.argv[2]) : defaultDir;

function listFiles(input) {
  const stat = fs.statSync(input);
  if (stat.isFile()) return [input];
  return fs
    .readdirSync(input)
    .filter((name) => name.endsWith(".rofl.bin"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((name) => path.join(input, name));
}

function readHeader(buffer) {
  return {
    magic: buffer.subarray(0, 4).toString("ascii"),
    version: buffer.readUInt32LE(4),
    layerKind: buffer.readUInt32LE(8),
    u16At12: buffer.readUInt16LE(12),
    u16At14: buffer.readUInt16LE(14),
    headHex: buffer.subarray(0, 128).toString("hex"),
  };
}

function printableRuns(buffer, minLength = 4) {
  const runs = [];
  let start = 0;
  let text = "";

  for (let index = 0; index < buffer.length; index += 1) {
    const byte = buffer[index];
    if (byte >= 32 && byte <= 126) {
      if (!text) start = index;
      text += String.fromCharCode(byte);
    } else {
      if (text.length >= minLength) runs.push({ start, text });
      text = "";
    }
  }

  if (text.length >= minLength) runs.push({ start, text });
  return runs;
}

function utf8Runs(buffer, minLength = 3) {
  const text = buffer.toString("utf8");
  const runs = [];
  let current = "";
  let approxStart = 0;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (/[\p{L}\p{N}_ .,'"-]/u.test(char)) {
      if (!current) approxStart = Buffer.byteLength(text.slice(0, index), "utf8");
      current += char;
    } else {
      if (current.trim().length >= minLength) {
        runs.push({ approxStart, text: current.trim() });
      }
      current = "";
    }
  }

  if (current.trim().length >= minLength) runs.push({ approxStart, text: current.trim() });
  return runs;
}

function hexdump(buffer, offset = 0, length = 192) {
  const out = [];
  const end = Math.min(buffer.length, offset + length);
  for (let cursor = offset; cursor < end; cursor += 16) {
    const slice = buffer.subarray(cursor, Math.min(cursor + 16, end));
    const hex = Array.from(slice, (byte) => byte.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(slice, (byte) =>
      byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".",
    ).join("");
    out.push(`${cursor.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }
  return out.join("\n");
}

function byteHistogram(buffer) {
  const counts = new Array(256).fill(0);
  for (const byte of buffer) counts[byte] += 1;
  return counts
    .map((count, byte) => ({ byte, count }))
    .filter((item) => item.count)
    .sort((a, b) => b.count - a.count)
    .slice(0, 16);
}

function commonPrefix(buffers) {
  if (!buffers.length) return Buffer.alloc(0);
  let length = buffers[0].length;
  for (const buffer of buffers.slice(1)) {
    length = Math.min(length, buffer.length);
    let index = 0;
    while (index < length && buffer[index] === buffers[0][index]) index += 1;
    length = index;
  }
  return buffers[0].subarray(0, length);
}

function main() {
  const files = listFiles(target);
  const buffers = files.map((file) => fs.readFileSync(file));

  console.log(`ROFL files: ${files.length}`);
  console.log(`Common prefix bytes: ${commonPrefix(buffers).length}`);
  console.log();

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const buffer = buffers[index];
    const header = readHeader(buffer);
    console.log(`== ${path.basename(file)} ==`);
    console.log(
      `len=${buffer.length} magic=${header.magic} version=${header.version} layerKind=${header.layerKind} u16@12=${header.u16At12} u16@14=${header.u16At14}`,
    );
    console.log("top bytes:", byteHistogram(buffer).map((x) => `${x.byte}:${x.count}`).join(" "));
    console.log("ascii:", printableRuns(buffer).slice(0, 12).map(formatRun).join(" | "));
    console.log("utf8:", utf8Runs(buffer).slice(0, 12).map(formatRun).join(" | "));
    console.log(hexdump(buffer, 0, 160));
    console.log();
  }
}

function formatRun(run) {
  return `${run.start ?? run.approxStart}:${run.text}`;
}

main();
