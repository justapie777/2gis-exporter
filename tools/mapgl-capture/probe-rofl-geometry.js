const fs = require("node:fs");
const path = require("node:path");

const decodedDir =
  process.argv[2] ||
  path.join(__dirname, "decoded", "mapgl-captures-2026-05-06T09-37-32-934Z");

const summaryPath = path.join(decodedDir, "summary.json");
const summary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));

const extent = 8192;

function signed16(buffer, offset) {
  return buffer.readInt16LE(offset);
}

function unsigned16(buffer, offset) {
  return buffer.readUInt16LE(offset);
}

function zigZag(value) {
  return (value >>> 1) ^ -(value & 1);
}

function readVarint(buffer, offset, maxOffset) {
  let result = 0;
  let shift = 0;
  let cursor = offset;
  while (cursor < maxOffset && shift <= 28) {
    const byte = buffer[cursor++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, offset: cursor };
    shift += 7;
  }
  return null;
}

function tileLocalToLonLat(tileX, tileY, zoom, localX, localY) {
  const n = 2 ** zoom;
  const x = (tileX + localX / extent) / n;
  const y = (n - 1 - tileY + localY / extent) / n;
  const lon = x * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * y)));
  const lat = (latRad * 180) / Math.PI;
  return [round(lon), round(lat)];
}

function round(value) {
  return Math.round(value * 1e7) / 1e7;
}

function getTile(vt) {
  const tile = vt.urlParts?.decodedR;
  if (!tile || tile.field1 == null || tile.field2 == null || tile.field3 == null) return null;
  return { x: tile.field1, y: tile.field2, z: tile.field3 };
}

function inRange(value) {
  return value >= -512 && value <= extent + 512;
}

function scorePath(points) {
  if (points.length < 6) return -Infinity;
  let inside = 0;
  let repeated = 0;
  let axisMoves = 0;
  let diagonalMoves = 0;
  let gridAligned = 0;
  let serviceSteps = 0;
  let travel = 0;
  const seen = new Set();

  for (let index = 0; index < points.length; index += 1) {
    const [x, y] = points[index];
    if (x >= 0 && x <= extent && y >= 0 && y <= extent) inside += 1;
    if (nearMultiple(x, 256) || nearMultiple(y, 256)) gridAligned += 1;
    const key = `${Math.round(x / 8)},${Math.round(y / 8)}`;
    if (seen.has(key)) repeated += 1;
    seen.add(key);
    if (index === 0) continue;
    const [px, py] = points[index - 1];
    const dx = Math.abs(x - px);
    const dy = Math.abs(y - py);
    travel += Math.hypot(dx, dy);
    if (isServiceStep(dx) || isServiceStep(dy)) serviceSteps += 1;
    if ((dx < 2 && dy > 2) || (dy < 2 && dx > 2)) axisMoves += 1;
    if (Math.abs(dx - dy) < 4 && dx > 16) diagonalMoves += 1;
  }

  const insideRatio = inside / points.length;
  const uniqueRatio = seen.size / points.length;
  const avgTravel = travel / Math.max(1, points.length - 1);
  const diagonalPenalty = diagonalMoves / Math.max(1, points.length - 1);
  const gridRatio = gridAligned / points.length;
  const serviceStepRatio = serviceSteps / Math.max(1, points.length - 1);

  if (insideRatio < 0.8) return -Infinity;
  if (avgTravel < 1 || avgTravel > 900) return -Infinity;
  if (gridRatio > 0.55) return -Infinity;
  if (serviceStepRatio > 0.5) return -Infinity;

  return (
    points.length * 1.2 +
    insideRatio * 80 +
    uniqueRatio * 40 +
    axisMoves * 0.4 -
    repeated * 2 -
    diagonalPenalty * 120 -
    gridRatio * 90 -
    serviceStepRatio * 90
  );
}

function nearMultiple(value, divisor) {
  const mod = Math.abs(value) % divisor;
  return mod <= 3 || divisor - mod <= 3;
}

function isServiceStep(value) {
  return value <= 2 || nearMultiple(value, 256) || nearMultiple(value, 512);
}

function extractInt16Delta(buffer, start, end, stride = 4) {
  const paths = [];
  for (let offset = start; offset + 64 < end; offset += 2) {
    let x = unsigned16(buffer, offset);
    let y = unsigned16(buffer, offset + 2);
    if (!inRange(x) || !inRange(y)) continue;
    const points = [[x, y]];
    let cursor = offset + stride;
    while (cursor + 3 < end && points.length < 160) {
      const dx = signed16(buffer, cursor);
      const dy = signed16(buffer, cursor + 2);
      if (Math.abs(dx) > 2048 || Math.abs(dy) > 2048) break;
      x += dx;
      y += dy;
      if (!inRange(x) || !inRange(y)) break;
      points.push([x, y]);
      cursor += stride;
    }
    const score = scorePath(points);
    if (Number.isFinite(score)) paths.push({ codec: "int16-delta", offset, score, points });
  }
  return paths;
}

