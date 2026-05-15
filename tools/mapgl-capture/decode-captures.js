const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const captureDir = path.join(__dirname, "captures");
const decodedRoot = path.join(__dirname, "decoded");

function findLatestCapture() {
  const files = fs
    .readdirSync(captureDir)
    .filter((name) => /^mapgl-captures-.*\.json$/.test(name))
    .map((name) => path.join(captureDir, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (!files.length) {
    throw new Error(`No captures found in ${captureDir}`);
  }
  return files[0];
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function sanitizeUrl(rawUrl) {
  const url = new URL(rawUrl);
  if (url.searchParams.has("key")) {
    url.searchParams.set("key", "<redacted>");
  }
  if (url.searchParams.has("s")) {
    url.searchParams.set("s", "<redacted>");
  }
  return url.toString();
}

function parseTileUrl(rawUrl) {
  const url = new URL(rawUrl);
  const r = url.searchParams.get("r");
  return {
    host: url.host,
    path: url.pathname,
    ts: url.searchParams.get("ts"),
    x: numberOrNull(url.searchParams.get("x")),
    y: numberOrNull(url.searchParams.get("y")),
    z: numberOrNull(url.searchParams.get("z")),
    lang: url.searchParams.get("lang"),
    r,
    decodedR: r ? decodeRParam(r) : null,
  };
}

function metatileTokenHex(rawUrl) {
  const url = new URL(rawUrl);
  const match = url.pathname.match(/\/metafiles\/(.+)\/metatile\.json$/);
  if (!match) return null;
  try {
    return Buffer.from(decodeURIComponent(match[1]), "base64").toString("hex");
  } catch {
    return null;
  }
}

function decodeRParam(value) {
  try {
    const top = readProtobufFields(Buffer.from(value, "base64"));
    const tile = top.find((field) => field.fieldNumber === 1 && field.bytes);
    if (!tile) return null;
    const fields = readProtobufFields(tile.bytes);
    return {
      field1: fieldValue(fields, 1),
      field2: fieldValue(fields, 2),
      field3: fieldValue(fields, 3),
    };
  } catch {
    return null;
  }
}

function numberOrNull(value) {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Electron IPC uses `data`; in-page capture uses `bodyBase64`. */
function captureBodyBase64(capture) {
  if (!capture || typeof capture !== "object") return "";
  return capture.bodyBase64 || capture.data || "";
}

function captureBodyBuffer(capture) {
  return Buffer.from(captureBodyBase64(capture), "base64");
}

function decodePossiblyCompressedBody(buffer) {
  if (!buffer || !buffer.length) {
    return { body: buffer || Buffer.alloc(0), encoding: "empty" };
  }
  const variants = [
    ["identity", () => buffer],
    ["br", () => zlib.brotliDecompressSync(buffer)],
    ["gzip", () => zlib.gunzipSync(buffer)],
    ["deflate", () => zlib.inflateSync(buffer)],
    ["deflateRaw", () => zlib.inflateRawSync(buffer)],
  ];
  for (const [encoding, decode] of variants) {
    try {
      const body = decode();
      const first = firstNonWhitespaceByte(body);
      if (first === 0x7b || first === 0x5b) {
        return { body, encoding };
      }
    } catch {
      /* try next */
    }
  }
  return { body: buffer, encoding: "binary" };
}

function decompressedBodyVariants(buffer) {
  const variants = [["identity", buffer]];
  const decoders = [
    ["br", () => zlib.brotliDecompressSync(buffer)],
    ["gzip", () => zlib.gunzipSync(buffer)],
    ["deflate", () => zlib.inflateSync(buffer)],
    ["deflateRaw", () => zlib.inflateRawSync(buffer)],
  ];
  for (const [encoding, decode] of decoders) {
    try {
      variants.push([encoding, decode()]);
    } catch {
      /* unavailable variant */
    }
  }
  return variants;
}

function firstNonWhitespaceByte(buffer) {
  for (const byte of buffer) {
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
      return byte;
    }
  }
  return null;
}

function readVarint(buffer, offset) {
  let result = 0n;
  let shift = 0n;
  let cursor = offset;

  while (cursor < buffer.length) {
    const byte = buffer[cursor++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: Number(result), offset: cursor };
    }
    shift += 7n;
  }

  throw new Error(`Unexpected EOF while reading varint at ${offset}`);
}

function readFixed32(buffer, offset) {
  return { value: buffer.readUInt32LE(offset), offset: offset + 4 };
}

function readFixed64(buffer, offset) {
  return {
    value: `0x${buffer.subarray(offset, offset + 8).toString("hex")}`,
    offset: offset + 8,
  };
}

function readProtobufFields(buffer) {
  const fields = [];
  let offset = 0;

  while (offset < buffer.length) {
    const key = readVarint(buffer, offset);
    offset = key.offset;
    const fieldNumber = key.value >> 3;
    const wireType = key.value & 7;

    if (wireType === 0) {
      const value = readVarint(buffer, offset);
      offset = value.offset;
      fields.push({ fieldNumber, wireType, value: value.value });
    } else if (wireType === 1) {
      const value = readFixed64(buffer, offset);
      offset = value.offset;
      fields.push({ fieldNumber, wireType, value: value.value });
    } else if (wireType === 2) {
      const length = readVarint(buffer, offset);
      const start = length.offset;
      const end = start + length.value;
      if (end > buffer.length) {
        throw new Error(`Length-delimited field overruns buffer at ${offset}`);
      }
      const bytes = buffer.subarray(start, end);
      offset = end;
      fields.push({
        fieldNumber,
        wireType,
        length: length.value,
        start,
        bytes,
        headHex: bytes.subarray(0, 16).toString("hex"),
        headText: bytes.subarray(0, 16).toString("latin1"),
      });
    } else if (wireType === 5) {
      const value = readFixed32(buffer, offset);
      offset = value.offset;
      fields.push({ fieldNumber, wireType, value: value.value });
    } else {
      throw new Error(`Unsupported protobuf wire type ${wireType} at ${offset}`);
    }
  }

  return fields;
}

function fieldValue(fields, fieldNumber) {
  return fields.find((field) => field.fieldNumber === fieldNumber)?.value ?? null;
}

function fieldBytes(fields, fieldNumber) {
  return fields.find((field) => field.fieldNumber === fieldNumber)?.bytes ?? null;
}

function roflInfo(buffer) {
  if (!buffer || buffer.length < 12) return null;
  const stringPools = extractStringPools(buffer);
  return {
    magic: buffer.subarray(0, 4).toString("ascii"),
    uint32At4: buffer.readUInt32LE(4),
    uint32At8: buffer.readUInt32LE(8),
    byteLength: buffer.length,
    headHex: buffer.subarray(0, 32).toString("hex"),
    stringPoolCount: stringPools.length,
    stringCount: stringPools.reduce((sum, pool) => sum + pool.strings.length, 0),
    stringPools: stringPools.map((pool) => ({
      lengthTableOffset: pool.lengthTableOffset,
      stringDataOffset: pool.stringDataOffset,
      stringCount: pool.strings.length,
      sample: pool.strings.slice(0, 16),
    })),
  };
}

function extractStringPools(buffer) {
  const candidates = [];
  const runs = findUtf8StringRuns(buffer);

  for (const run of runs) {
    for (let count = 2; count <= 256; count += 1) {
      const offset = run.start - count;
      if (offset < 12) continue;
      const lengths = Array.from(buffer.subarray(offset, run.start));
      if (lengths.some((length) => length < 2 || length > 96)) continue;

      const totalLength = lengths.reduce((sum, length) => sum + length, 0);
      const dataStart = run.start;
      const dataEnd = dataStart + totalLength;
      if (dataEnd > buffer.length) continue;

      let cursor = dataStart;
      const strings = [];
      let ok = true;

      for (const length of lengths) {
        const text = buffer.subarray(cursor, cursor + length).toString("utf8");
        cursor += length;
        if (!isLikelyStringSegment(text)) {
          ok = false;
          break;
        }
        strings.push(text);
      }

      if (!ok) continue;

      const letterCount = strings.join("").replace(/[^\p{L}]/gu, "").length;
      if (letterCount < 8) continue;

      candidates.push({
        lengthTableOffset: offset,
        stringDataOffset: dataStart,
        endOffset: dataEnd,
        lengths,
        strings,
        score: strings.length * 8 + letterCount,
      });
    }
  }

  return selectNonOverlappingPools(candidates);
}

function findUtf8StringRuns(buffer) {
  const runs = [];

  for (let offset = 12; offset < buffer.length; offset += 1) {
    const byte = buffer[offset];
    const asciiLetter = (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
    const cyrillicLead = byte === 0xd0 || byte === 0xd1;
    if (!asciiLetter && !cyrillicLead) continue;

    let end = offset;
    while (end < buffer.length) {
      const current = buffer[end];
      const likelyTextByte =
        current === 0x20 ||
        current === 0x2c ||
        current === 0x2d ||
        current === 0x2e ||
        current === 0x27 ||
        current === 0x22 ||
        current === 0x28 ||
        current === 0x29 ||
        current === 0x2f ||
        current === 0x3a ||
        current === 0x26 ||
        current === 0xe2 ||
        (current >= 48 && current <= 57) ||
        (current >= 65 && current <= 90) ||
        (current >= 97 && current <= 122) ||
        current === 0xd0 ||
        current === 0xd1 ||
        (current >= 0x80 && current <= 0xbf);
      if (!likelyTextByte) break;
      end += 1;
    }

    if (end - offset >= 8) {
      const text = buffer.subarray(offset, end).toString("utf8");
      if (!text.includes("\ufffd") && /[\p{L}]/u.test(text)) {
        runs.push({ start: offset, end, text });
      }
      offset = end;
    }
  }

  return runs;
}

function isLikelyStringSegment(text) {
  if (!text || text.includes("\u0000") || text.includes("\ufffd")) return false;
  return /^[\p{L}\p{N}\p{M}\s.,'"()№/+&:-]+$/u.test(text);
}

function selectNonOverlappingPools(candidates) {
  const selected = [];
  const sorted = candidates.sort((a, b) => b.score - a.score);

  for (const candidate of sorted) {
    const overlaps = selected.some(
      (pool) =>
        candidate.lengthTableOffset < pool.endOffset &&
        candidate.endOffset > pool.lengthTableOffset,
    );
    if (!overlaps) selected.push(candidate);
  }

  return selected.sort((a, b) => a.lengthTableOffset - b.lengthTableOffset);
}

function decodeVtCapture(capture, outDir) {
  const rawBody = captureBodyBuffer(capture);
  let body = rawBody;
  let encoding = "identity";
  let topFields = null;
  let lastError = null;
  for (const [candidateEncoding, candidateBody] of decompressedBodyVariants(rawBody)) {
    try {
      const candidateFields = readProtobufFields(candidateBody);
      const candidateTileMessage = candidateFields.find((field) => field.fieldNumber === 1 && field.bytes);
      if (!candidateTileMessage) continue;
      body = candidateBody;
      encoding = candidateEncoding;
      topFields = candidateFields;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!topFields) {
    const rawFile = `capture-${capture.id}.vt-unsupported.bin`;
    fs.writeFileSync(path.join(outDir, rawFile), rawBody);
    return {
      id: capture.id,
      kind: "vt",
      status: capture.status,
      byteLength: rawBody.length,
      decodedByteLength: 0,
      contentEncoding: "unsupported",
      unsupported: true,
      error: lastError ? lastError.message : `VT capture ${capture.id} could not be decoded`,
      url: sanitizeUrl(capture.url),
      urlParts: parseTileUrl(capture.url),
      rawFile,
      envelope: {
        topFields: [],
        tile: {
          layerCount: 0,
        },
      },
      layers: [],
    };
  }
  const tileMessage = topFields.find((field) => field.fieldNumber === 1 && field.bytes);
  if (!tileMessage) {
    throw new Error(`VT capture ${capture.id} has no field 1 tile message`);
  }

  const tileFields = readProtobufFields(tileMessage.bytes);
  const layerFields = tileFields.filter((field) => field.fieldNumber === 4 && field.bytes);

  const layers = layerFields.map((field, index) => {
    const layerFields = readProtobufFields(field.bytes);
    const rofl = fieldBytes(layerFields, 3);
    const fileName = `capture-${capture.id}-layer-${index + 1}.rofl.bin`;
    if (rofl) {
      fs.writeFileSync(path.join(outDir, fileName), rofl);
      const pools = extractStringPools(rofl);
      if (pools.length) {
        fs.writeFileSync(
          path.join(outDir, fileName.replace(/\.bin$/, ".strings.json")),
          `${JSON.stringify(pools, null, 2)}\n`,
        );
      }
    }
    const geometryCandidates = rofl
      ? extractGeometryCandidates(rofl, parseTileUrl(capture.url).decodedR)
      : [];

    return {
      index: index + 1,
      protobufLength: field.length,
      layerCode: fieldValue(layerFields, 1),
      tokenHex: fieldBytes(layerFields, 2)?.toString("hex") ?? null,
      scaleOrZoom: fieldValue(layerFields, 4),
      group: fieldBytes(layerFields, 5)?.toString("utf8") ?? null,
      roflFile: rofl ? fileName : null,
      rofl: roflInfo(rofl),
      geometryCandidateCount: geometryCandidates.length,
      geometryCandidatesSample: geometryCandidates.slice(0, 24),
    };
  });

  return {
    id: capture.id,
    kind: "vt",
    status: capture.status,
    byteLength: rawBody.length,
    decodedByteLength: body.length,
    contentEncoding: encoding,
    url: sanitizeUrl(capture.url),
    urlParts: parseTileUrl(capture.url),
    envelope: {
      topFields: topFields.map(stripBytes),
      tile: {
        field1: fieldValue(tileFields, 1),
        field2: fieldValue(tileFields, 2),
        field3: fieldValue(tileFields, 3),
        layerCount: layers.length,
      },
    },
    layers,
  };
}

function extractGeometryCandidates(buffer, tile, extent = 8192) {
  if (!tile || tile.field1 == null || tile.field2 == null || tile.field3 == null) return [];

  const pools = extractStringPools(buffer);
  const afterStringPools = pools.length ? Math.max(...pools.map((pool) => pool.endOffset)) : 16;
  return extractCoordinatePairs(buffer, tile, afterStringPools, { extent, limit: 2000 });
}

function extractCoordinatePairs(buffer, tile, startOffset, options = {}) {
  const extent = options.extent || 8192;
  const limit = options.limit || 2000;
  const scanEnd = Math.min(
    buffer.length,
    startOffset + (options.scanBytes || buffer.length - startOffset),
  );
  const candidates = [];

  for (let offset = startOffset; offset + 3 < scanEnd; offset += 2) {
    const localX = buffer.readUInt16LE(offset);
    const localY = buffer.readUInt16LE(offset + 2);
    if (localX > extent || localY > extent) continue;

    const previous = candidates[candidates.length - 1];
    if (previous && Math.abs(previous.byteOffset - offset) <= 4) {
      // Keep dense coordinate-looking streams compact; every second aligned pair is enough for now.
      if (candidates.length % 2) continue;
    }

    const lonLat = tileLocalToLonLat(tile.field1, tile.field2, tile.field3, localX, localY, extent);
    candidates.push({
      byteOffset: offset,
      localX,
      localY,
      lon: roundCoord(lonLat[0]),
      lat: roundCoord(lonLat[1]),
    });
    if (candidates.length >= limit) break;
  }

  return candidates;
}

function tileLocalToLonLat(tileX, tileY, zoom, localX, localY, extent = 8192) {
  const n = 2 ** zoom;
  const x = (tileX + localX / extent) / n;
  // 2GIS tile URLs use flipped/TMS Y; convert it back to WebMercator Y.
  const y = (n - 1 - tileY + localY / extent) / n;
  const lon = x * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * y)));
  const lat = (latRad * 180) / Math.PI;
  return [lon, lat];
}

function roundCoord(value) {
  return Math.round(value * 1e7) / 1e7;
}

function stripBytes(field) {
  const { bytes, ...rest } = field;
  return rest;
}

function decodeAldCapture(capture, outDir) {
  const rawBody = captureBodyBuffer(capture);
  const decoded = decodePossiblyCompressedBody(rawBody);
  const body = decoded.body;
  const text = body.toString("utf8");
  const urlParts = parseTileUrl(capture.url);

  if (!rawBody.length || capture.status === 204) {
    return {
      id: capture.id,
      kind: "ald",
      status: capture.status,
      byteLength: rawBody.length,
      url: sanitizeUrl(capture.url),
      urlParts,
      empty: true,
      featureCount: 0,
    };
  }

  if (decoded.encoding === "binary") {
    const fileName = `capture-${capture.id}.ald.bin`;
    fs.writeFileSync(path.join(outDir, fileName), rawBody);
    return {
      id: capture.id,
      kind: "ald",
      status: capture.status,
      byteLength: rawBody.length,
      url: sanitizeUrl(capture.url),
      urlParts,
      decodedFile: fileName,
      binary: true,
      headHex: rawBody.subarray(0, 24).toString("hex"),
      featureCount: 0,
    };
  }

  const json = JSON.parse(text);
  const fileName = `capture-${capture.id}.ald.geojson`;
  fs.writeFileSync(path.join(outDir, fileName), `${JSON.stringify(json, null, 2)}\n`);

  const features = Array.isArray(json.features) ? json.features : [];
  const geometryTypes = countBy(features, (feature) => feature.geometry?.type || "unknown");
  const propertyKeys = Array.from(
    new Set(features.flatMap((feature) => Object.keys(feature.properties || {}))),
  ).sort();

  return {
    id: capture.id,
    kind: "ald",
    status: capture.status,
    byteLength: rawBody.length,
    decodedByteLength: body.length,
    contentEncoding: decoded.encoding,
    url: sanitizeUrl(capture.url),
    urlParts,
    decodedFile: fileName,
    type: json.type,
    featureCount: features.length,
    geometryTypes,
    propertyKeys,
    sampleLabels: features
      .map((feature) => feature.properties?.db_label)
      .filter(Boolean)
      .slice(0, 12),
    features,
  };
}

function decodeMetatileCapture(capture, outDir) {
  const rawBody = captureBodyBuffer(capture);
  const decoded = decodePossiblyCompressedBody(rawBody);
  const body = decoded.body;
  const urlParts = parseTileUrl(capture.url);
  const tokenHex = metatileTokenHex(capture.url);

  if (!rawBody.length || capture.status === 204) {
    return {
      id: capture.id,
      kind: "metatile",
      status: capture.status,
      byteLength: rawBody.length,
      url: sanitizeUrl(capture.url),
      urlParts,
      tokenHex,
      empty: true,
    };
  }

  const json = JSON.parse(body.toString("utf8"));
  const fileName = `metatile-${tokenHex || capture.id}.json`;
  fs.writeFileSync(path.join(outDir, fileName), `${JSON.stringify(json, null, 2)}\n`);

  return {
    id: capture.id,
    kind: "metatile",
    status: capture.status,
    byteLength: rawBody.length,
    decodedByteLength: body.length,
    contentEncoding: decoded.encoding,
    url: sanitizeUrl(capture.url),
    urlParts,
    tokenHex,
    decodedFile: fileName,
    tilePropCount: Array.isArray(json.tileProps) ? json.tileProps.length : 0,
    dictionaryNames: Object.keys(json.enumerationValues || {}).sort(),
  };
}

function looksLikeDemCapture(capture) {
  if (!capture || typeof capture !== "object") return false;
  if (capture.kind === "dem") return true;
  const rawUrl = String(capture.url || "").toLowerCase();
  const tileSet = String(capture.tileSet || "");
  return (
    tileSet.toLowerCase() === "dem" ||
    tileSet.toLowerCase() === "terrain" ||
    /(?:^|[/?#&=_-])(dem|terrain|elevation|heightmap|hillshade|relief)(?:$|[/?#&=_-])/.test(rawUrl)
  );
}

function decodeDemCapture(capture, outDir) {
  const rawBody = captureBodyBuffer(capture);
  let body = rawBody;
  let contentEncoding = "identity";
  for (const [encoding, candidate] of decompressedBodyVariants(rawBody)) {
    if (candidate.length >= 4 && candidate.readUInt32LE(0) === 777275726) {
      body = candidate;
      contentEncoding = encoding;
      break;
    }
  }
  const urlParts = parseTileUrl(capture.url);
  const decodedR = urlParts.decodedR || {};
  const z = urlParts.z ?? decodedR.field3 ?? null;
  const x = urlParts.x ?? decodedR.field1 ?? null;
  const y = urlParts.y ?? decodedR.field2 ?? null;
  const suffix = [z, x, y].every((value) => value != null)
    ? `z${z}-x${x}-y${y}`
    : `capture-${capture.id}`;
  const fileName = `dem-${suffix}-${capture.id}.bin`;
  fs.writeFileSync(path.join(outDir, fileName), body);

  return {
    id: capture.id,
    kind: "dem",
    status: capture.status,
    byteLength: rawBody.length,
    decodedByteLength: body.length,
    contentEncoding,
    contentType: capture.contentType || "application/octet-stream",
    url: sanitizeUrl(capture.url),
    urlParts,
    decodedFile: fileName,
    z,
    x,
    y,
    magicUint32: body.length >= 4 ? body.readUInt32LE(0) : null,
    headHex: body.subarray(0, 24).toString("hex"),
  };
}

function safeCaptureKind(kind) {
  return String(kind || "unknown").replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
}

function decodeAuxiliaryCapture(capture, outDir) {
  const rawBody = captureBodyBuffer(capture);
  const decoded = decodePossiblyCompressedBody(rawBody);
  const body = decoded.body;
  const kind = safeCaptureKind(capture.kind);
  const urlParts = parseTileUrl(capture.url);
  const baseName = `capture-${capture.id}.${kind}`;
  const rawFile = `${baseName}.bin`;

  fs.writeFileSync(path.join(outDir, rawFile), rawBody);

  const meta = {
    id: capture.id,
    kind,
    status: capture.status,
    byteLength: rawBody.length,
    decodedByteLength: body.length,
    contentEncoding: decoded.encoding,
    contentType: capture.contentType || "application/octet-stream",
    url: sanitizeUrl(capture.url),
    urlParts,
    rawFile,
  };

  const first = firstNonWhitespaceByte(body);
  if (first === 0x7b || first === 0x5b) {
    try {
      const json = JSON.parse(body.toString("utf8"));
      const jsonFile = `${baseName}.json`;
      fs.writeFileSync(path.join(outDir, jsonFile), `${JSON.stringify(json, null, 2)}\n`);
      meta.decodedFile = jsonFile;
      meta.decodedFormat = "json";
      return meta;
    } catch {
      // fallback to text below
    }
  }

  const text = body.toString("utf8");
  if (text && /[\r\n\t -~]/.test(text)) {
    const textFile = `${baseName}.txt`;
    fs.writeFileSync(path.join(outDir, textFile), text);
    meta.decodedFile = textFile;
    meta.decodedFormat = "text";
    return meta;
  }

  meta.decodedFormat = "binary";
  return meta;
}

function countBy(items, getter) {
  return items.reduce((acc, item) => {
    const key = getter(item);
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
}

function main() {
  const input = process.argv[2] ? path.resolve(process.argv[2]) : findLatestCapture();
  const captureName = path.basename(input, ".json");
  const outDir = path.join(decodedRoot, captureName);
  ensureDir(outDir);

  const payload = JSON.parse(fs.readFileSync(input, "utf8"));
  const captures = payload.captures || [];
  const summary = {
    sourceFile: input,
    decodedAt: new Date().toISOString(),
    total: captures.length,
    rawCounts: countBy(captures, (capture) => capture.kind),
    counts: {},
    ald: [],
    vt: [],
    metatile: [],
    dem: [],
    auxiliary: [],
  };

  for (const capture of captures) {
    if (looksLikeDemCapture(capture)) {
      summary.dem.push(decodeDemCapture(capture, outDir));
    } else if (capture.kind === "ald") {
      summary.ald.push(decodeAldCapture(capture, outDir));
    } else if (capture.kind === "vt") {
      summary.vt.push(decodeVtCapture(capture, outDir));
    } else if (capture.kind === "metatile") {
      summary.metatile.push(decodeMetatileCapture(capture, outDir));
    } else {
      summary.auxiliary.push(decodeAuxiliaryCapture(capture, outDir));
    }
  }

  if (summary.dem.length) {
    fs.writeFileSync(
      path.join(outDir, "terrain-dem-index.json"),
      `${JSON.stringify({ sourceFile: input, generatedAt: summary.decodedAt, tiles: summary.dem }, null, 2)}\n`,
    );
  }
  if (summary.auxiliary.length) {
    fs.writeFileSync(
      path.join(outDir, "auxiliary-capture-index.json"),
      `${JSON.stringify({ sourceFile: input, generatedAt: summary.decodedAt, captures: summary.auxiliary }, null, 2)}\n`,
    );
  }
  summary.counts = {
    ald: summary.ald.length,
    vt: summary.vt.length,
    metatile: summary.metatile.length,
    dem: summary.dem.length,
    auxiliary: summary.auxiliary.length,
  };

  const combinedAld = {
    type: "FeatureCollection",
    features: summary.ald.flatMap((item) =>
      (item.features || []).map((feature) => ({
        ...feature,
        properties: {
          ...(feature.properties || {}),
          capture_id: item.id,
          tile_ts: item.urlParts.ts,
          tile_x: item.urlParts.x,
          tile_y: item.urlParts.y,
          tile_z: item.urlParts.z,
        },
      })),
    ),
  };

  if (combinedAld.features.length) {
    fs.writeFileSync(
      path.join(outDir, "ald-combined.geojson"),
      `${JSON.stringify(combinedAld, null, 2)}\n`,
    );
  }

  const roflStrings = summary.vt.flatMap((vt) =>
    vt.layers.flatMap((layer) =>
      (layer.rofl.stringPools || []).map((pool) => ({
        captureId: vt.id,
        tile: vt.urlParts.decodedR,
        layerIndex: layer.index,
        layerKind: layer.rofl.uint32At8,
        layerCode: layer.layerCode,
        scaleOrZoom: layer.scaleOrZoom,
        lengthTableOffset: pool.lengthTableOffset,
        stringDataOffset: pool.stringDataOffset,
        strings: pool.sample.length === pool.stringCount ? pool.sample : readLayerStrings(outDir, layer.roflFile),
      })),
    ),
  );

  if (roflStrings.length) {
    fs.writeFileSync(
      path.join(outDir, "rofl-strings-combined.json"),
      `${JSON.stringify(roflStrings, null, 2)}\n`,
    );
  }

  const roflGeometryCandidates = {
    type: "FeatureCollection",
    features: summary.vt.flatMap((vt) =>
      vt.layers.flatMap((layer) =>
        (layer.geometryCandidatesSample || []).map((point, index) => ({
          type: "Feature",
          geometry: {
            type: "Point",
            coordinates: [point.lon, point.lat],
          },
          properties: {
            capture_id: vt.id,
            layer_index: layer.index,
            layer_kind: layer.rofl.uint32At8,
            layer_code: layer.layerCode,
            scale_or_zoom: layer.scaleOrZoom,
            sample_index: index,
            byte_offset: point.byteOffset,
            local_x: point.localX,
            local_y: point.localY,
          },
        })),
      ),
    ),
  };

  if (roflGeometryCandidates.features.length) {
    fs.writeFileSync(
      path.join(outDir, "rofl-geometry-candidates.geojson"),
      `${JSON.stringify(roflGeometryCandidates, null, 2)}\n`,
    );
  }

  const roflLabelCandidates = {
    type: "FeatureCollection",
    features: summary.vt.flatMap((vt) =>
      vt.layers.flatMap((layer) => {
        const roflPath = layer.roflFile ? path.join(outDir, layer.roflFile) : null;
        if (!roflPath || !fs.existsSync(roflPath)) return [];
        const buffer = fs.readFileSync(roflPath);
        const pools = extractStringPools(buffer);
        return pools.flatMap((pool, poolIndex) => {
          const labels = coalesceLabels(pool.strings);
          const coords = extractCoordinatePairs(buffer, vt.urlParts.decodedR, pool.endOffset, {
            scanBytes: 4096,
            limit: labels.length,
          });

          return labels.slice(0, coords.length).map((label, index) => ({
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: [coords[index].lon, coords[index].lat],
            },
            properties: {
              label,
              capture_id: vt.id,
              tile_x: vt.urlParts.decodedR?.field1,
              tile_y: vt.urlParts.decodedR?.field2,
              tile_z: vt.urlParts.decodedR?.field3,
              layer_index: layer.index,
              layer_kind: layer.rofl.uint32At8,
              layer_code: layer.layerCode,
              string_pool_index: poolIndex,
              string_pool_offset: pool.stringDataOffset,
              coord_byte_offset: coords[index].byteOffset,
              local_x: coords[index].localX,
              local_y: coords[index].localY,
              confidence: "experimental",
            },
          }));
        });
      }),
    ),
  };

  if (roflLabelCandidates.features.length) {
    fs.writeFileSync(
      path.join(outDir, "rofl-label-candidates.geojson"),
      `${JSON.stringify(roflLabelCandidates, null, 2)}\n`,
    );
  }

  summary.ald = summary.ald.map(({ features, ...item }) => item);

  fs.writeFileSync(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, "README.md"), renderReadme(summary));

  console.log(`Decoded ${captures.length} captures`);
  console.log(`Output: ${outDir}`);
  console.log(`ALD: ${summary.ald.length}, VT: ${summary.vt.length}, AUX: ${summary.auxiliary.length}`);
}

function coalesceLabels(strings) {
  const labels = [];
  for (let index = 0; index < strings.length; index += 1) {
    const current = strings[index];
    const next = strings[index + 1];
    if (/^\d+(?:\s*м)?$/u.test(current)) continue;
    if (/^\d+(?:\s*м)?$/u.test(next || "")) {
      labels.push(`${current} ${next}`);
      index += 1;
    } else {
      labels.push(current);
    }
  }
  return labels.filter((label) => /[\p{L}]/u.test(label));
}

function readLayerStrings(outDir, roflFile) {
  if (!roflFile) return [];
  const filePath = path.join(outDir, roflFile.replace(/\.bin$/, ".strings.json"));
  if (!fs.existsSync(filePath)) return [];
  return JSON.parse(fs.readFileSync(filePath, "utf8")).flatMap((pool) => pool.strings);
}

function renderReadme(summary) {
  const aldFeatures = summary.ald.reduce((sum, item) => sum + item.featureCount, 0);
  const vtLayers = summary.vt.reduce((sum, item) => sum + item.layers.length, 0);
  const auxiliaryByKind = countBy(summary.auxiliary || [], (item) => item.kind);
  const auxiliaryKindsText = Object.entries(auxiliaryByKind)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => `${kind}: ${count}`)
    .join(", ");

  return `# Decoded MapGL capture

- Source: \`${path.basename(summary.sourceFile)}\`
- Captures: ${summary.total}
- ALD captures: ${summary.ald.length}
- ALD features: ${aldFeatures}
- VT captures: ${summary.vt.length}
- VT ROFL layers: ${vtLayers}
- DEM/terrain captures: ${summary.dem ? summary.dem.length : 0}
- Auxiliary captures: ${summary.auxiliary ? summary.auxiliary.length : 0}

## Notes

- \`/v2/ald\` responses are decoded as GeoJSON files.
- \`/vt\` responses are parsed as a protobuf envelope. Layer payloads are extracted as \`*.rofl.bin\`.
- DEM/terrain responses are preserved as raw \`dem-*.bin\` payloads and indexed in \`terrain-dem-index.json\`.
- Auxiliary capture kinds are preserved into \`capture-<id>.<kind>.*\` files and indexed in \`auxiliary-capture-index.json\`.
- Auxiliary kind distribution: ${auxiliaryKindsText || "none"}
- URLs in \`summary.json\` are redacted for API keys/session ids.
- The inner \`ROFL\` format is still opaque; this output gives us stable binary fixtures for the next pass.
`;
}

main();
