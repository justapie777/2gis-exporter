const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const root = __dirname;
const cliArgs = parseArgs(process.argv.slice(2));
const decodedDir =
  cliArgs.decodedDir ||
  path.join(root, "decoded", "mapgl-captures-2026-05-07T11-53-13-433Z");
const stylePath = path.join(root, "styles-c080bb6a.json");
const modelsDir = path.join(decodedDir, "models", "2gis");
const diskModelBaseUrl = "https://disk.2gis.com/styles/assets/models";
const tileModelBaseUrl = "https://tile0-sdk.maps.2gis.com/metafiles";
const tileModelTileSet = "vector_a";
const modelSrcAliases = new Map([["berezosen", "derezosen"]]);

function parseArgs(args) {
  const out = {
    decodedDir: null,
    season: "auto",
    graphicsPreset: "immersive",
    download: true,
  };
  for (const arg of args) {
    if (arg.startsWith("--season=")) {
      out.season = arg.slice("--season=".length).trim().toLowerCase() || out.season;
    } else if (arg.startsWith("--graphics-preset=")) {
      out.graphicsPreset = arg.slice("--graphics-preset=".length).trim() || out.graphicsPreset;
    } else if (arg === "--no-download") {
      out.download = false;
    } else if (!arg.startsWith("--") && !out.decodedDir) {
      out.decodedDir = arg;
    }
  }
  if (!["auto", "summer", "autumn", "winter"].includes(out.season)) {
    throw new Error(`Unsupported --season=${out.season}; expected auto, summer, autumn, or winter`);
  }
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function flattenLayers(layers, parents = []) {
  const out = [];
  for (const layer of layers || []) {
    const currentPath = [...parents, layer.name || layer.id || "(unnamed)"];
    if (layer.layers) out.push(...flattenLayers(layer.layers, currentPath));
    out.push({ ...layer, path: currentPath });
  }
  return out;
}

function collectDbSublayers(expr, out = new Set()) {
  if (!Array.isArray(expr)) return out;
  if (expr[0] === "match" && Array.isArray(expr[1]) && expr[1][0] === "get" && expr[1][1] === "db_sublayer") {
    const values = Array.isArray(expr[2]) ? expr[2] : [expr[2]];
    for (const value of values) if (typeof value === "string") out.add(value);
  }
  for (const item of expr) collectDbSublayers(item, out);
  return out;
}

function modelSrcCandidates(expr) {
  if (!expr) return [];
  if (typeof expr === "string") return [expr];
  if (!Array.isArray(expr)) return [];
  if (expr[0] === "step") {
    return expr.slice(2).filter((item) => typeof item === "string");
  }
  if (expr[0] === "coalesce") {
    return expr.slice(1).flatMap(modelSrcCandidates);
  }
  return expr.flatMap(modelSrcCandidates);
}

function buildStyleModelIndex(style) {
  const flat = flattenLayers(style.layers);
  const bySublayer = new Map();
  const rules = [];
  for (const layer of flat) {
    if (layer.type !== "model") continue;
    const sublayers = [...collectDbSublayers(layer.filter)];
    const candidates = modelSrcCandidates(layer.style?.modelSrc);
    if (!candidates.length) continue;
    const rule = {
      styleLayerId: layer.id,
      styleLayerName: layer.name,
      stylePath: layer.path,
      filter: layer.filter,
      modelSrc: candidates[0],
      modelSrcCandidates: candidates,
    };
    if (layer.filter) rules.push(rule);
    for (const sublayer of sublayers) {
      if (!bySublayer.has(sublayer)) {
        bySublayer.set(sublayer, rule);
      }
    }
  }
  return { bySublayer, rules };
}

const modelTypeNames = new Map([
  [22, "Large_playground"],
  [23, "Small_playground"],
  [24, "Round_stage"],
  [28, "Dandelion_fountain"],
  [33, "Benches_with_backrest"],
  [34, "Small_round_bench"],
  [35, "Large_round_bench"],
  [53, "Swing"],
  [54, "Swing_nest"],
  [55, "Large_round_fountain"],
]);

function stylePropertyValue(props, name, context = {}) {
  if (name === "sublayer") return props.db_sublayer ?? props.sublayer;
  if (name === "objectClass") return props.db_object_class ?? props.objectClass;
  if (name === "db_model_type") {
    const value = props.db_model_type;
    return modelTypeNames.get(value) ?? value;
  }
  return props[name] ?? props[`db_${name}`] ?? context[name];
}

function expressionValue(expr, props, context = {}) {
  if (!Array.isArray(expr)) return expr;
  const op = expr[0];
  if (op === "get") return stylePropertyValue(props, expr[1], context);
  if (op === "global") return context[expr[1]];
  if (op === "sourceAttr") return stylePropertyValue(props, expr[1], context);
  return undefined;
}

function valuesMatch(actual, expected) {
  const expectedValues = Array.isArray(expected) ? expected : [expected];
  for (const value of expectedValues) {
    if (actual === value || String(actual) === String(value)) return true;
  }
  return false;
}

function matchStyleFilter(expr, props, context = {}) {
  if (!Array.isArray(expr)) return true;
  const op = expr[0];
  if (op === "all") return expr.slice(1).every((item) => matchStyleFilter(item, props, context));
  if (op === "any") return expr.slice(1).some((item) => matchStyleFilter(item, props, context));
  if (op === "!") return !matchStyleFilter(expr[1], props, context);
  if (op === "match") {
    const actual = expressionValue(expr[1], props, context);
    const matched = valuesMatch(actual, expr[2]);
    return matched ? Boolean(expr[3]) : Boolean(expr[4]);
  }
  return false;
}

function ruleSeason(rule) {
  const hay = [...(rule.stylePath || []), rule.styleLayerId || "", rule.styleLayerName || ""].join(" ").toLowerCase();
  if (hay.includes("winter")) return "winter";
  if (hay.includes("autumn") || hay.includes("osen")) return "autumn";
  if (hay.includes("summer")) return "summer";
  return "neutral";
}

function seasonScore(rule, season) {
  if (season === "auto") return 0;
  const detected = ruleSeason(rule);
  if (detected === season) return 20;
  if (detected === "neutral") return 2;
  return -20;
}

function modelSrcSeason(modelSrc) {
  const hay = String(modelSrc || "").toLowerCase();
  if (!hay) return "neutral";
  if (/(winter|wtree|wpine|wbodh|wlistv|wberez|wsosna|wtuya|wpoprsl|wbigtee)/.test(hay)) return "winter";
  if (/(autumn|osen|derezosen|treeosen|bushosen|listvennoeosen|poroslosen)/.test(hay)) return "autumn";
  if (/(summer|sakura|mimoza|maralnik|siren|appletree)/.test(hay)) return "summer";
  return "neutral";
}

function modelSrcCandidateScore(style, candidate, season) {
  const normalized = normalizeModelSrc(style, candidate);
  let score = 0;
  if (style.models?.[normalized]) score += 5;
  if (season === "auto") return score;
  const detected = modelSrcSeason(normalized);
  if (detected === season) score += 20;
  else if (detected === "neutral") score += 2;
  else score -= 20;
  return score;
}

function normalizeModelSrc(style, modelSrc) {
  if (style.models?.[modelSrc]) return modelSrc;
  return modelSrcAliases.get(modelSrc) || modelSrc;
}

function matchStyleModelRule(style, rules, feature, options = cliArgs) {
  const props = feature.properties || {};
  const context = {
    graphicsPreset: options.graphicsPreset || "immersive",
  };
  let best = null;
  let bestScore = -Infinity;
  for (const rule of rules) {
    if (!matchStyleFilter(rule.filter, props, context)) continue;
    const score = seasonScore(rule, options.season) + (ruleSeason(rule) === "neutral" ? 0 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = {
        ...rule,
        modelSrc: normalizeModelSrc(style, rule.modelSrc),
      };
    }
  }
  if (!best) return null;
  let selectedModelSrc = best.modelSrc;
  if (Array.isArray(best.modelSrcCandidates) && best.modelSrcCandidates.length) {
    let bestCandidate = null;
    let bestCandidateScore = -Infinity;
    for (const candidate of best.modelSrcCandidates) {
      const score = modelSrcCandidateScore(style, candidate, options.season);
      if (score > bestCandidateScore) {
        bestCandidateScore = score;
        bestCandidate = candidate;
      }
    }
    if (bestCandidate) selectedModelSrc = bestCandidate;
  }
  return {
    ...best,
    modelSrc: normalizeModelSrc(style, selectedModelSrc),
  };
}

function styleModelUrl(style, modelSrc) {
  const normalized = normalizeModelSrc(style, modelSrc);
  const model = style.models?.[normalized];
  if (!model?.url) return null;
  return `${diskModelBaseUrl}/${model.url}`;
}

function guessModelSrcFromStyle(style, feature) {
  const props = feature.properties || {};
  const sublayer = String(props.db_sublayer || props.sublayer || "").toLowerCase();
  const objectClass = String(props.db_object_class || props.objectClass || "").toLowerCase();
  const icon = String(props.iconImage || props.icon || props.db_icon || props.icon_image || "").toLowerCase();
  const displayName = String(props.name || props.display_name || props.db_name || "").toLowerCase();
  const tags = String(props.db_tags || props.tags || "").toLowerCase();
  const nameCandidates = (sublayer + " " + objectClass + " " + icon + " " + displayName + " " + tags)
    .split(/[^a-z0-9]+/i)
    .filter(Boolean);
  if (!style.models) return null;
  const keys = Object.keys(style.models || {});
  let best = null;
  let bestScore = 0;
  for (const key of keys) {
    const k = key.toLowerCase();
    let score = 0;
    for (const token of nameCandidates) {
      if (!token) continue;
      if (k.includes(token)) score += 2;
      if (k.startsWith(token)) score += 1;
    }
    // penalize palm models when feature has no palm hints
    const hasPalmHint = nameCandidates.some((t) => /palm/.test(t));
    if (!hasPalmHint && /palm/.test(k)) score -= 3;
    // also check model url/path tokens for extra signal
    try {
      const modelUrl = String(style.models?.[key]?.url || "").toLowerCase();
      if (modelUrl) {
        for (const token of modelUrl.split(/[^a-z0-9]+/i).filter(Boolean)) {
          if (k.includes(token)) score += 1;
          if (modelUrl.includes(token) && (sublayer + " " + objectClass + " " + icon).includes(token)) score += 1;
        }
      }
    } catch (e) {}
    // also prefer keys that contain common hints
    if (/(lamp|lamppost|light|traffic)/.test(k) && /(traffic|light|lamp)/.test(sublayer + " " + objectClass)) score += 2;
    if (/(gate|barrier|boom)/.test(k) && /(gate|barrier)/.test(sublayer + " " + objectClass)) score += 2;
    if (/(bench|swing|fountain|tree|bush|parking|stop|sign)/.test(k)) {
      for (const tok of [sublayer, objectClass]) if (tok && k.includes(tok)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = key;
    }
  }
  // require some minimal confidence
  if (bestScore >= 2) return best;
  return null;
}

function preferredModelForClass(style, feature) {
  const props = feature.properties || {};
  const sublayer = String(props.db_sublayer || props.sublayer || "").toLowerCase();
  const objectClass = String(props.db_object_class || props.objectClass || "").toLowerCase();
  const icon = String(props.iconImage || props.icon || props.db_icon || "").toLowerCase();
  const name = String(props.name || props.display_name || "").toLowerCase();
  const hay = `${sublayer} ${objectClass} ${icon} ${name}`;
  const keys = Object.keys(style.models || {});
  // Lamps/traffic -> prefer lamppost keys
  if (/(traffic|light|lamp|lantern)/.test(hay)) {
    for (const pref of ["lamppost1", "lamppost2", "lamppost3", "lamppost4"]) if (keys.includes(pref)) return pref;
    for (const k of keys) if (/(lamppost|light|pillar|streetlight)/i.test(k)) return k;
  }
  // Trees/bushes -> prefer tree/pine/bush keys
  if (/(tree|pine|birch|spruce|conifer|appletree|apple|bush|shrub)/.test(hay)) {
    for (const k of keys) if (/(^tree|tree_|_tree|tree|pine|berez|lazal|wpine|wsosna|trees_mix|tree_pine)/i.test(k)) return k;
    for (const k of keys) if (/(bush|shrub|bush_)/i.test(k)) return k;
  }
  // Avoid palms for non-tree objects: if hay doesn't contain tree/bush but picked keys include 'palm', don't return palm
  return null;
}

function aldModelUrl(style, modelSrc) {
  if (/^https?:\/\//i.test(modelSrc)) return modelSrc;
  const styleKey = path.basename(modelSrc, ".glb");
  const styleUrl = styleModelUrl(style, styleKey);
  if (styleUrl) return styleUrl;
  return `${tileModelBaseUrl}/${modelSrc}?ts=${tileModelTileSet}`;
}

function fallbackModelSrc(feature) {
  const props = feature.properties || {};
  const sublayer = props.db_sublayer || props.sublayer;
  const objectClass = props.db_object_class || props.objectClass;
  const type = props.db_model_type;
  const typeName = String(type || "");
  if (sublayer === "Low_zoom_sight" && objectClass === "bench") {
    if (type === 34 || typeName === "Small_round_bench") return "bench3";
    if (type === 35 || typeName === "Large_round_bench") return "bench4";
    if (type === 33 || typeName === "Benches_with_backrest") return "bench1";
    return "bench2";
  }
  if (sublayer === "Low_zoom_sight" && objectClass === "fountain") {
    if (type === 55 || typeName === "Large_round_fountain") return "fountain2";
    if (typeName === "Large_rectangular_fountain") return "fountain4";
    if (typeName === "Small_rectangular_fountain") return "fountain3";
    if (type === 28 || typeName === "Dandelion_fountain") return "fountain5";
    return "fountain1";
  }
  if (sublayer === "Low_zoom_sight" && objectClass === "stage") {
    if (typeName === "Square_stage") return "scene1";
    return "scene2";
  }
  if (sublayer === "Low_zoom_sight" && objectClass === "swing") {
    if (type === 54 || typeName === "Swing_nest") return "swing1";
    if (type === 53) return "swing2";
    if (typeName === "Swing_bench") return "swing3";
    return "swing2";
  }
  if (sublayer === "Low_zoom_sight" && objectClass === "playground") {
    if (type === 22 || typeName === "Large_playground") return "slide3";
    if (type === 23 || typeName === "Small_playground") return "slide2";
    return "slide2";
  }
  if (
    sublayer === "Low_zoom_sight" &&
    ["sport_equipment", "outdoor_equipment", "workout_place"].includes(objectClass)
  ) {
    return "workout";
  }
  // Fallbacks for common point types that are represented as icons in style
  if (sublayer === "Traffic_light" || objectClass === "traffic_light") {
    return "lamppost3";
  }
  if (sublayer === "Gate" || objectClass === "gate") {
    return "lamppost2";
  }
  if (sublayer === "Barrier" || objectClass === "barrier") {
    return "lamppost2";
  }
  return null;
}

function safeFileName(value) {
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/[?#].*$/, "")
    .replace(/[^a-z0-9._-]+/gi, "_")
    .replace(/^_+|_+$/g, "");
}

function localModelPath(modelUrl, modelSrc) {
  const name = safeFileName(modelSrc.includes("/") ? modelSrc : path.basename(new URL(modelUrl).pathname));
  return path.join(modelsDir, name.endsWith(".glb") ? name : `${name}.glb`);
}

function directionAngleRadians(feature) {
  const props = feature.properties || {};
  if (Number.isFinite(props.angle)) return props.angle;
  const from = feature.geometry?.coordinates;
  const to = props.direction?.coordinates;
  if (!Array.isArray(from) || !Array.isArray(to)) return null;
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  if (!dx && !dy) return null;
  return Math.atan2(dx, dy);
}

function getFeatureKey(feature) {
  const props = feature.properties || {};
  if (props.db_id) return `id:${props.db_id}`;
  if (props.id) return `id:${props.id}`;
  const coords = feature.geometry?.coordinates;
  if (Array.isArray(coords)) return `coord:${coords[0].toFixed(6)},${coords[1].toFixed(6)}:${String(props.db_sublayer||props.sublayer||"")}:${String(props.db_object_class||props.objectClass||"")}`;
  return `obj:${String(props.db_sublayer||props.sublayer||"")}:${String(props.db_object_class||props.objectClass||"")}`;
}

/** Lon/lat only; decimals must match decode-rofl-streams.js MODEL_POINT_VS_STREET_DEDUP_DECIMALS. */
const MODEL_POINT_COORD_DEDUP_DECIMALS = 6;

function modelPointCoordOnlyKey(feature) {
  const coords = feature.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lng = coords[0];
  const lat = coords[1];
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return `${lng.toFixed(MODEL_POINT_COORD_DEDUP_DECIMALS)},${lat.toFixed(MODEL_POINT_COORD_DEDUP_DECIMALS)}`;
}

function styleRotationRadians(feature, source) {
  const props = feature.properties || {};
  const directed = directionAngleRadians(feature);
  const rawDegrees = Number.isFinite(props.db_model_rotation_angle)
    ? props.db_model_rotation_angle
    : props.db_rotation_angle;
  if (!Number.isFinite(rawDegrees)) return directed;
  if (source !== "style_model") return (rawDegrees * Math.PI) / 180;
  const sublayer = String(props.db_sublayer || props.sublayer || "").toLowerCase();
  const objectClass = String(props.db_object_class || props.objectClass || "").toLowerCase();
  const inverseClasses = new Set(["bench", "fountain", "stage", "playground", "swing", "attractions"]);
  const degrees = sublayer.includes("low_zoom_sight") || inverseClasses.has(objectClass)
    ? 180 - rawDegrees
    : 180 + rawDegrees;
  return (degrees * Math.PI) / 180;
}

function lonLatToMercatorMeters(lon, lat) {
  const earthRadius = 6378137;
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const x = (lon * Math.PI * earthRadius) / 180;
  const y = earthRadius * Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360));
  return [x, y];
}

function modelOrigin(instances) {
  const coordinates = instances
    .map((feature) => feature.geometry?.coordinates)
    .filter((coords) => Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1]));
  if (!coordinates.length) return { lon: 0, lat: 0, x: 0, y: 0 };
  const minLon = Math.min(...coordinates.map((coords) => coords[0]));
  const maxLon = Math.max(...coordinates.map((coords) => coords[0]));
  const minLat = Math.min(...coordinates.map((coords) => coords[1]));
  const maxLat = Math.max(...coordinates.map((coords) => coords[1]));
  const lon = (minLon + maxLon) / 2;
  const lat = (minLat + maxLat) / 2;
  const [x, y] = lonLatToMercatorMeters(lon, lat);
  return { lon, lat, x, y };
}

