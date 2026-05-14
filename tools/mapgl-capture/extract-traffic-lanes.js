const fs = require("node:fs");
const path = require("node:path");

const decodedDir =
  process.argv[2] ||
  path.join(__dirname, "decoded", "mapgl-captures-2026-05-09T16-49-44-056Z");

const R = 6378137;
const LANE_WIDTH_M = 3.45;
const MAX_ARROW_MATCH_M = 7.5;
const MAX_LANES_WITH_MARKINGS = 4;

function readJson(fileName, fallback) {
  const filePath = path.join(decodedDir, fileName);
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(fileName, data) {
  fs.writeFileSync(path.join(decodedDir, fileName), JSON.stringify(data, null, 2));
}

function lonLatToMeters(coord) {
  const lng = Number(coord[0]);
  const lat = Number(coord[1]);
  const x = R * lng * Math.PI / 180;
  const y = R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  return [x, y];
}

function metersToLonLat(point) {
  const lng = point[0] / R * 180 / Math.PI;
  const lat = (2 * Math.atan(Math.exp(point[1] / R)) - Math.PI / 2) * 180 / Math.PI;
  return [lng, lat];
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1]];
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1]];
}

function mul(a, k) {
  return [a[0] * k, a[1] * k];
}

function cross(a, b) {
  return a[0] * b[1] - a[1] * b[0];
}

function normalize(v) {
  const len = Math.hypot(v[0], v[1]);
  return len > 1e-9 ? [v[0] / len, v[1] / len] : [0, 0];
}

function lineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += dist(points[i - 1], points[i]);
  return total;
}

function lineMidSample(points) {
  const total = lineLength(points);
  if (!Number.isFinite(total) || total <= 0 || points.length < 2) {
    return null;
  }
  const target = total / 2;
  let acc = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const seg = dist(a, b);
    if (seg <= 1e-9) continue;
    if (acc + seg >= target) {
      const t = (target - acc) / seg;
      return {
        point: add(a, mul(sub(b, a), t)),
        tangent: normalize(sub(b, a)),
      };
    }
    acc += seg;
  }
  return {
    point: points[Math.max(0, points.length - 2)],
    tangent: normalize(sub(points[points.length - 1], points[points.length - 2])),
  };
}

function bboxOfPoints(points) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    b[0] = Math.min(b[0], p[0]);
    b[1] = Math.min(b[1], p[1]);
    b[2] = Math.max(b[2], p[0]);
    b[3] = Math.max(b[3], p[1]);
  }
  return b;
}

function bboxContains(b, p, pad = 0) {
  return p[0] >= b[0] - pad && p[0] <= b[2] + pad && p[1] >= b[1] - pad && p[1] <= b[3] + pad;
}

function pointInRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const crosses = (yi > point[1]) !== (yj > point[1]) &&
      point[0] < (xj - xi) * (point[1] - yi) / ((yj - yi) || 1e-12) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function pointInPolygon(point, polygon) {
  if (!polygon.rings.length || !pointInRing(point, polygon.rings[0])) return false;
  for (let i = 1; i < polygon.rings.length; i += 1) {
    if (pointInRing(point, polygon.rings[i])) return false;
  }
  return true;
}

function rayWidthThroughPolygon(point, normal, polygon) {
  const hits = [];
  for (const ring of polygon.rings) {
    for (let i = 1; i < ring.length; i += 1) {
      const a = ring[i - 1];
      const b = ring[i];
      const seg = sub(b, a);
      const denom = cross(normal, seg);
      if (Math.abs(denom) < 1e-9) continue;
      const ap = sub(a, point);
      const t = cross(ap, seg) / denom;
      const u = cross(ap, normal) / denom;
      if (u >= -1e-6 && u <= 1 + 1e-6) hits.push(t);
    }
  }
  const neg = hits.filter((t) => t < -0.05).sort((a, b) => b - a)[0];
  const pos = hits.filter((t) => t > 0.05).sort((a, b) => a - b)[0];
  if (!Number.isFinite(neg) || !Number.isFinite(pos)) return null;
  return pos - neg;
}

