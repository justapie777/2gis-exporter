const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const root = __dirname;
const decodedDir = path.resolve(process.argv[2] || path.join(root, "decoded", "mapgl-captures-2026-05-07T11-53-13-433Z"));
const zoom = Number(argValue("--zoom") || process.env.DGIS_RASTER_ZOOM || 17);
const marginTiles = Number(argValue("--margin") || 1);
const apiKey = argValue("--key") || process.env.DGIS_RASTER_TILES_KEY || process.env.DGIS_API_KEY;
const tileset = argValue("--tileset") || process.env.DGIS_RASTER_TILESET || "online_hd";
const earthRadius = 6378137;
const maxTiles = Number(argValue("--max-tiles") || 180);

if (!apiKey) {
  console.error("Missing 2GIS Raster Tiles API key. Pass --key=... or set DGIS_RASTER_TILES_KEY.");
  process.exit(1);
}

function argValue(name) {
  const prefix = `${name}=`;
  const arg = process.argv.find((item) => item.startsWith(prefix));
  return arg ? arg.slice(prefix.length) : null;
}

function readJson(file, fallback = null) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function walkCoords(geometry, out) {
  if (!geometry) return;
  if (geometry.type === "Point") {
    out.push(geometry.coordinates);
  } else if (geometry.type === "LineString") {
    out.push(...geometry.coordinates);
  } else if (geometry.type === "Polygon") {
    for (const ring of geometry.coordinates) out.push(...ring);
  } else if (geometry.type === "MultiPolygon") {
    for (const polygon of geometry.coordinates) {
      for (const ring of polygon) out.push(...ring);
    }
  }
}

function collectBbox() {
  const files = [
    "rofl-roadShape.geojson",
    "rofl-building.geojson",
    "rofl-tileArea.geojson",
    "rofl-waterArea.geojson",
    "2gis-model-instances.geojson",
  ];
  const coords = [];
  for (const file of files) {
    const data = readJson(path.join(decodedDir, file), { features: [] });
    for (const feature of data.features || []) walkCoords(feature.geometry, coords);
  }
  if (!coords.length) throw new Error("No coordinates found in decoded GeoJSON files.");
  return {
    minLon: Math.min(...coords.map((coord) => coord[0])),
    minLat: Math.min(...coords.map((coord) => coord[1])),
    maxLon: Math.max(...coords.map((coord) => coord[0])),
    maxLat: Math.max(...coords.map((coord) => coord[1])),
  };
}

function lonLatToTile(lon, lat, z) {
  const n = 2 ** z;
  const latRad = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n),
  };
}

function tileBoundsMercator(x, y, z) {
  const n = 2 ** z;
  const world = 2 * Math.PI * earthRadius;
  const span = world / n;
  const minX = -world / 2 + x * span;
  const maxX = minX + span;
  const maxY = world / 2 - y * span;
  const minY = maxY - span;
  return { minX, minY, maxX, maxY };
}

function originMercator() {
  const placements = readJson(path.join(decodedDir, "2gis-model-placements.json"), {});
  if (placements.origin?.x && placements.origin?.y) return placements.origin;
  const bbox = collectBbox();
  const lon = (bbox.minLon + bbox.maxLon) / 2;
  const lat = (bbox.minLat + bbox.maxLat) / 2;
  return { lon, lat, ...lonLatToMercator(lon, lat) };
}

function lonLatToMercator(lon, lat) {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return {
    x: (lon * Math.PI * earthRadius) / 180,
    y: earthRadius * Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360)),
  };
}

async function download(url, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { ok: true, skipped: true };
  return new Promise((resolve) => {
    const request = https.get(url, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve({ ok: false, status: response.statusCode });
        return;
      }
      const stream = fs.createWriteStream(file);
      response.pipe(stream);
      stream.on("finish", () => stream.close(() => resolve({ ok: true, skipped: false })));
    });
    request.on("error", (error) => resolve({ ok: false, error: error.message }));
    request.setTimeout(30000, () => {
      request.destroy();
      resolve({ ok: false, error: "timeout" });
    });
  });
}

async function main() {
  const bbox = collectBbox();
  const nw = lonLatToTile(bbox.minLon, bbox.maxLat, zoom);
  const se = lonLatToTile(bbox.maxLon, bbox.minLat, zoom);
  const minX = Math.max(0, Math.min(nw.x, se.x) - marginTiles);
  const maxX = Math.max(nw.x, se.x) + marginTiles;
  const minY = Math.max(0, Math.min(nw.y, se.y) - marginTiles);
  const maxY = Math.max(nw.y, se.y) + marginTiles;
  const count = (maxX - minX + 1) * (maxY - minY + 1);
  if (count > maxTiles) {
    throw new Error(`Refusing to download ${count} tiles. Lower zoom or pass --max-tiles=${count}.`);
  }

  const origin = originMercator();
  const outDir = path.join(decodedDir, "raster", `2gis-${tileset}-z${zoom}`);
  const tiles = [];
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      const host = Math.abs((x + y) % 5);
      const url =
        `https://tile${host}.maps.2gis.com/v2/tiles/${encodeURIComponent(tileset)}` +
        `/${zoom}/${x}/${y}.png?key=${encodeURIComponent(apiKey)}`;
      const localFile = path.join(outDir, `${zoom}-${x}-${y}.png`);
      const result = await download(url, localFile);
      const bounds = tileBoundsMercator(x, y, zoom);
      tiles.push({
        x,
        y,
        z: zoom,
        tileset,
        local_file: path.relative(decodedDir, localFile).replace(/\\/g, "/"),
        bounds_mercator_m: bounds,
        bounds_local_m: {
          minX: bounds.minX - origin.x,
          minY: bounds.minY - origin.y,
          maxX: bounds.maxX - origin.x,
          maxY: bounds.maxY - origin.y,
        },
        download: result,
      });
      console.log(`${result.ok ? "ok" : "fail"} ${tileset}/${zoom}/${x}/${y}`);
    }
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    provider: "2gis-raster-tiles",
    projection: "web_mercator",
    tileset,
    zoom,
    bbox,
    origin,
    tileCount: tiles.length,
    downloadedCount: tiles.filter((tile) => tile.download.ok).length,
    tiles,
  };
  fs.writeFileSync(path.join(decodedDir, "raster-2gis-tiles.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(decodedDir, "raster-reference.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`2GIS raster tiles: ${manifest.downloadedCount}/${manifest.tileCount}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