function placementRows(instances) {
  const origin = modelOrigin(instances);
  const placements = instances.map((feature) => {
    const lon = feature.geometry?.coordinates?.[0] ?? null;
    const lat = feature.geometry?.coordinates?.[1] ?? null;
    const [x, y] = Number.isFinite(lon) && Number.isFinite(lat) ? lonLatToMercatorMeters(lon, lat) : [null, null];
    return {
      lon,
      lat,
      web_mercator_x_m: x,
      web_mercator_y_m: y,
      local_x_m: Number.isFinite(x) ? x - origin.x : null,
      local_y_m: Number.isFinite(y) ? y - origin.y : null,
      ...feature.properties,
    };
  });
  return { origin, placements };
}

function makeInstance(feature, source, modelSrc, modelUrl, extra = {}) {
  let localFile = null;
  if (modelUrl) {
    localFile = localModelPath(modelUrl, modelSrc);
  }
  const props = feature.properties || {};
  return {
    type: "Feature",
    geometry: feature.geometry,
    properties: {
      source,
      model_src: modelSrc,
      model_url: modelUrl || null,
      local_model_file: localFile ? path.relative(decodedDir, localFile).replace(/\\/g, "/") : null,
      rotation_angle_rad: styleRotationRadians(feature, source),
      rotation_angle_deg: Number.isFinite(props.db_rotation_angle) ? props.db_rotation_angle : null,
      scale: props.scale ?? 1,
      building_id: props.building_id || props.db_building_id || null,
      db_id: props.db_id || null,
      db_sublayer: props.db_sublayer || null,
      db_object_class: props.db_object_class || null,
      ...extra,
    },
  };
}