function extractInt16Absolute(buffer, start, end) {
  const paths = [];
  for (let offset = start; offset + 48 < end; offset += 2) {
    const points = [];
    let cursor = offset;
    while (cursor + 3 < end && points.length < 160) {
      const x = unsigned16(buffer, cursor);
      const y = unsigned16(buffer, cursor + 2);
      if (x > extent || y > extent) break;
      points.push([x, y]);
      cursor += 4;
    }
    const score = scorePath(points);
    if (Number.isFinite(score)) paths.push({ codec: "uint16-absolute", offset, score, points });
  }
  return paths;
}

function extractVarintDelta(buffer, start, end) {
  const paths = [];
  for (let offset = start; offset + 32 < end; offset += 1) {
    const firstX = readVarint(buffer, offset, end);
    if (!firstX) continue;
    const firstY = readVarint(buffer, firstX.offset, end);
    if (!firstY) continue;
    let x = zigZag(firstX.value);
    let y = zigZag(firstY.value);
    if (!inRange(x) || !inRange(y)) continue;

    const points = [[x, y]];
    let cursor = firstY.offset;
    while (cursor < end && points.length < 160) {
      const vx = readVarint(buffer, cursor, end);
      if (!vx) break;
      const vy = readVarint(buffer, vx.offset, end);
      if (!vy) break;
      const dx = zigZag(vx.value);
      const dy = zigZag(vy.value);
      if (Math.abs(dx) > 2048 || Math.abs(dy) > 2048) break;
      x += dx;
      y += dy;
      if (!inRange(x) || !inRange(y)) break;
      points.push([x, y]);
      cursor = vy.offset;
    }

    const score = scorePath(points);
    if (Number.isFinite(score)) paths.push({ codec: "zigzag-varint-delta", offset, score, points });
  }
  return paths;
}

function suppressOverlaps(paths) {
  const selected = [];
  const occupied = [];
  for (const pathCandidate of paths.sort((a, b) => b.score - a.score)) {
    const byteStart = pathCandidate.offset;
    const byteEnd = pathCandidate.offset + pathCandidate.points.length * 4;
    const overlaps = occupied.some(([start, end]) => byteStart < end && byteEnd > start);
    if (overlaps) continue;
    selected.push(pathCandidate);
    occupied.push([byteStart, byteEnd]);
    if (selected.length >= 160) break;
  }
  return selected;
}

function lineFeature(tile, vt, layer, candidate) {
  return {
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: candidate.points.map(([x, y]) => tileLocalToLonLat(tile.x, tile.y, tile.z, x, y)),
    },
    properties: {
      capture_id: vt.id,
      tile_x: tile.x,
      tile_y: tile.y,
      tile_z: tile.z,
      layer_index: layer.index,
      layer_kind: layer.rofl?.uint32At8,
      layer_code: layer.layerCode,
      scale_or_zoom: layer.scaleOrZoom,
      codec: candidate.codec,
      byte_offset: candidate.offset,
      point_count: candidate.points.length,
      score: Math.round(candidate.score * 10) / 10,
      confidence: "experimental-strict",
    },
  };
}

function main() {
  const features = [];
  const report = [];

  for (const vt of summary.vt) {
    const tile = getTile(vt);
    if (!tile || tile.z < 14) continue;

    for (const layer of vt.layers) {
      if (!layer.roflFile) continue;
      const filePath = path.join(decodedDir, layer.roflFile);
      const buffer = fs.readFileSync(filePath);
      const scanStart = 16;
      const scanEnd = buffer.length;
      const candidates = [
        ...extractVarintDelta(buffer, scanStart, scanEnd),
        ...extractInt16Delta(buffer, scanStart, scanEnd),
        ...extractInt16Absolute(buffer, scanStart, scanEnd),
      ];
      const selected = suppressOverlaps(candidates)
        .filter((candidate) => candidate.score >= 95)
        .slice(0, 40);

      for (const candidate of selected) {
        features.push(lineFeature(tile, vt, layer, candidate));
      }

      report.push({
        captureId: vt.id,
        layerIndex: layer.index,
        layerKind: layer.rofl?.uint32At8,
        layerCode: layer.layerCode,
        scaleOrZoom: layer.scaleOrZoom,
        byteLength: buffer.length,
        rawCandidateCount: candidates.length,
        selectedCount: selected.length,
        top: selected.slice(0, 8).map((candidate) => ({
          codec: candidate.codec,
          offset: candidate.offset,
          points: candidate.points.length,
          score: Math.round(candidate.score * 10) / 10,
          firstPoints: candidate.points.slice(0, 4),
        })),
      });
    }
  }

  const geojson = { type: "FeatureCollection", features };
  fs.writeFileSync(
    path.join(decodedDir, "rofl-strict-line-candidates.geojson"),
    `${JSON.stringify(geojson, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(decodedDir, "rofl-geometry-probe-report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  console.log(`Strict line candidates: ${features.length}`);
  console.log(`Report: ${path.join(decodedDir, "rofl-geometry-probe-report.json")}`);
}

main();