function roadClassLaneFallback(props, oneWay) {
  const sublayer = String(props.db_sublayer || "").toLowerCase();
  if (/magistral|federal|main|intercity/.test(sublayer)) return oneWay ? 2 : 2;
  return oneWay ? 1 : 2;
}

function isOneWay(props) {
  return /^Oneway_/i.test(String(props.db_sublayer || ""));
}

function turnMaskToList(value) {
  const mask = Number(value || 0);
  const out = [];
  if (mask & 2) out.push("straight");
  if (mask & 4) out.push("right");
  if (mask & 8) out.push("left");
  if (mask & 16) out.push("slight_right");
  if (mask & 32) out.push("slight_left");
  if (mask & 64) out.push("sharp_right");
  if (mask & 128) out.push("sharp_left");
  if (mask & 1024) out.push("uturn_left");
  return out.length ? out : ["unknown"];
}

function offsetPolyline(points, offset) {
  if (points.length < 2) return [];
  const out = [];
  for (let i = 0; i < points.length; i += 1) {
    const prev = points[Math.max(0, i - 1)];
    const curr = points[i];
    const next = points[Math.min(points.length - 1, i + 1)];
    const a = normalize(sub(curr, prev));
    const b = normalize(sub(next, curr));
    let tangent = normalize(add(a, b));
    if (tangent[0] === 0 && tangent[1] === 0) {
      tangent = normalize(sub(next, prev));
    }
    const normal = [-tangent[1], tangent[0]];
    out.push(add(curr, mul(normal, offset)));
  }
  return out;
}

function nearestDistanceToLine(point, points) {
  let best = Infinity;
  let bestT = 0;
  let acc = 0;
  const total = lineLength(points) || 1;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const ab = sub(b, a);
    const len2 = ab[0] * ab[0] + ab[1] * ab[1];
    if (len2 <= 1e-9) continue;
    const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * ab[0] + (point[1] - a[1]) * ab[1]) / len2));
    const projected = add(a, mul(ab, t));
    const d = dist(point, projected);
    if (d < best) {
      best = d;
      bestT = (acc + Math.sqrt(len2) * t) / total;
    }
    acc += Math.sqrt(len2);
  }
  return { distance: best, along: bestT };
}

function nearestProjectionToLine(point, points) {
  let best = {
    distance: Infinity,
    along: 0,
    projected: null,
    tangent: [0, 0],
    signedOffset: 0,
  };
  let acc = 0;
  const total = lineLength(points) || 1;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const ab = sub(b, a);
    const segLen = Math.hypot(ab[0], ab[1]);
    if (segLen <= 1e-9) continue;
    const tangent = [ab[0] / segLen, ab[1] / segLen];
    const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * ab[0] + (point[1] - a[1]) * ab[1]) / (segLen * segLen)));
    const projected = add(a, mul(ab, t));
    const delta = sub(point, projected);
    const signedOffset = cross(tangent, delta);
    const d = Math.abs(signedOffset);
    if (d < best.distance) {
      best = {
        distance: d,
        along: (acc + segLen * t) / total,
        projected,
        tangent,
        signedOffset,
      };
    }
    acc += segLen;
  }
  return best;
}

function roadLineGeometries(feature) {
  const geom = feature.geometry || {};
  if (geom.type === "LineString") return [geom.coordinates];
  if (geom.type === "MultiLineString") return geom.coordinates;
  return [];
}

function buildRoadbedPolygons() {
  const source = readJson("rofl-roadShape.geojson", { features: [] });
  const polygons = [];
  for (const feature of source.features || []) {
    const props = feature.properties || {};
    const geom = feature.geometry || {};
    if (geom.type !== "Polygon") continue;
    if (!/roadbed|road_area|parking/i.test(String(props.db_sublayer || "") + " " + String(props.db_road_part || ""))) continue;
    const rings = geom.coordinates
      .map((ring) => ring.map(lonLatToMeters))
      .filter((ring) => ring.length >= 4);
    if (!rings.length) continue;
    polygons.push({
      props,
      rings,
      bbox: bboxOfPoints(rings.flat()),
    });
  }
  return polygons;
}