function loadGeoJson(name) {
  const file = path.join(decodedDir, name);
  if (!fs.existsSync(file)) return { type: "FeatureCollection", features: [] };
  return readJson(file);
}

async function downloadFile(url, file) {
  ensureDir(path.dirname(file));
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
  const style = readJson(stylePath).result;
  const { rules: styleModelRules } = buildStyleModelIndex(style);
  const instances = [];
  const unresolved = [];
  const assignedKeys = new Set();

  const ald = loadGeoJson("ald-combined.geojson");
  for (const feature of ald.features || []) {
    const props = feature.properties || {};
    if (!props.model_src) continue;
    const modelUrl = aldModelUrl(style, props.model_src);
    instances.push(makeInstance(feature, props.db_sublayer || "ald_model", props.model_src, modelUrl));
    assignedKeys.add(getFeatureKey(feature));
  }

  const modelPointCoordKeys = new Set();
  for (const feature of loadGeoJson("rofl-modelPoint.geojson").features || []) {
    const ck = modelPointCoordOnlyKey(feature);
    if (ck) modelPointCoordKeys.add(ck);
  }

  const pointLayers = [
    "rofl-tree.geojson",
    "rofl-bush.geojson",
    "rofl-streetFurniture.geojson",
    "rofl-lightingPoint.geojson",
    "rofl-trafficControlPoint.geojson",
    "rofl-parkingPoint.geojson",
    "rofl-transportStopPoint.geojson",
    "rofl-recreationPoint.geojson",
    "rofl-fountainPoint.geojson",
    "rofl-sightPoint.geojson",
    "rofl-monumentPoint.geojson",
    "rofl-floorPoint.geojson",
    "rofl-point.geojson",
    "rofl-modelPoint.geojson",
  ];
  for (const layerFile of pointLayers) {
    const geojson = loadGeoJson(layerFile);
    for (const feature of geojson.features || []) {
      if (layerFile === "rofl-streetFurniture.geojson") {
        const coordOnly = modelPointCoordOnlyKey(feature);
        if (coordOnly && modelPointCoordKeys.has(coordOnly)) continue;
      }
      const fkey = getFeatureKey(feature);
      if (assignedKeys.has(fkey)) continue; // already assigned from an earlier layer/ald
      const sublayer = feature.properties?.db_sublayer;
      const match = matchStyleModelRule(style, styleModelRules, feature);
      if (!match) {
        const fallbackSrc = fallbackModelSrc(feature);
        const fallbackUrl = fallbackSrc ? styleModelUrl(style, fallbackSrc) : null;
        if (fallbackSrc && fallbackUrl) {
          instances.push(
            makeInstance(feature, "style_model", fallbackSrc, fallbackUrl, {
              style_layer_id: "fallback",
              style_layer_name: `Fallback ${feature.properties?.db_object_class || sublayer}`,
              model_src_candidates: [fallbackSrc],
            }),
          );
          assignedKeys.add(fkey);
          continue;
        }

        // First try explicit preferred mapping for obvious classes (lamppost/tree/bush)
        const preferred = preferredModelForClass(style, feature);
        if (preferred) {
          const prefUrl = styleModelUrl(style, preferred) || aldModelUrl(style, preferred);
          if (prefUrl) {
            instances.push(
              makeInstance(feature, "style_model_preferred", preferred, prefUrl, {
                style_layer_id: "preferred",
                style_layer_name: `Preferred ${feature.properties?.db_object_class || sublayer}`,
                model_src_candidates: [preferred],
              }),
            );
            assignedKeys.add(fkey);
            continue;
          }
        }

        // Do not assign random style models here. Create a typed placeholder
        const placeholder = (function () {
          const cls = String(feature.properties?.db_object_class || feature.properties?.objectClass || "").toLowerCase();
          const sub = String(feature.properties?.db_sublayer || feature.properties?.sublayer || "").toLowerCase();
          if (/(traffic|light|lamp|lantern)/.test(cls + " " + sub)) return "placeholder:lamppost";
          if (/(gate|barrier|boom)/.test(cls + " " + sub)) return "placeholder:barrier";
          if (/(bench|seat|sitting)/.test(cls + " " + sub)) return "placeholder:bench";
          if (/(tree|pine|birch|apple|bush|shrub)/.test(cls + " " + sub)) return "placeholder:tree";
          return "placeholder:site_object";
        })();
        instances.push(
          makeInstance(feature, "placeholder", placeholder, null, {
            style_layer_id: "placeholder",
            style_layer_name: `Placeholder ${feature.properties?.db_object_class || sublayer}`,
          }),
        );
        assignedKeys.add(fkey);
        continue;
      }
      const modelUrl = styleModelUrl(style, match.modelSrc);
      if (!modelUrl) {
        unresolved.push({
          layerFile,
          db_sublayer: sublayer,
          model_src: match.modelSrc,
          reason: "Model src is not present in style.models",
        });
        continue;
      }
      instances.push(
        makeInstance(feature, "style_model", match.modelSrc, modelUrl, {
          style_layer_id: match.styleLayerId,
          style_layer_name: match.styleLayerName,
          model_src_candidates: match.modelSrcCandidates,
        }),
      );
      assignedKeys.add(fkey);
    }
  }

  const uniqueAssets = new Map();
  for (const instance of instances) {
    const props = instance.properties;
    if (!props.model_url) continue; // skip placeholders without real model urls
    if (!uniqueAssets.has(props.model_url)) {
      uniqueAssets.set(props.model_url, {
        model_src: props.model_src,
        model_url: props.model_url,
        local_model_file: props.local_model_file,
        instance_count: 0,
      });
    }
    uniqueAssets.get(props.model_url).instance_count += 1;
  }

  ensureDir(modelsDir);
  const assets = [...uniqueAssets.values()];
  for (const asset of assets) {
    if (cliArgs.download) {
      const result = await downloadFile(asset.model_url, path.join(decodedDir, asset.local_model_file));
      asset.download = result;
    } else {
      asset.download = { ok: fs.existsSync(path.join(decodedDir, asset.local_model_file)), skipped: true, disabled: true };
    }
  }

  fs.writeFileSync(
    path.join(decodedDir, "2gis-model-instances.geojson"),
    `${JSON.stringify({ type: "FeatureCollection", features: instances }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(decodedDir, "2gis-model-placements.json"),
    `${JSON.stringify(placementRows(instances), null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(decodedDir, "2gis-model-assets.json"),
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        decodedDir,
        options: {
          season: cliArgs.season,
          graphicsPreset: cliArgs.graphicsPreset,
          download: cliArgs.download,
        },
        instanceCount: instances.length,
        assetCount: assets.length,
        downloadedCount: assets.filter((asset) => asset.download?.ok).length,
        unresolvedCount: unresolved.length,
        assets,
        unresolved,
      },
      null,
      2,
    )}\n`,
  );

  console.log(`2GIS model instances: ${instances.length}`);
  console.log(`Assets: ${assets.length}, downloaded: ${assets.filter((asset) => asset.download?.ok).length}`);
  console.log(`Unresolved points: ${unresolved.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
