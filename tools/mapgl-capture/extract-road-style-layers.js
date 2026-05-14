const fs = require("fs");
const path = require("path");

const root = __dirname;
const stylePath = path.join(root, "styles-c080bb6a.json");
const decodedDir =
  process.argv[2] ||
  path.join(root, "decoded", "mapgl-captures-2026-05-07T11-07-26-200Z");
const outPath = path.join(root, "road-style-layers.json");

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function flattenLayers(layers, parents = []) {
  const out = [];
  for (const layer of layers || []) {
    const currentPath = [...parents, layer.name || layer.id || "(unnamed)"];
    if (layer.type === "group") {
      out.push({
        id: layer.id,
        name: layer.name,
        type: layer.type,
        path: currentPath,
        childCount: layer.layers?.length || 0,
      });
      out.push(...flattenLayers(layer.layers, currentPath));
    } else {
      out.push({
        ...layer,
        path: currentPath,
      });
    }
  }
  return out;
}

function stringify(value) {
  return JSON.stringify(value ?? null);
}

function collectFilterGets(expr, out = new Set()) {
  if (!Array.isArray(expr)) return out;
  if (expr[0] === "get" && typeof expr[1] === "string") out.add(expr[1]);
  for (const item of expr) collectFilterGets(item, out);
  return out;
}

function collectFilterValues(expr, out = new Set()) {
  if (!Array.isArray(expr)) return out;
  for (const item of expr) {
    if (typeof item === "string") out.add(item);
    else collectFilterValues(item, out);
  }
  return out;
}

function pickStyle(style = {}) {
  const keys = [
    "color",
    "strokeColor",
    "width",
    "strokeWidth",
    "lineWidth",
    "dash",
    "dasharray",
    "gapWidth",
    "offset",
    "visibility",
    "iconImage",
    "textField",
    "textColor",
    "textureImage",
    "textureOpacity",
  ];
  const picked = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(style, key)) picked[key] = style[key];
  }
  return picked;
}

function readSublayers() {
  const file = path.join(decodedDir, "rofl-sublayer-summary.json");
  if (!fs.existsSync(file)) return [];
  const summary = readJson(file);
  const entries = Object.entries(summary.bySublayer || summary.sublayers || summary);
  return entries
    .map(([id, row]) => ({ id, ...row }))
    .filter((row) => {
      const hay = stringify(row).toLowerCase();
      return /road|street|tram|rail|zebra|cross|parking|pedestrian|oneway|bridge|tunnel/.test(hay);
    })
    .sort((a, b) => (b.count || 0) - (a.count || 0));
}

const styleResponse = readJson(stylePath);
const style = styleResponse.result || styleResponse;
const flat = flattenLayers(style.layers);

const roadWords =
  /road|street|highway|route|driveway|bridge|tunnel|lane|mark|zebra|cross|tram|rail|parking|pedestrian|sidewalk|oneway|one-way|one_way|dotted|dash|immersive/i;

const interesting = flat
  .filter((layer) => {
    const hay = [layer.name, layer.id, layer.type, stringify(layer.filter), stringify(layer.style)]
      .join(" ")
      .toLowerCase();
    return roadWords.test(hay);
  })
  .map((layer) => ({
    id: layer.id,
    name: layer.name,
    type: layer.type,
    path: layer.path,
    minzoom: layer.minzoom,
    maxzoom: layer.maxzoom,
    rendererHints: Object.keys(layer.style || {}).filter((key) =>
      /dash|width|offset|stroke|texture|icon|text|color/i.test(key),
    ),
    filterGets: [...collectFilterGets(layer.filter)],
    filterValues: [...collectFilterValues(layer.filter)]
      .filter((value) => roadWords.test(value))
      .slice(0, 40),
    style: pickStyle(layer.style),
    filter: layer.filter,
  }));

const groups = flat
  .filter((layer) => layer.type === "group" && roadWords.test(`${layer.name} ${layer.path?.join(" ")}`))
  .map((layer) => ({
    id: layer.id,
    name: layer.name,
    path: layer.path,
    childCount: layer.childCount,
  }));

const byType = {};
for (const layer of interesting) byType[layer.type] = (byType[layer.type] || 0) + 1;

const report = {
  generatedAt: new Date().toISOString(),
  styleFile: path.relative(root, stylePath),
  decodedDir: path.relative(root, decodedDir),
  totalStyleLayers: flat.length,
  matchingStyleLayers: interesting.length,
  matchingGroups: groups.length,
  matchingByType: byType,
  groups,
  decodedRoadLikeSublayers: readSublayers(),
  layers: interesting,
};

fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`Wrote ${outPath}`);
console.log(`Matched ${interesting.length} style layers from ${flat.length}.`);
console.log(`Types: ${JSON.stringify(byType)}`);
