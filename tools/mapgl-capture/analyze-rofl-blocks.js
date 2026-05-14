const fs = require("node:fs");
const path = require("node:path");

const decodedDir =
  process.argv[2] ||
  path.join(__dirname, "decoded", "mapgl-captures-2026-05-06T09-37-32-934Z");

function entropy(buffer, start, end) {
  const counts = new Array(256).fill(0);
  const length = Math.max(0, end - start);
  if (!length) return 0;
  for (let index = start; index < end; index += 1) counts[buffer[index]] += 1;
  return counts.reduce((sum, count) => {
    if (!count) return sum;
    const p = count / length;
    return sum - p * Math.log2(p);
  }, 0);
}

function zeroRuns(buffer, minLength = 256) {
  const runs = [];
  let start = -1;
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] === 0) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      if (index - start >= minLength) runs.push([start, index]);
      start = -1;
    }
  }
  if (start >= 0 && buffer.length - start >= minLength) runs.push([start, buffer.length]);
  return runs;
}

function repeatedWindows(buffer, windowSize = 16) {
  const seen = new Map();
  for (let offset = 0; offset + windowSize <= Math.min(buffer.length, 4096); offset += 1) {
    const key = buffer.subarray(offset, offset + windowSize).toString("hex");
    const item = seen.get(key) || { key, offsets: [] };
    item.offsets.push(offset);
    seen.set(key, item);
  }
  return Array.from(seen.values())
    .filter((item) => item.offsets.length >= 3)
    .sort((a, b) => b.offsets.length - a.offsets.length)
    .slice(0, 8);
}

function chunkStats(buffer, chunkSize = 1024) {
  const chunks = [];
  for (let start = 0; start < buffer.length; start += chunkSize) {
    const end = Math.min(buffer.length, start + chunkSize);
    let zeros = 0;
    let high = 0;
    let ascii = 0;
    for (let index = start; index < end; index += 1) {
      const byte = buffer[index];
      if (byte === 0) zeros += 1;
      if (byte >= 128) high += 1;
      if (byte >= 32 && byte <= 126) ascii += 1;
    }
    chunks.push({
      start,
      end,
      entropy: Math.round(entropy(buffer, start, end) * 100) / 100,
      zeroRatio: Math.round((zeros / (end - start)) * 100) / 100,
      highRatio: Math.round((high / (end - start)) * 100) / 100,
      asciiRatio: Math.round((ascii / (end - start)) * 100) / 100,
    });
  }
  return chunks;
}

function topBytePairs(buffer, start, end) {
  const counts = new Map();
  for (let offset = start; offset + 1 < end; offset += 2) {
    const pair = buffer.readUInt16LE(offset);
    counts.set(pair, (counts.get(pair) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([value, count]) => ({ value, signed: value > 32767 ? value - 65536 : value, count }));
}

function main() {
  const files = fs
    .readdirSync(decodedDir)
    .filter((name) => name.endsWith(".rofl.bin"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const report = files.map((name) => {
    const filePath = path.join(decodedDir, name);
    const buffer = fs.readFileSync(filePath);
    const chunks = chunkStats(buffer);
    const nonZeroChunks = chunks.filter((chunk) => chunk.zeroRatio < 0.8);
    return {
      file: name,
      length: buffer.length,
      magic: buffer.subarray(0, 4).toString("ascii"),
      version: buffer.readUInt32LE(4),
      layerKind: buffer.readUInt32LE(8),
      u16At12: buffer.readUInt16LE(12),
      u16At14: buffer.readUInt16LE(14),
      zeroRuns: zeroRuns(buffer),
      repeatedWindows: repeatedWindows(buffer),
      nonZeroRanges: compactRanges(nonZeroChunks.map((chunk) => [chunk.start, chunk.end])),
      interestingChunks: chunks
        .filter((chunk) => chunk.zeroRatio < 0.4 && chunk.entropy > 4.5)
        .slice(0, 24),
      topPairsFirstDenseChunk: nonZeroChunks[1]
        ? topBytePairs(buffer, nonZeroChunks[1].start, nonZeroChunks[1].end)
        : [],
    };
  });

  const outPath = path.join(decodedDir, "rofl-block-analysis.json");
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Block analysis: ${outPath}`);
}

function compactRanges(ranges) {
  const out = [];
  for (const [start, end] of ranges) {
    const previous = out[out.length - 1];
    if (previous && start <= previous[1]) {
      previous[1] = Math.max(previous[1], end);
    } else {
      out.push([start, end]);
    }
  }
  return out;
}

main();