function findRoadbedForLine(sample, props, polygons) {
  const sameLayer = String(props.road_separation_layer || "");
  let fallback = null;
  for (const polygon of polygons) {
    if (!bboxContains(polygon.bbox, sample.point, 2)) continue;
    if (!pointInPolygon(sample.point, polygon)) continue;
    fallback = fallback || polygon;
    if (sameLayer && String(polygon.props.road_separation_layer || "") === sameLayer) return polygon;
  }
  return fallback;
}

function findRoadbedForPoint(point, props, polygons) {
  const sameLayer = String(props.road_separation_layer || "");
  let fallback = null;
  for (const polygon of polygons) {
    if (!bboxContains(polygon.bbox, point, 1)) continue;
    if (!pointInPolygon(point, polygon)) continue;
    fallback = fallback || polygon;
    if (sameLayer && String(polygon.props.road_separation_layer || "") === sameLayer) return polygon;
  }
  return fallback;
}

function linePolygonHits(point, direction, polygon) {
  const hits = [];
  for (const ring of polygon.rings) {
    for (let i = 1; i < ring.length; i += 1) {
      const a = ring[i - 1];
      const b = ring[i];
      const seg = sub(b, a);
      const denom = cross(direction, seg);
      if (Math.abs(denom) < 1e-9) continue;
      const ap = sub(a, point);
      const t = cross(ap, seg) / denom;
      const u = cross(ap, direction) / denom;
      if (u >= -1e-6 && u <= 1 + 1e-6) hits.push(t);
    }
  }
  return hits;
}

function clippedArrowLine(arrow, roadbed) {
  const heading = headingFromRotation(arrow.rotation);
  const hasStraight = (arrow.turns || []).includes("straight");
  const fallbackBack = hasStraight ? 42 : 24;
  const fallbackForward = hasStraight ? 52 : 28;
  let back = fallbackBack;
  let forward = fallbackForward;
  if (roadbed) {
    const hits = linePolygonHits(arrow.point, heading, roadbed);
    const neg = hits.filter((t) => t < -0.5).sort((a, b) => b - a)[0];
    const pos = hits.filter((t) => t > 0.5).sort((a, b) => a - b)[0];
    if (Number.isFinite(neg)) back = Math.min(fallbackBack, Math.max(8, Math.abs(neg) - 1.5));
    if (Number.isFinite(pos)) forward = Math.min(fallbackForward, Math.max(10, pos - 1.5));
  }
  return [
    add(arrow.point, mul(heading, -back)),
    arrow.point,
    add(arrow.point, mul(heading, forward)),
  ];
}

function estimateLaneCount(props, sample, roadbed) {
  const oneWay = isOneWay(props);
  const fallback = roadClassLaneFallback(props, oneWay);
  if (!roadbed || !sample) return fallback;
  const normal = [-sample.tangent[1], sample.tangent[0]];
  const width = rayWidthThroughPolygon(sample.point, normal, roadbed);
  if (!Number.isFinite(width) || width < 2.4 || width > 45) return fallback;
  let count = Math.max(1, Math.min(MAX_LANES_WITH_MARKINGS, Math.round(width / (LANE_WIDTH_M + 0.65))));
  if (!oneWay && count < 2) count = 2;
  return count;
}

function makeLaneFeature(sourceFeature, line, laneIndex, laneCount, offset, direction, confidence, widthM, extraProps = {}) {
  const props = sourceFeature.properties || {};
  const points = line.map(lonLatToMeters);
  const lanePoints = offsetPolyline(points, offset);
  if (direction === "backward") lanePoints.reverse();
  return {
    type: "Feature",
    properties: {
      lane_id: `${props.capture_id || "c"}:${props.feature_index || "f"}:${laneIndex}:${direction}`,
      source_feature_index: props.feature_index,
      source_sublayer: props.db_sublayer || "",
      source_road_class: props.db_sublayer || "",
      lane_index: laneIndex,
      lane_count: laneCount,
      lane_direction: direction,
      one_way: isOneWay(props),
      estimated_width_m: widthM == null ? null : Number(widthM.toFixed(2)),
      lane_width_m: LANE_WIDTH_M,
      road_elevation_kind: props.road_elevation_kind || "flat",
      road_separation_layer: props.road_separation_layer || "flat:0:0",
      road_tier_index: props.road_tier_index || 0,
      allowed_turns: [],
      lane_source: "derived_from_2gis_roads",
      interpolation_mode: confidence,
      confidence,
      ...extraProps,
    },
    geometry: {
      type: "LineString",
      coordinates: lanePoints.map(metersToLonLat),
    },
  };
}

