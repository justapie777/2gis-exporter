const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const args = process.argv.slice(2);
const decodedDir = args.find((arg) => !arg.startsWith("--"));

function option(name, fallback) {
  const prefix = `--${name}=`;
  const found = args.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

const key = option("key", process.env.DGIS_RASTER_KEY || process.env.MAPGL_API_KEY || "");
const tileset = option("tileset", "online_hd");
const maxZoom = Number(option("zoom", "20"));
const minZoom = Number(option("min-zoom", "14"));
/** Higher cap → finer zoom for the same bbox (more road/POI detail on 2D tiles; still not MapGL 3D). */
const maxTiles = Number(option("max-tiles", "400"));
const padding = Number(option("padding", "1"));
const earthRadius = 6378137;

if (!decodedDir) {
  console.error("Usage: node capture-raster-underlay.js <decodedDir> --key=API_KEY [--zoom=20]");
  process.exit(2);
}

if (!key) {
  console.log("Raster underlay skipped: no API key.");
  process.exit(0);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function visitCoords(geometry, visitor) {
  if (!geometry) return;
  const walk = (value) => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === "number" && typeof value[1] === "number") {
      visitor(value[0], value[1]);
      return;
    }
    value.forEach(walk);
  };
  walk(geometry.coordinates);
}

function boundsFromGeojson(file) {
  const geojson = readJson(file);
  const bounds = { minLng: Infinity, minLat: Infinity, maxLng: -Infinity, maxLat: -Infinity };
  for (const feature of geojson.features || []) {
    visitCoords(feature.geometry, (lng, lat) => {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
      bounds.minLng = Math.min(bounds.minLng, lng);
      bounds.maxLng = Math.max(bounds.maxLng, lng);
      bounds.minLat = Math.min(bounds.minLat, lat);
      bounds.maxLat = Math.max(bounds.maxLat, lat);
    });
  }
  if (!Number.isFinite(bounds.minLng)) return null;
  return bounds;
}

function lonToTileX(lng, z) {
  return Math.floor(((lng + 180) / 360) * 2 ** z);
}

function latToTileY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z);
}

function tileRange(bounds, z) {
  const minX = lonToTileX(bounds.minLng, z) - padding;
  const maxX = lonToTileX(bounds.maxLng, z) + padding;
  const minY = latToTileY(bounds.maxLat, z) - padding;
  const maxY = latToTileY(bounds.minLat, z) + padding;
  return { z, minX, maxX, minY, maxY, count: (maxX - minX + 1) * (maxY - minY + 1) };
}

function lonLatToMercator(lng, lat) {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return {
    x: (lng * Math.PI * earthRadius) / 180,
    y: earthRadius * Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360)),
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

function originFromBounds(bounds) {
  const lng = (bounds.minLng + bounds.maxLng) / 2;
  const lat = (bounds.minLat + bounds.maxLat) / 2;
  return { lng, lat, lon: lng, ...lonLatToMercator(lng, lat) };
}

function chooseRange(bounds) {
  for (let z = maxZoom; z >= minZoom; z -= 1) {
    const range = tileRange(bounds, z);
    if (range.count <= maxTiles) return range;
  }
  return tileRange(bounds, minZoom);
}

function download(url, outFile) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const req = https.get(url, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`${res.statusCode} ${url}`));
        return;
      }
      const tmp = `${outFile}.tmp`;
      const stream = fs.createWriteStream(tmp);
      res.pipe(stream);
      stream.on("finish", () => {
        stream.close(() => {
          fs.renameSync(tmp, outFile);
          resolve();
        });
      });
    });
    req.on("error", reject);
    req.setTimeout(30000, () => {
      req.destroy(new Error(`timeout ${url}`));
    });
  });
}

async function main() {
  const allGeojson = path.join(decodedDir, "rofl-stream-decoded.geojson");
  if (!fs.existsSync(allGeojson)) {
    console.log("Raster underlay skipped: rofl-stream-decoded.geojson missing.");
    return;
  }

  const bounds = boundsFromGeojson(allGeojson);
  if (!bounds) {
    console.log("Raster underlay skipped: no bounds.");
    return;
  }

  const range = chooseRange(bounds);
  const origin = originFromBounds(bounds);
  const root = path.join(decodedDir, "raster-underlay");
  const tiles = [];
  let ok = 0;
  let failed = 0;

  for (let x = range.minX; x <= range.maxX; x += 1) {
    for (let y = range.minY; y <= range.maxY; y += 1) {
      const host = Math.abs(x + y) % 5;
      const rel = `${range.z}/${x}/${y}.png`;
      const out = path.join(root, rel);
      const url = `https://tile${host}.maps.2gis.com/v2/tiles/${tileset}/${range.z}/${x}/${y}.png?key=${encodeURIComponent(key)}`;
      try {
        const skipped = fs.existsSync(out);
        if (!skipped) await download(url, out);
        ok += 1;
        const mercatorBounds = tileBoundsMercator(x, y, range.z);
        tiles.push({
          x,
          y,
          z: range.z,
          tileset,
          path: rel,
          local_file: path.join("raster-underlay", rel).replace(/\\/g, "/"),
          bounds_mercator_m: mercatorBounds,
          bounds_local_m: {
            minX: mercatorBounds.minX - origin.x,
            minY: mercatorBounds.minY - origin.y,
            maxX: mercatorBounds.maxX - origin.x,
            maxY: mercatorBounds.maxY - origin.y,
          },
          download: { ok: true, skipped },
        });
      } catch (err) {
        failed += 1;
        console.warn(`Raster tile failed: ${err.message || err}`);
      }
    }
  }

  const manifest = {
    provider: "2gis-raster-tiles",
    projection: "web_mercator",
    tileset,
    zoom: range.z,
    bounds,
    bbox: {
      minLon: bounds.minLng,
      minLat: bounds.minLat,
      maxLon: bounds.maxLng,
      maxLat: bounds.maxLat,
    },
    origin,
    range,
    tileCount: tiles.length,
    downloadedCount: tiles.length,
    failed,
    generatedAt: new Date().toISOString(),
    tiles,
  };
  fs.writeFileSync(path.join(root, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(decodedDir, "raster-2gis-tiles.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(decodedDir, "raster-reference.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`Raster underlay: ${ok}/${range.count} tiles at z${range.z}, failed ${failed}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