function headingFromRotation(rotation) {
  const rad = Number(rotation || 0) * Math.PI / 180;
  return normalize([Math.sin(rad), Math.cos(rad)]);
}

function makeArrowLaneFeature(sourceFeature, arrow, laneIndex, projection, roadbed) {
  const props = sourceFeature.properties || {};
  const line = clippedArrowLine(arrow, roadbed);
  return {
    type: "Feature",
    properties: {
      lane_id: `${props.capture_id || "c"}:${props.feature_index || "f"}:arrow:${laneIndex}`,
      source_feature_index: props.feature_index,
      source_sublayer: props.db_sublayer || "",
      source_road_class: props.db_sublayer || "",
      lane_index: laneIndex,
      lane_count: 1,
      lane_direction: "forward",
      one_way: true,
      estimated_width_m: null,
      lane_width_m: LANE_WIDTH_M,
      road_elevation_kind: props.road_elevation_kind || "flat",
      road_separation_layer: props.road_separation_layer || "flat:0:0",
      road_tier_index: props.road_tier_index || 0,
      allowed_turns: arrow.turns,
      lane_source: "derived_from_2gis_lane_direction_marking",
      interpolation_mode: "arrow_heading",
      confidence: "lane_direction_marking",
      has_lane_direction_marking: true,
      direction_marking_count: 1,
      direction_marking_distance_m: projection ? Number(projection.distance.toFixed(2)) : null,
      direction_marking_along: projection ? Number(projection.along.toFixed(4)) : null,
      direction_marking_raw: arrow.raw,
      direction_marking_rotation: arrow.rotation,
    },
    geometry: {
      type: "LineString",
      coordinates: line.map(metersToLonLat),
    },
  };
}

function buildRoadLineCandidates() {
  const roads = readJson("rofl-road.geojson", { features: [] });
  const candidates = [];
  for (const feature of roads.features || []) {
    for (const line of roadLineGeometries(feature)) {
      if (!Array.isArray(line) || line.length < 2) continue;
      const points = line.map(lonLatToMeters);
      candidates.push({ feature, line, points });
    }
  }
  return candidates;
}

function makeMarkedLaneFeatures(arrows, candidates) {
  const lanes = [];
  const connectors = [];
  const used = new Map();
  const roadbeds = buildRoadbedPolygons();
  for (const arrow of arrows) {
    let best = null;
    for (const candidate of candidates) {
      const projection = nearestProjectionToLine(arrow.point, candidate.points);
      if (!best || projection.distance < best.projection.distance) {
        best = { candidate, projection };
      }
    }
    if (!best || best.projection.distance > MAX_ARROW_MATCH_M) continue;
    const props = best.candidate.feature.properties || {};
    const roadbed = findRoadbedForPoint(arrow.point, props, roadbeds);
    const keyPoint = `${Math.round(arrow.point[0] / 1.2)}:${Math.round(arrow.point[1] / 1.2)}`;
    const key = `${keyPoint}:${Math.round(Number(arrow.rotation || 0) / 5) * 5}:${arrow.raw || 0}`;
    const existing = used.get(key);
    if (existing) {
      existing.properties.allowed_turns = Array.from(new Set([...(existing.properties.allowed_turns || []), ...arrow.turns]));
      existing.properties.direction_marking_count += 1;
      continue;
    }
    const lane = makeArrowLaneFeature(best.candidate.feature, arrow, lanes.length, best.projection, roadbed);
    lanes.push(lane);
    used.set(key, lane);
    connectors.push(...makeTurnConnectorFeatures(best.candidate.feature, arrow, lanes.length, roadbed));
  }
  return [...lanes, ...connectors];
}

function quadraticBezier(a, b, c, steps = 14) {
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * a[0] + 2 * mt * t * b[0] + t * t * c[0],
      mt * mt * a[1] + 2 * mt * t * b[1] + t * t * c[1],
    ]);
  }
  return out;
}

function makeTurnConnectorFeatures(sourceFeature, arrow, ordinal, roadbed) {
  const props = sourceFeature.properties || {};
  const tangent = headingFromRotation(arrow.rotation);
  if (!tangent[0] && !tangent[1]) return [];
  const normal = [-tangent[1], tangent[0]];
  const start = add(arrow.point, mul(tangent, 12));
  const out = [];
  for (const turn of arrow.turns) {
    let side = 0;
    let forward = 15;
    let lateral = 12;
    if (turn === "left" || turn === "uturn_left" || turn === "sharp_left") side = 1;
    else if (turn === "right" || turn === "sharp_right") side = -1;
    else if (turn === "slight_left") {
      side = 1;
      forward = 20;
      lateral = 8;
    } else if (turn === "slight_right") {
      side = -1;
      forward = 20;
      lateral = 8;
    } else {
      continue;
    }
    if (turn === "uturn_left") {
      forward = 8;
      lateral = 14;
    }
    const control = add(start, mul(tangent, forward * 0.6));
    const end = add(add(start, mul(tangent, forward)), mul(normal, side * lateral));
    const curve = quadraticBezier(start, add(control, mul(normal, side * lateral * 0.35)), end);
    if (roadbed && !curve.some((point) => pointInPolygon(point, roadbed))) continue;
    out.push({
      type: "Feature",
      properties: {
        lane_id: `${props.capture_id || "c"}:${props.feature_index || "f"}:turn:${ordinal}:${turn}`,
        source_feature_index: props.feature_index,
        source_sublayer: props.db_sublayer || "",
        lane_index: 0,
        lane_count: 1,
        lane_direction: "turn",
        one_way: true,
        estimated_width_m: null,
        lane_width_m: LANE_WIDTH_M,
        road_elevation_kind: props.road_elevation_kind || "flat",
        road_separation_layer: props.road_separation_layer || "flat:0:0",
        road_tier_index: props.road_tier_index || 0,
        allowed_turns: [turn],
        lane_source: "derived_from_2gis_lane_direction_marking",
        interpolation_mode: "marking_turn_connector",
        confidence: "lane_direction_turn_connector",
        has_lane_direction_marking: true,
        direction_marking_raw: arrow.raw,
        direction_marking_rotation: arrow.rotation,
      },
      geometry: {
        type: "LineString",
        coordinates: curve.map(metersToLonLat),
      },
    });
  }
  return out;
}

function generateFallbackCenterlines(candidates, markedLanes) {
  const markedSources = new Set(markedLanes.map((lane) => lane.properties.source_feature_index));
  const lanes = [];
  for (const candidate of candidates) {
    const props = candidate.feature.properties || {};
    if (markedSources.has(props.feature_index)) continue;
    const points = candidate.points;
      const sample = lineMidSample(points);
      if (!sample) continue;
      const oneWay = isOneWay(props);
      if (oneWay) {
        lanes.push(makeLaneFeature(candidate.feature, candidate.line, 0, 1, 0, "forward", "fallback_road_centerline", null));
      } else {
        const major = /main|magistral|federal|intercity/i.test(String(props.db_sublayer || ""));
        if (major) {
          lanes.push(makeLaneFeature(candidate.feature, candidate.line, 0, 2, LANE_WIDTH_M * 0.5, "forward", "fallback_road_centerline", null));
          lanes.push(makeLaneFeature(candidate.feature, candidate.line, 1, 2, -LANE_WIDTH_M * 0.5, "backward", "fallback_road_centerline", null));
        } else {
          lanes.push(makeLaneFeature(candidate.feature, candidate.line, 0, 1, 0, "bidirectional", "fallback_road_centerline", null));
        }
      }
  }
  return lanes;
}

function generateLaneFeatures(arrows) {
  const candidates = buildRoadLineCandidates();
  const marked = makeMarkedLaneFeatures(arrows, candidates);
  return marked;
}

function collectLaneDirectionArrows() {
  const points = readJson("rofl-roadMarkingPoint.geojson", { features: [] });
  return (points.features || [])
    .filter((feature) => feature.geometry?.type === "Point")
    .filter((feature) => feature.properties?.db_sublayer === "PointMarkings_lane_directions")
    .map((feature) => ({
      feature,
      point: lonLatToMeters(feature.geometry.coordinates),
      turns: turnMaskToList(feature.properties?.db_lane_directions),
      raw: feature.properties?.db_lane_directions,
      rotation: feature.properties?.db_rotation_angle,
    }));
}

function attachLaneDirections(lanes, arrows) {
  const laneMeters = lanes.map((feature) => feature.geometry.coordinates.map(lonLatToMeters));
  const graphHints = [];
  for (const arrow of arrows) {
    let bestIndex = -1;
    let best = { distance: Infinity, along: 0 };
    for (let i = 0; i < laneMeters.length; i += 1) {
      const candidate = nearestDistanceToLine(arrow.point, laneMeters[i]);
      if (candidate.distance < best.distance) {
        best = candidate;
        bestIndex = i;
      }
    }
    if (bestIndex < 0 || best.distance > MAX_ARROW_MATCH_M) continue;
    const props = lanes[bestIndex].properties;
    props.allowed_turns = Array.from(new Set([...(props.allowed_turns || []), ...arrow.turns]));
    props.has_lane_direction_marking = true;
    props.direction_marking_distance_m = Number(best.distance.toFixed(2));
    props.direction_marking_along = Number(best.along.toFixed(4));
    props.direction_marking_raw = arrow.raw;
    graphHints.push({
      lane_id: props.lane_id,
      allowed_turns: arrow.turns,
      raw: arrow.raw,
      distance_m: Number(best.distance.toFixed(2)),
      along: Number(best.along.toFixed(4)),
      rotation: arrow.rotation,
    });
  }
  for (const lane of lanes) {
    if (!lane.properties.allowed_turns.length) lane.properties.allowed_turns = ["unknown"];
  }
  return graphHints;
}

function endpointKey(coord, separationLayer) {
  const p = lonLatToMeters(coord);
  return `${separationLayer || "flat:0:0"}:${Math.round(p[0] / 2)}:${Math.round(p[1] / 2)}`;
}

function buildTrafficGraph(lanes, graphHints) {
  const nodes = new Map();
  const edges = [];
  for (const lane of lanes) {
    const coords = lane.geometry.coordinates;
    if (coords.length < 2) continue;
    const separationLayer = lane.properties.road_separation_layer || "flat:0:0";
    const startKey = endpointKey(coords[0], separationLayer);
    const endKey = endpointKey(coords[coords.length - 1], separationLayer);
    if (!nodes.has(startKey)) nodes.set(startKey, { id: startKey, coordinates: coords[0], lane_ids: [] });
    if (!nodes.has(endKey)) nodes.set(endKey, { id: endKey, coordinates: coords[coords.length - 1], lane_ids: [] });
    nodes.get(startKey).lane_ids.push(lane.properties.lane_id);
    nodes.get(endKey).lane_ids.push(lane.properties.lane_id);
    edges.push({
      id: lane.properties.lane_id,
      from: startKey,
      to: endKey,
      lane_id: lane.properties.lane_id,
      allowed_turns: lane.properties.allowed_turns,
      road_separation_layer: lane.properties.road_separation_layer,
      source_sublayer: lane.properties.source_sublayer,
    });
  }
  return {
    generatedAt: new Date().toISOString(),
    nodeSnapMeters: 2,
    note: "Derived lane graph. Edges only snap geometrically; intersection turn topology is a next pass.",
    nodes: Array.from(nodes.values()),
    edges,
    laneDirectionMarkings: graphHints,
  };
}

function main() {
  if (!fs.existsSync(decodedDir)) {
    console.error(`Decoded directory not found: ${decodedDir}`);
    process.exit(1);
  }
  const arrows = collectLaneDirectionArrows();
  const lanes = generateLaneFeatures(arrows);
  const graphHints = attachLaneDirections(lanes, arrows);
  const collection = {
    type: "FeatureCollection",
    name: "traffic-lane-centerlines",
    generatedAt: new Date().toISOString(),
    features: lanes,
  };
  writeJson("traffic-lane-centerlines.geojson", collection);
  writeJson("traffic-lane-graph.json", buildTrafficGraph(lanes, graphHints));
  console.log(`Traffic lane centerlines: ${lanes.length}`);
  console.log(`Lane direction markings matched: ${graphHints.length}`);
}

main();
