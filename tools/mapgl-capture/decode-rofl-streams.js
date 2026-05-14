const fs = require("node:fs");
const path = require("node:path");

const decodedDir =
  process.argv[2] ||
  path.join(__dirname, "decoded", "mapgl-captures-2026-05-06T09-37-32-934Z");
const decodedRoot = path.join(__dirname, "decoded");

const summary = JSON.parse(fs.readFileSync(path.join(decodedDir, "summary.json"), "utf8"));
const MAGIC_ROFL = 0x4c464f52;
const MIN_TILE_Z = Number.isFinite(Number(process.env.ROFL_MIN_Z))
  ? Number(process.env.ROFL_MIN_Z)
  : 0;
// MapGL uses maxTilePoint = 2^15 for local tile coordinates. maxUint16Value = 65535
// is only the storage range; legacy streams may be scaled by uint16ToTileCoords.
const EXTENT = 32768;
const METATILE_FILES = {
  "11cff722fb23": "metatile-Ec_3Ivsj.json",
  "84bd27f500fe": "metatile-hL0n9QDplus.json",
  a408d8afe610: "metatile-pAjYr_YQ.json",
  e0879bfe4fa6: "metatile-4Ieb_k_m.json",
};
const KNOWN_TILE_PROPS = [
  "beginningIsCut",
  "class",
  "componentDistanceEnd",
  "componentDistanceStart",
  "db_icon_priority",
  "db_label_priority",
  "db_label2_priority",
  "dpi",
  "endingIsCut",
  "height",
  "db_hidden_by_plan_building_id",
  "db_hidden_by_plan_id",
  "id",
  "isRealtime",
  "db_label",
  "db_label2",
  "nextPointX",
  "nextPointY",
  "db_object_class",
  "objectLength",
  "pixelDensityPreset",
  "previousPointX",
  "previousPointY",
  "db_region",
  "selected",
  "hovered",
  "db_sublayer",
  "traffic_color",
  "traffic_road_class",
  "traffic_road_z_level",
  "db_tiers",
  "model_src",
  "linkedIds",
  "db_model_rotation_angle",
  "db_plan_id",
  "traffic_color2",
];

class Reader {
  constructor(buffer) {
    const paddedLength = Math.ceil(buffer.byteLength / 4) * 4;
    this.buffer = new ArrayBuffer(paddedLength);
    new Uint8Array(this.buffer).set(buffer);
    this.offset = 0;
    this.u8 = new Uint8Array(this.buffer);
    this.u16 = new Uint16Array(this.buffer);
    this.u32 = new Uint32Array(this.buffer);
    this.s8 = new Int8Array(this.buffer);
    this.s16 = new Int16Array(this.buffer);
    this.s32 = new Int32Array(this.buffer);
    this.f32 = new Float32Array(this.buffer);
  }

  align(bytes) {
    this.offset += -this.offset & (bytes - 1);
  }

  readU32() {
    const value = this.u32[this.offset >> 2];
    this.offset += 4;
    return value;
  }

  readU16() {
    const value = this.u16[this.offset >> 1];
    this.offset += 2;
    return value;
  }

  readU8Vector(multiplier = 1) {
    const byteLength = this.readU32() * multiplier;
    const pad = -byteLength & 3;
    const value = this.u8.subarray(this.offset, this.offset + byteLength);
    this.offset += byteLength + pad;
    return value;
  }
}

function readTyped(reader, Type, count, cumulative = false) {
  reader.align(Type.BYTES_PER_ELEMENT);
  const value = new Type(reader.buffer, reader.offset, count);
  reader.offset += Type.BYTES_PER_ELEMENT * count;
  if (cumulative) prefixSum(value, Type.BYTES_PER_ELEMENT);
  return value;
}

function readU64(reader, count, cumulative = false) {
  reader.align(8);
  const value = new Uint32Array(reader.buffer, reader.offset, count * 2);
  reader.offset += 8 * count;
  if (cumulative) prefixSum64(value);
  return value;
}

function readFloatMill(reader, count, cumulative = false, signed = false) {
  reader.align(4);
  const ints = signed
    ? new Int32Array(reader.buffer, reader.offset, count)
    : new Uint32Array(reader.buffer, reader.offset, count);
  reader.offset += 4 * count;
  const out = new Float32Array(count);
  let acc = 0;
  for (let index = 0; index < count; index += 1) {
    acc = cumulative ? (acc + ints[index]) | 0 : ints[index];
    out[index] = acc / 1000;
  }
  return out;
}

function readSmallByteArrays(reader, count) {
  let cursor = reader.offset;
  const lengths = [];
  for (let index = 0; index < count; index += 1) {
    let length = reader.u8[cursor++];
    if (length === 255) {
      length = reader.u8[cursor] | (reader.u8[cursor + 1] << 8) | (reader.u8[cursor + 2] << 16);
      cursor += 3;
    }
    lengths.push(length);
  }
  const arrays = [];
  for (const length of lengths) {
    arrays.push(new Uint8Array(reader.buffer, cursor, length));
    cursor += length;
  }
  reader.offset = cursor;
  return arrays;
}

function readAlignedByteArrays(reader, count) {
  reader.align(4);
  let cursor = reader.offset;
  const lengths = [];
  for (let index = 0; index < count; index += 1) {
    lengths.push(reader.u32[cursor >> 2]);
    cursor += 4;
  }
  const arrays = [];
  for (const length of lengths) {
    cursor += -cursor & 7;
    arrays.push(new Uint8Array(reader.buffer, cursor, length));
    cursor += length;
  }
  reader.offset = cursor;
  return arrays;
}

function readStream(reader, count, type) {
  switch (type) {
    case 2:
      return readTyped(reader, Uint8Array, count);
    case 3:
      return readTyped(reader, Uint8Array, count, true);
    case 4:
      return readTyped(reader, Uint16Array, count);
    case 5:
      return readTyped(reader, Uint16Array, count, true);
    case 6:
      return readTyped(reader, Uint32Array, count);
    case 7:
      return readTyped(reader, Uint32Array, count, true);
    case 8:
      return readU64(reader, count);
    case 9:
      return readU64(reader, count, true);
    case 10:
      return readTyped(reader, Uint8Array, count);
    case 11:
      return readSmallByteArrays(reader, count);
    case 12:
      return readAlignedByteArrays(reader, count);
    case 13:
      return readTyped(reader, Int8Array, count);
    case 14:
      return readTyped(reader, Int8Array, count, true);
    case 15:
      return readTyped(reader, Int16Array, count);
    case 16:
      return readTyped(reader, Int16Array, count, true);
    case 17:
      return readTyped(reader, Int32Array, count);
    case 18:
      return readTyped(reader, Int32Array, count, true);
    case 19:
      return readU64(reader, count);
    case 20:
      return readU64(reader, count, true);
    case 21:
      return readFloatMill(reader, count);
    case 22:
      return readFloatMill(reader, count, true);
    case 23:
      return readFloatMill(reader, count, false, true);
    case 24:
      return readFloatMill(reader, count, true, true);
    case 25:
      return readTyped(reader, Uint32Array, count);
    default:
      throw new Error(`Unknown ROFL stream type ${type}`);
  }
}

function prefixSum(values, bytesPerElement) {
  if (bytesPerElement === 8) return prefixSum64(values);
  for (let index = 1; index < values.length; index += 1) {
    values[index] = values[index] + values[index - 1];
  }
}

function prefixSum64(values) {
  let lo = 0;
  let hi = 0;
  for (let index = 0; index < values.length; index += 2) {
    const nextLo = (lo + values[index]) >>> 0;
    const carry = nextLo < lo ? 1 : 0;
    lo = nextLo;
    hi = (hi + values[index + 1] + carry) >>> 0;
    values[index] = lo;
    values[index + 1] = hi;
  }
}

function parseDescriptors(reader, version) {
  const descriptorCount = reader.u32[reader.offset >> 2];
  let cursor = reader.offset + 4;
  const descriptorsOffset = cursor;
  const descriptors = [];
  const vertexPairSize = version === 4 ? 2 : 1;

  for (let index = 0; index < descriptorCount; index += 1) {
    const attrCount = reader.u8[cursor++];
    const attrs = [];
    for (let item = 0; item < attrCount; item += 1) {
      attrs.push({ prop: reader.u8[cursor++], stream: reader.u8[cursor++] });
    }
    const vertexCount = reader.u8[cursor++];
    const vertices = [];
    for (let item = 0; item < vertexCount; item += 1) {
      const prop = version === 4 ? reader.u8[cursor++] : item;
      const stream = reader.u8[cursor++];
      vertices.push({ prop, stream });
    }
    descriptors.push({ attrs, vertices });
  }

  reader.offset = cursor + (-cursor & 3);
  return { descriptorCount, descriptorsOffset, descriptors };
}

function parseStreams(reader) {
  const count = reader.readU32();
  const types = readTyped(reader, Uint8Array, count);
  const lengths = readTyped(reader, Uint32Array, count);
  const streams = [];
  for (let index = 0; index < count; index += 1) {
    streams.push(readStream(reader, lengths[index], types[index]));
  }
  return { types, lengths, streams };
}

function sum(values) {
  return Array.from(values).reduce((acc, value) => acc + value, 0);
}

function parseFeatures(reader, parsed, tile, layerMeta) {
  const streamOffsets = new Int32Array(256);
  const features = [];
  const objectGroupCount = parsed.descriptorCount;
  const groupFeatureCounts = readTyped(reader, Int32Array, objectGroupCount);
  const totalFeatures = sum(groupFeatureCounts);
  const attrCounts = readTyped(reader, Uint8Array, totalFeatures, true);
  const attrRefs = readTyped(reader, Uint8Array, sum(attrCounts), true);
  const unsetCounts = readTyped(reader, Uint8Array, totalFeatures, true);
  const unsetRefs = readTyped(reader, Uint8Array, sum(unsetCounts), true);
  const vertexCounts = readTyped(reader, Uint16Array, totalFeatures, true);

  let featureIndex = 0;
  let attrCursor = 0;
  let unsetCursor = 0;

  for (let groupIndex = 0; groupIndex < objectGroupCount; groupIndex += 1) {
    const descriptor = parsed.descriptors[groupIndex];
    const currentAttrs = {};
    for (let index = 0; index < groupFeatureCounts[groupIndex]; index += 1) {
      const attrCount = attrCounts[featureIndex];
      const unsetCount = unsetCounts[featureIndex];
      const vertexCount = vertexCounts[featureIndex];

      for (let attrIndex = 0; attrIndex < attrCount; attrIndex += 1) {
        const descriptorAttrIndex = attrRefs[attrCursor++];
        const attr = descriptor.attrs[descriptorAttrIndex];
        if (!attr) continue;
        currentAttrs[attr.prop] = readOneStreamValue(parsed, streamOffsets, attr.stream);
      }
      for (let attrIndex = 0; attrIndex < unsetCount; attrIndex += 1) {
        const descriptorAttrIndex = unsetRefs[unsetCursor++];
        const attr = descriptor.attrs[descriptorAttrIndex];
        if (!attr) continue;
        delete currentAttrs[attr.prop];
      }

      if (vertexCount > 0) {
        const vertexStreams = {};
        for (const vertex of descriptor.vertices) {
          const stream = parsed.streams[vertex.stream];
          const offset = streamOffsets[vertex.stream];
          vertexStreams[vertex.prop] = sliceStream(stream, offset, vertexCount);
          streamOffsets[vertex.stream] += vertexCount;
        }
        const attrs = { ...currentAttrs };
        const formattedAttrs = formatAttrs(attrs, layerMeta.metatile);
        const geometry = makeGeometry(
          vertexStreams,
          tile,
          vertexCount,
          descriptor,
          formattedAttrs.db_geometry_type,
        );
        if (geometry) {
          const category = classifyFeature(geometry, {
            captureId: layerMeta.captureId,
            layerIndex: layerMeta.layerIndex,
            layerKind: layerMeta.layerKind,
            groupIndex,
            vertexCount,
            attrs,
            formattedAttrs,
          });
          features.push({
            type: "Feature",
            geometry,
            properties: {
              capture_id: layerMeta.captureId,
              layer_index: layerMeta.layerIndex,
              layer_kind: layerMeta.layerKind,
              layer_code: layerMeta.layerCode,
              scale_or_zoom: layerMeta.scaleOrZoom,
              group_index: groupIndex,
              feature_index: featureIndex,
              vertex_count: vertexCount,
              vertex_props: descriptor.vertices.map((item) => item.prop).join(","),
              attr_props: Object.keys(attrs).join(","),
              ...vertexFeatureProps(vertexStreams, descriptor, vertexCount),
              category,
              category_color: categoryColor(category),
              metatile_hash: layerMeta.metatileHash,
              ...formattedAttrs,
              ...derivedFeatureProps(formattedAttrs, category),
              decoder: "mapgl-rofl-streams",
            },
          });
        }
      }

      featureIndex += 1;
    }
  }

  return features;
}

function readOneStreamValue(parsed, streamOffsets, streamIndex) {
  const type = parsed.types[streamIndex];
  const stream = parsed.streams[streamIndex];
  const offset = streamOffsets[streamIndex];
  streamOffsets[streamIndex] += type === 8 || type === 9 || type === 19 || type === 20 ? 2 : 1;
  return stream[offset];
}

function formatAttrs(attrs, metatile = null) {
  const out = {};
  for (const [prop, value] of Object.entries(attrs)) {
    const propIndex = Number(prop);
    const name = metatile?.tileProps?.[propIndex] || KNOWN_TILE_PROPS[propIndex] || `prop_${prop}`;
    out[name] = decodeEnumValue(name, normalizeAttrValue(value), metatile);
  }
  return out;
}

function normalizeAttrValue(value) {
  if (value instanceof Uint8Array) return decodeBytes(value);
  if (ArrayBuffer.isView(value)) return Array.from(value);
  return value;
}

function decodeEnumValue(propName, value, metatile) {
  const key = enumKeyForProp(propName);
  if (!key || !metatile?.reverseDictionaries?.[key]) return value;
  return metatile.reverseDictionaries[key][value] || value;
}

function enumKeyForProp(propName) {
  return {
    db_geometry_type: "GeometryType",
    db_sublayer: "Sublayer",
    db_subsublayer: "Subsublayer",
    db_object_class: "ObjectClass",
    db_parking_type: "ParkingType",
    db_road_part: "RoadPart",
    db_icon: "Icon",
    db_poi_category: "PoiCategory",
    db_road_marking_color_type: "RoadMarkingColorType",
    db_tourist_route_type: "TouristRouteType",
    db_tourist_route_sport_track_type: "TouristRouteSportTrackType",
    db_tourist_route_color: "TouristRouteColor",
  }[propName];
}

function decodeBytes(value) {
  try {
    const text = Buffer.from(value).toString("utf8");
    if (text && !text.includes("\ufffd") && /[\p{L}\p{N}]/u.test(text)) return text;
  } catch {
    // Keep raw bytes below.
  }
  return Buffer.from(value).toString("hex");
}

function sliceStream(stream, offset, count) {
  if (typeof stream.subarray === "function") return stream.subarray(offset, offset + count);
  return stream.slice(offset, offset + count);
}

function vertexFeatureProps(vertexStreams, descriptor, vertexCount) {
  const props = {};
  for (const vertex of descriptor.vertices) {
    if (vertex.prop === 0 || vertex.prop === 1) continue;
    const stream = vertexStreams[vertex.prop];
    if (!stream) continue;
    const values = Array.from(stream, normalizeAttrValue);
    props[`vertex_prop_${vertex.prop}`] = vertexCount === 1 ? values[0] : values.join(",");
  }
  return props;
}

function makeGeometry(vertexStreams, tile, vertexCount, descriptor, geometryType) {
  const x = vertexStreams[0];
  const y = vertexStreams[1];
  if (!x || !y || x.length !== vertexCount || y.length !== vertexCount) return null;

  const coordinates = [];
  const polygonLike =
    geometryType === "polygon" ||
    (geometryType == null && vertexCount > 1 && descriptor.vertices.some((item) => item.prop === 2));
  const order = polygonLike ? polygonVertexOrder(vertexCount) : null;

  for (let index = 0; index < vertexCount; index += 1) {
    const sourceIndex = order ? order[index] : index;
    coordinates.push(tileLocalToLonLat(tile.x, tile.y, tile.z, x[sourceIndex], y[sourceIndex]));
  }

  if (coordinates.length === 1) {
    return { type: "Point", coordinates: coordinates[0] };
  }
  if (
    geometryType === "polygon" ||
    (geometryType == null &&
      (polygonLike || (coordinates.length >= 4 && sameCoord(coordinates[0], coordinates[coordinates.length - 1]))))
  ) {
    const ring = closeRing(coordinates);
    return { type: "Polygon", coordinates: [ring] };
  }
  return { type: "LineString", coordinates };
}

function polygonVertexOrder(length) {
  return Array.from({ length }, (_, index) => reorderPolygonIndex(index, length));
}

function reorderPolygonIndex(index, length) {
  return index === 0 ? 0 : Math.min(index * 2 - 1, (length - index) * 2);
}

function closeRing(coordinates) {
  if (!coordinates.length) return coordinates;
  const first = coordinates[0];
  const last = coordinates[coordinates.length - 1];
  return sameCoord(first, last) ? coordinates : [...coordinates, first];
}

function classifyFeature(geometry, context) {
  if (geometry.type === "Point") {
    return classifyPoint(context);
  }

  const metrics = geometryMetrics(geometry);
  if (geometry.type === "Polygon") return classifyArea(metrics, context);
  if (looksLikeRoadMarking(context)) return "immersiveLine";
  if (looksLikeRail(context)) return "rail";
  if (looksLikeImmersiveLine(context)) return "immersiveLine";
  if (looksLikeWalkway(context)) return "walkway";
  if (looksLikeRoadOutline(context)) return "roadOutline";
  if (looksLikeRoad(metrics, context)) return "road";
  return "other";
}

function classifyPoint(context) {
  const attrs = context.formattedAttrs || {};
  const sublayer = String(attrs.db_sublayer || "");
  const objectClass = String(attrs.db_object_class || "");
  if (/model_tree_shrubs_point/i.test(sublayer)) return "bush";
  if (/model_tree_/i.test(sublayer)) return "tree";
  if (/Point3DEntity/i.test(sublayer)) return "modelPoint";
  if (/PointMarkings_/i.test(sublayer)) return "roadMarkingPoint";
  if (/Bench|sun_lounger|umbrella/i.test(sublayer) || /^bench$/i.test(objectClass)) return "streetFurniture";
  if (/Lamppost/i.test(sublayer)) return "lightingPoint";
  if (/Traffic_light|Gate|Barrier/i.test(sublayer) || /traffic_light|barrier|gate/i.test(objectClass)) {
    return "trafficControlPoint";
  }
  if (/Parking|Parking_bike/i.test(sublayer) || /poi_parking/i.test(objectClass)) return "parkingPoint";
  if (/Transport_.*stop|Transport_stop/i.test(sublayer)) return "transportStopPoint";
  if (/House_number|Building_caption|Square_caption|Other_caption_point/i.test(sublayer)) return "labelPoint";
  if (/Anchor|Floor_sight/i.test(sublayer)) return "floorPoint";
  if (/fountain/i.test(objectClass)) return "fountainPoint";
  // Monuments only: commemorative art / markers. Do not use broad tokens like `landmark`
  // or `decorative_building` here — they tag shops/restaurants and route before POI/sight.
  if (/monument|sculpture|commemorative_plaque|street_art/i.test(objectClass)) {
    return "monumentPoint";
  }
  if (/swing|playground|sport_equipment|workout_place|skate_park|stage|park|viewing_point|helicopter_landing_pad/i.test(objectClass)) {
    return "recreationPoint";
  }
  if (/free_wifi|emergency_button|bridge|point_of_interest|memes/i.test(objectClass)) return "sightPoint";
  if (/Poi|POI|poi_|L1_Poi_category|New_categories_poi/i.test(sublayer) || /^poi_/i.test(objectClass)) return "poiPoint";
  if (/sight|landmark|monument|sculpture|fountain|plaque|playground|street_art|viewing_point|park|bridge/i.test(sublayer) || /landmark|monument|sculpture|fountain|playground|swing|park|bridge/i.test(objectClass)) {
    return "sightPoint";
  }
  return "point";
}

function classifyArea(metrics, context) {
  if (looksLikeBuilding(metrics, context)) return "building";
  if (looksLikeRoadMarking(context)) return "immersiveArea";
  if (looksLikeRoadShape(context)) return "roadShape";
  const sortedArea = sortedAreaCategory(context);
  if (sortedArea) return sortedArea;
  if (looksLikeWalkway(context)) return "pedestrianArea";
  if (looksLikeImmersiveRoadArea(context)) return "immersiveRoad";
  if (looksLikeImmersiveArea(context)) return "immersiveArea";
  return "area";
}

function geometryMetrics(geometry) {
  const coords =
    geometry.type === "Polygon" ? geometry.coordinates[0] : geometry.coordinates;
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  let length = 0;
  for (let index = 0; index < coords.length; index += 1) {
    const [lng, lat] = coords[index];
    b[0] = Math.min(b[0], lng);
    b[1] = Math.min(b[1], lat);
    b[2] = Math.max(b[2], lng);
    b[3] = Math.max(b[3], lat);
    if (index > 0) length += haversineMeters(coords[index - 1], coords[index]);
  }
  const width = haversineMeters([b[0], b[1]], [b[2], b[1]]);
  const height = haversineMeters([b[0], b[1]], [b[0], b[3]]);
  const area = width * height;
  return { coords, width, height, area, length, vertexCount: coords.length };
}

function looksLikeBuilding(metrics, context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  if (!/(^|_)(administrative|dwelling|private|school|preschool|technical|floor_plan)_house(_|$)|house_roof|building_model/i.test(sublayer)) return false;
  if (/caption|entrance|address_point/i.test(sublayer)) return false;
  if (metrics.area < 8) return false;
  return true;
}

function looksLikeRoad(metrics, context) {
  const attrs = context.formattedAttrs || {};
  const sublayer = String(attrs.db_sublayer || "");
  if (looksLikeRail(context)) return false;
  if (looksLikeWalkway(context)) return false;
  if (
    /caption|parking_line|quarter|house|roof|flowerbed|forest|water|shore|floor|wall|fence|tourist|bus_line|bridge_line|immersive_park_line/i.test(
      sublayer,
    )
  ) {
    return false;
  }
  if (/road|street|driveway|passage|roadbed/i.test(sublayer)) {
    return true;
  }
  return false;
}

function looksLikeRoadOutline(context) {
  const attrs = context.formattedAttrs || {};
  const sublayer = String(attrs.db_sublayer || "");
  const roadPart = String(attrs.db_road_part || "");
  return (
    /^Roadbed_outline/i.test(sublayer) ||
    /^border_/i.test(roadPart) ||
    /_overpasses|_underpasses/i.test(sublayer)
  );
}

function looksLikeRail(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /tram|rail|railway/i.test(sublayer);
}

function looksLikeRoadMarking(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /^(LinearMarking|PointMarkings|PolygonMarkings)_/i.test(sublayer);
}

function looksLikeRoadShape(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /(^|_)Roadbed$|_road_area|Parking_road_area/i.test(sublayer);
}

function sortedAreaCategory(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  const roadPart = String(context.formattedAttrs?.db_road_part || "");
  if (/Immersive_park_polygon_green/i.test(sublayer)) {
    return roadPart === "roadbed_flat" ? "greenRoadbedArea" : "flowerbedArea";
  }
  if (/Flowerbed_quarter/i.test(sublayer)) {
    return roadPart === "roadbed_flat" ? "greenRoadbedArea" : "flowerbedArea";
  }
  if (/Forest_quarter|Internal_forest_quarter/i.test(sublayer)) {
    return roadPart === "roadbed_flat" ? "greenRoadbedArea" : "forestArea";
  }
  if (/Area_of_interest|Supplementary_quarter/i.test(sublayer) && roadPart === "roadbed_flat") {
    return "greenRoadbedArea";
  }
  if (/Water_area/i.test(sublayer)) {
    return "waterArea";
  }
  if (/Shore/i.test(sublayer)) {
    return "shoreArea";
  }
  if (/Parking_area/i.test(sublayer)) {
    return "parkingArea";
  }
  if (
    /^(Organizations_area|Foodcourt_|Floor_|Hall_|Atrium_|Technical_area_)/i.test(sublayer)
  ) {
    return "indoorArea";
  }
  if (/(^|_)(Administrative|Technical|Dwelling|School|Floor_plan)_house(_roof)?$/i.test(sublayer)) {
    return "building";
  }
  if (/Administrative_district|Administrative_quarter|Region|Area_of_interest|Supplementary_quarter/i.test(sublayer)) {
    return "adminArea";
  }
  if (/Sport_place|Sport_quarter/i.test(sublayer)) {
    return "sportArea";
  }
  if (/Bridge_area|Kiosk/i.test(sublayer)) {
    return "miscArea";
  }
  return null;
}

function looksLikeStyledGreenFillFeature(feature) {
  const props = feature.properties || {};
  const sublayer = String(props.db_sublayer || "");
  if (props.category === "greenRoadbedArea" || props.category === "flowerbedArea" || props.category === "forestArea") {
    return false;
  }
  return (
    /^Pedestrian_quarter$/i.test(sublayer) ||
    /^Sport_quarter$/i.test(sublayer) ||
    /^Sport_place$/i.test(sublayer) ||
    /^Immersive_park_polygon_(football|tennis)$/i.test(sublayer)
  );
}

function isPathFillCrossingFeature(feature) {
  const sublayer = String(feature.properties?.db_sublayer || "");
  return /^Pedestrian_road_zebra$/i.test(sublayer);
}

function isBridgeAreaFeature(feature) {
  return /^Bridge_area$/i.test(String(feature.properties?.db_sublayer || ""));
}

function isKioskAreaFeature(feature) {
  return /^Kiosk$/i.test(String(feature.properties?.db_sublayer || ""));
}

function isOverpassFeature(feature) {
  const props = feature.properties || {};
  const text = `${props.db_sublayer || ""} ${props.db_road_part || ""} ${props.road_elevation_kind || ""}`;
  return /overpass|overground|bridge/i.test(text);
}

function isUnderpassFeature(feature) {
  const props = feature.properties || {};
  const text = `${props.db_sublayer || ""} ${props.db_road_part || ""} ${props.road_elevation_kind || ""}`;
  return /underpass|underground|tunnel/i.test(text);
}

function isPedestrianGradeSeparatedFeature(feature) {
  const sublayer = String(feature.properties?.db_sublayer || "");
  return /^Pedestrian_road_(overground|underground|bridge)$/i.test(sublayer);
}

function isImmersivePedestrianMarkingArea(feature) {
  const props = feature.properties || {};
  const sublayer = String(props.db_sublayer || "");
  return (
    props.marking_style === "pedestrian_crossing" ||
    /^PolygonMarkings_pedestrian_crossing$/i.test(sublayer)
  );
}

function isImmersiveSafetyIslandMarkingArea(feature) {
  const props = feature.properties || {};
  const sublayer = String(props.db_sublayer || "");
  return (
    props.marking_style === "safety_island" ||
    /^PolygonMarkings_save_island_strokes$/i.test(sublayer)
  );
}

const MERCATOR_R = 6378137;

function lonLatToMeters(coord) {
  const lng = Number(coord[0]);
  const lat = Number(coord[1]);
  const x = MERCATOR_R * lng * Math.PI / 180;
  const y = MERCATOR_R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
  return [x, y];
}

function metersToLonLat(point) {
  const lng = point[0] / MERCATOR_R * 180 / Math.PI;
  const lat = (2 * Math.atan(Math.exp(point[1] / MERCATOR_R)) - Math.PI / 2) * 180 / Math.PI;
  return [round(lng), round(lat)];
}

function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1]];
}

function vecCross(a, b) {
  return a[0] * b[1] - a[1] * b[0];
}

function bboxContainsPoint(bbox, point, pad = 0) {
  return point[0] >= bbox[0] - pad && point[0] <= bbox[2] + pad && point[1] >= bbox[1] - pad && point[1] <= bbox[3] + pad;
}

function bboxOfMeterRings(rings) {
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings) {
    for (const point of ring) {
      bbox[0] = Math.min(bbox[0], point[0]);
      bbox[1] = Math.min(bbox[1], point[1]);
      bbox[2] = Math.max(bbox[2], point[0]);
      bbox[3] = Math.max(bbox[3], point[1]);
    }
  }
  return bbox;
}

function pointInMeterRing(point, ring) {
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

function pointInMeterPolygon(point, polygon) {
  if (!polygon.rings.length || !pointInMeterRing(point, polygon.rings[0])) return false;
  for (let index = 1; index < polygon.rings.length; index += 1) {
    if (pointInMeterRing(point, polygon.rings[index])) return false;
  }
  return true;
}

function meterPolygonFromFeature(feature) {
  if (feature.geometry?.type !== "Polygon") return null;
  const rings = (feature.geometry.coordinates || [])
    .map((ring) => ring.map(lonLatToMeters))
    .filter((ring) => ring.length >= 4);
  if (!rings.length) return null;
  return {
    rings,
    bbox: bboxOfMeterRings(rings),
    props: feature.properties || {},
  };
}

function roadPolygonForPoint(point, roadPolygons) {
  for (const polygon of roadPolygons) {
    if (!bboxContainsPoint(polygon.bbox, point, 1.0)) continue;
    if (pointInMeterPolygon(point, polygon)) return polygon;
  }
  return null;
}

function roadRayIntervalForPoint(point, direction, roadPolygons) {
  let best = null;
  for (const polygon of roadPolygons) {
    if (!bboxContainsPoint(polygon.bbox, point, 60.0)) continue;
    const interval = rayIntervalThroughMeterPolygon(point, direction, polygon);
    const fallback = interval || rayIntervalThroughBBox(point, direction, polygon.bbox);
    if (!fallback) continue;
    const width = fallback[1] - fallback[0];
    if (width < 0.45 || width > 45.0) continue;
    if (!best || width < best.width) best = { interval: fallback, width };
  }
  return best?.interval || null;
}

function rayIntervalThroughBBox(point, direction, bbox) {
  const corners = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
    [bbox[0], bbox[3]],
  ];
  const projections = corners.map((corner) => (corner[0] - point[0]) * direction[0] + (corner[1] - point[1]) * direction[1]);
  return [Math.min(...projections), Math.max(...projections)];
}

function rayIntervalThroughMeterPolygon(point, direction, polygon) {
  const hits = [];
  for (const ring of polygon.rings) {
    for (let index = 1; index < ring.length; index += 1) {
      const a = ring[index - 1];
      const b = ring[index];
      const segment = vecSub(b, a);
      const denom = vecCross(direction, segment);
      if (Math.abs(denom) < 1e-9) continue;
      const ap = vecSub(a, point);
      const t = vecCross(ap, segment) / denom;
      const u = vecCross(ap, direction) / denom;
      if (u >= -1e-6 && u <= 1 + 1e-6) hits.push(t);
    }
  }
  hits.sort((a, b) => a - b);
  let best = null;
  for (let index = 0; index < hits.length - 1; index += 2) {
    const a = hits[index];
    const b = hits[index + 1];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b - a < 0.45) continue;
    const distanceToZero = a <= 0 && b >= 0 ? 0 : Math.min(Math.abs(a), Math.abs(b));
    if (!best || distanceToZero < best.distanceToZero) {
      best = { interval: [a, b], distanceToZero };
    }
  }
  return best?.interval || null;
}

function derivedFeatureProps(attrs, category) {
  const sublayer = String(attrs.db_sublayer || "");
  const props = {};
  if (/^LinearMarking_/i.test(sublayer)) {
    props.marking_kind = "linear";
    props.marking_style = roadMarkingStyle(sublayer);
  } else if (/^PolygonMarkings_/i.test(sublayer)) {
    props.marking_kind = "polygon";
    props.marking_style = roadMarkingStyle(sublayer);
  } else if (/^PointMarkings_/i.test(sublayer)) {
    props.marking_kind = "point";
    props.marking_style = roadMarkingStyle(sublayer);
  }
  if (category === "roadShape") {
    props.road_shape = true;
    props.road_shape_kind = sublayer.replace(/_?Roadbed$/i, "") || sublayer;
  }
  if (["road", "roadShape", "roadOutline", "walkway"].includes(category)) {
    Object.assign(props, roadSeparationProps(attrs, category));
  }
  if (category === "pedestrianArea") {
    props.surface_material = pedestrianSurfaceMaterial(sublayer);
  }
  return props;
}

function parseTierValues(value) {
  const s = String(value || "");
  const chunks = s.match(/[0-9a-f]{8}/gi) || [];
  return chunks.map((chunk) => {
    const buffer = Buffer.from(chunk, "hex");
    return buffer.readInt32LE(0);
  });
}

function firstNonZeroTier(value) {
  const tiers = parseTierValues(value);
  const picked = tiers.find((item) => item !== 0 && item !== -1);
  return picked == null ? 0 : picked;
}

function roadElevationKind(attrs) {
  const sublayer = String(attrs.db_sublayer || "");
  const roadPart = String(attrs.db_road_part || "");
  const text = `${sublayer} ${roadPart}`;
  if (/underpass|tunnel/i.test(text)) return "tunnel";
  if (/overpass|bridge/i.test(text)) return "overpass";
  return "flat";
}

function roadSeparationProps(attrs, category) {
  const tiers = parseTierValues(attrs.db_tiers);
  const tier = firstNonZeroTier(attrs.db_tiers);
  const zLevel = Number(attrs.traffic_road_z_level || attrs.db_segment_level || 0) || 0;
  const kind = roadElevationKind(attrs);
  return {
    road_grade_separated: kind !== "flat" || tier !== 0 || zLevel !== 0,
    road_elevation_kind: kind,
    road_tier_values: tiers,
    road_tier_index: tier,
    road_z_level: zLevel,
    road_separation_layer: `${kind}:${tier}:${zLevel}`,
    road_outline: category === "roadOutline",
  };
}

function pedestrianSurfaceMaterial(sublayer) {
  if (/stone/i.test(sublayer)) return "stone";
  if (/asphalt/i.test(sublayer)) return "asphalt";
  if (/sand/i.test(sublayer)) return "sand";
  if (/gravel/i.test(sublayer)) return "gravel";
  if (/wood/i.test(sublayer)) return "wood";
  if (/ground/i.test(sublayer)) return "ground";
  if (/island/i.test(sublayer)) return "island";
  if (/Pedestrian_quarter/i.test(sublayer)) return "tile";
  return "pedestrian";
}

function looksLikeOutdoorBeigeGround(feature) {
  const sublayer = String(feature.properties?.db_sublayer || "");
  if (!/^(Organizations_area|Foodcourt_|Floor_|Hall_|Atrium_|Technical_area_)/i.test(sublayer)) return false;
  if (/walls|roof/i.test(sublayer)) return false;
  return /ground|island/i.test(sublayer);
}

function roadMarkingStyle(sublayer) {
  if (/Broken|Intermittent/i.test(sublayer)) return "broken";
  if (/Double/i.test(sublayer)) return "double";
  if (/Solid/i.test(sublayer)) return "solid";
  if (/StopLine/i.test(sublayer)) return "stop_line";
  if (/Stop$/i.test(sublayer)) return "stop";
  if (/TramStop/i.test(sublayer)) return "tram_stop";
  if (/ParkingPlaces/i.test(sublayer)) return "parking_places";
  if (/save_island/i.test(sublayer)) return "safety_island";
  if (/pedestrian_crossing/i.test(sublayer)) return "pedestrian_crossing";
  if (/lane_directions/i.test(sublayer)) return "lane_direction";
  if (/ParkingHandicapped/i.test(sublayer)) return "parking_handicapped";
  return "other";
}

function looksLikeImmersiveRoadArea(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /^immersive_park_polygon_(road|bike)$/i.test(sublayer);
}

function looksLikeImmersiveArea(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /^immersive_park_polygon_/i.test(sublayer);
}

function looksLikeImmersiveLine(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /^immersive_park_line_/i.test(sublayer);
}

function looksLikeWalkway(context) {
  const sublayer = String(context.formattedAttrs?.db_sublayer || "");
  return /pedestrian|zebra|crosswalk|sidewalk|stairs|park_path|footpath|walkway|bike_road/i.test(
    sublayer,
  );
}

function estimateWayWidthMeters(feature) {
  const props = feature.properties || {};
  const sublayer = String(props.db_sublayer || "");
  if (/zebra|crosswalk/i.test(sublayer)) return 4.5;
  if (/stairs/i.test(sublayer)) return 2.4;
  if (/park_path/i.test(sublayer)) return 2.2;
  if (/pedestrian/i.test(sublayer)) return 3.0;
  if (/tram|rail|railway/i.test(sublayer)) return 3.0;
  if (/magistral|federal|highway/i.test(sublayer)) return 18.0;
  if (/main_road|main_street/i.test(sublayer)) return 14.0;
  if (/internal_road/i.test(sublayer)) return 2.75;
  if (/other_road|driveway|passage|uncovered_road/i.test(sublayer)) return 3.25;
  return props.category === "walkway" ? 2.6 : 7.0;
}

function isYardRoadSurfaceCandidate(feature) {
  const sublayer = String(feature.properties?.db_sublayer || "");
  if (/main_road|magistral|roadbed_outline|segmental_road/i.test(sublayer)) return false;
  return /internal_road|other_road|driveway|passage|uncovered_road/i.test(sublayer);
}

function semanticText(context) {
  const attrs = context.formattedAttrs || {};
  return [
    attrs.db_sublayer,
    attrs.db_subsublayer,
    attrs.db_object_class,
    attrs.db_geometry_type,
    attrs.db_parking_type,
    attrs.db_road_part,
  ]
    .filter(Boolean)
    .join(" ");
}

function categoryColor(category) {
  return {
    road: "#16a34a",
    roadOutline: "#38bdf8",
    roadSurface: "#15803d",
    rail: "#9333ea",
    walkway: "#06b6d4",
    walkwaySurface: "#0891b2",
    pedestrianArea: "#22d3ee",
    tileArea: "#e9e5d6",
    immersiveRoad: "#0f766e",
    immersiveLine: "#f97316",
    immersiveArea: "#84cc16",
    immersivePedestrianArea: "#ffffff",
    immersiveAreaOther: "#84cc16",
    roadMarksFinal: "#ff7a00",
    roadOverpassBaseArea: "#38bdf8",
    roadUnderpassBaseArea: "#0f172a",
    pedOverpassBaseArea: "#facc15",
    pedUnderpassBaseArea: "#7c3aed",
    underpassArea: "#7c3aed",
    roadShape: "#6b7280",
    greenArea: "#65a30d",
    flowerbedArea: "#84cc16",
    forestArea: "#15803d",
    greenRoadbedArea: "#bef264",
    waterArea: "#0ea5e9",
    shoreArea: "#c7e7ef",
    parkingArea: "#64748b",
    indoorArea: "#c084fc",
    looseBuildingArea: "#ca8a04",
    adminArea: "#94a3b8",
    sportArea: "#22c55e",
    miscArea: "#78716c",
    bridgeArea: "#94a3b8",
    kioskArea: "#c084fc",
    building: "#eab308",
    tree: "#dc2626",
    bush: "#2563eb",
    streetFurniture: "#92400e",
    lightingPoint: "#facc15",
    trafficControlPoint: "#ef4444",
    parkingPoint: "#60a5fa",
    transportStopPoint: "#2563eb",
    labelPoint: "#64748b",
    floorPoint: "#c084fc",
    poiPoint: "#7c3aed",
    sightPoint: "#f97316",
    fountainPoint: "#38bdf8",
    monumentPoint: "#fb923c",
    recreationPoint: "#22c55e",
    modelPoint: "#a855f7",
    roadMarkingPoint: "#ffffff",
    point: "#7c3aed",
    area: "#a3e635",
    other: "#64748b",
  }[category] || "#64748b";
}

function haversineMeters(a, b) {
  const radius = 6371008.8;
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const dLat = lat2 - lat1;
  const dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(h));
}

function sameCoord(a, b) {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

function tileLocalToLonLat(tileX, tileY, zoom, localX, localY) {
  const n = 2 ** zoom;
  const x = (tileX + localX / EXTENT) / n;
  // VT request Y is TMS/flipped. ROFL local Y is measured in that same south-up tile
  // space, so invert it when converting back to WebMercator's north-down Y.
  const y = (n - 1 - tileY + (1 - localY / EXTENT)) / n;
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

function tokenHexToMetatileHash(tokenHex) {
  if (!tokenHex) return null;
  const bytes = Buffer.from(tokenHex, "hex");
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  return value.toString();
}

function loadMetatiles() {
  const metatiles = {};
  for (const [tokenHex, fileName] of Object.entries(METATILE_FILES)) {
    const filePath = path.join(decodedDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    metatiles[tokenHex] = {
      ...raw,
      reverseDictionaries: reverseDictionaries(raw.enumerationValues || {}),
    };
  }
  for (const fileName of fs.readdirSync(decodedDir)) {
    const match = fileName.match(/^metatile-([0-9a-f]{12})\.json$/i);
    if (!match) continue;
    const tokenHex = match[1].toLowerCase();
    if (metatiles[tokenHex]) continue;
    const raw = JSON.parse(fs.readFileSync(path.join(decodedDir, fileName), "utf8"));
    metatiles[tokenHex] = {
      ...raw,
      reverseDictionaries: reverseDictionaries(raw.enumerationValues || {}),
    };
  }
  return metatiles;
}

function reverseDictionaries(dictionaries) {
  const out = {};
  for (const [name, dictionary] of Object.entries(dictionaries)) {
    out[name] = {};
    for (const [key, value] of Object.entries(dictionary)) {
      out[name][value] = key;
    }
  }
  return out;
}

function parseRofl(buffer, tile, layerMeta) {
  const reader = new Reader(buffer);
  const magic = reader.readU32();
  if (magic !== MAGIC_ROFL) throw new Error("Not a ROFL payload");
  const version = reader.readU16();
  reader.readU16();
  if (![2, 3, 4].includes(version)) throw new Error(`Unsupported ROFL version ${version}`);
  const descriptorData = parseDescriptors(reader, version);
  const streamData = parseStreams(reader);
  const parsed = { version, ...descriptorData, ...streamData };
  return {
    version,
    descriptorCount: descriptorData.descriptorCount,
    streamCount: streamData.streams.length,
    features: parseFeatures(reader, parsed, tile, layerMeta),
    descriptors: descriptorData.descriptors,
    streamTypes: Array.from(streamData.types),
    streamLengths: Array.from(streamData.lengths),
  };
}

function main() {
  const allFeatures = [];
  const report = [];
  const metatiles = loadMetatiles();
  const seenLayerKeys = new Set();

  for (const vt of summary.vt) {
    const tile = getTile(vt);
    if (!tile || tile.z < MIN_TILE_Z) continue;
    for (const layer of vt.layers) {
      if (!layer.roflFile) continue;
      const layerKey = [
        tile.x,
        tile.y,
        tile.z,
        layer.layerCode,
        layer.tokenHex,
        layer.scaleOrZoom,
      ].join("|");
      if (seenLayerKeys.has(layerKey)) {
        continue;
      }
      seenLayerKeys.add(layerKey);
      const filePath = path.join(decodedDir, layer.roflFile);
      const buffer = fs.readFileSync(filePath);
      const meta = {
        captureId: vt.id,
        layerIndex: layer.index,
        layerKind: layer.rofl?.uint32At8,
        layerCode: layer.layerCode,
        scaleOrZoom: layer.scaleOrZoom,
        metatileHash: tokenHexToMetatileHash(layer.tokenHex),
        metatile: metatiles[layer.tokenHex],
      };
      try {
        const decoded = parseRofl(buffer, tile, meta);
        pushAll(allFeatures, decoded.features);
        report.push({
          ...meta,
          file: layer.roflFile,
          version: decoded.version,
          descriptorCount: decoded.descriptorCount,
          streamCount: decoded.streamCount,
          featureCount: decoded.features.length,
          geometryTypes: countBy(decoded.features, (feature) => feature.geometry.type),
          streamTypes: decoded.streamTypes,
          streamLengths: decoded.streamLengths,
          descriptors: decoded.descriptors.slice(0, 12),
        });
      } catch (error) {
        report.push({ ...meta, file: layer.roflFile, error: error.message });
      }
    }
  }

  const modelPointCoordKeys = new Set();
  for (const feature of allFeatures) {
    if (feature.geometry?.type === "Point" && feature.properties?.category === "modelPoint") {
      const k = modelPointStreetDedupCoordKey(feature.geometry.coordinates);
      if (k) modelPointCoordKeys.add(k);
    }
  }
  let suppressedStreetFurnitureDupOfModelPoint = 0;
  const keptFeatures = [];
  for (const feature of allFeatures) {
    if (feature.geometry?.type === "Point" && feature.properties?.category === "streetFurniture") {
      const k = modelPointStreetDedupCoordKey(feature.geometry.coordinates);
      if (k && modelPointCoordKeys.has(k)) {
        suppressedStreetFurnitureDupOfModelPoint += 1;
        continue;
      }
    }
    keptFeatures.push(feature);
  }
  allFeatures.length = 0;
  pushAll(allFeatures, keptFeatures);
  report.push({
    postProcess: true,
    suppressed_streetFurniture_duplicate_of_modelPoint: suppressedStreetFurnitureDupOfModelPoint,
  });

  writeFeatureCollection(path.join(decodedDir, "rofl-stream-decoded.geojson"), allFeatures);
  const buildingTriangles = allFeatures.filter((feature) => feature.properties.category === "building");
  const buildingBoundaries = dissolvePolygonBoundaries(buildingTriangles);
  const roadSurfaces = bufferWayFeatures(
    allFeatures.filter(
      (feature) => feature.properties.category === "road" && isYardRoadSurfaceCandidate(feature),
    ),
    "roadSurface",
  );
  const walkwaySurfaces = bufferWayFeatures(
    allFeatures.filter((feature) => feature.properties.category === "walkway"),
    "walkwaySurface",
  );
  const rawWalkwaySurfaces = walkwaySurfaces;
  const finalWalkwaySurfaces = rawWalkwaySurfaces.filter((feature) => !isPathFillCrossingFeature(feature));
  const tileAreas = allFeatures
    .filter(
      (feature) =>
        feature.properties.category === "pedestrianArea" || looksLikeOutdoorBeigeGround(feature),
    )
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "tileArea",
        category_color: categoryColor("tileArea"),
        original_category: feature.properties.category,
        surface_material:
          feature.properties.surface_material || pedestrianSurfaceMaterial(feature.properties.db_sublayer || ""),
      },
    }));
  const styledGreenFillFeatures = allFeatures
    .filter(looksLikeStyledGreenFillFeature)
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "greenRoadbedArea",
        category_color: categoryColor("greenRoadbedArea"),
        derived_green_fill: true,
        original_category: feature.properties.category,
      },
    }));
  const greenRoadbedFeatures = [
    ...allFeatures.filter((feature) => feature.properties.category === "greenRoadbedArea"),
    ...styledGreenFillFeatures,
  ];
  const rejectedGreenRoadbedFeatures = [];
  const roadShapeBaseFeatures = [
    ...allFeatures.filter((feature) =>
      ["roadShape", "parkingArea", "immersiveRoad"].includes(feature.properties.category),
    ),
    ...roadSurfaces,
  ];
  const roadPolygonsForMarkingClip = roadShapeBaseFeatures
    .map(meterPolygonFromFeature)
    .filter(Boolean);
  const zebraClipStats = {
    sourceFeatures: 0,
    stripeCandidates: 0,
    clippedIntervals: 0,
    rejectedNoRoadInterval: 0,
    rejectedTooShort: 0,
    produced: 0,
    roadPolygons: roadPolygonsForMarkingClip.length,
  };
  const zebraCrossingFeatures = zebraStripeFeatures(
    allFeatures.filter((feature) => isPathFillCrossingFeature(feature)),
    roadPolygonsForMarkingClip,
    zebraClipStats,
  );
  report.push({ postProcess: true, zebraClipStats });
  const miscFeatures = allFeatures.filter((feature) => feature.properties.category === "miscArea");
  const roadOutlineFeatures = allFeatures.filter((feature) => feature.properties.category === "roadOutline");
  const walkwayFeatures = allFeatures.filter((feature) => feature.properties.category === "walkway");
  const roadOverpassEdgeAreaFeatures = roadOutlineFeatures
    .filter(isOverpassFeature)
    .flatMap((feature) =>
      bufferLineFeature(feature, "roadOverpassBaseArea", 1.25, {
        final_layer: "roadOverpassBaseArea",
        base_source: "road_edges",
      }),
    );
  const roadOverpassBaseAreaFeatures = roadShapeBaseFeatures
    .filter((feature) => feature.geometry?.type === "Polygon" && isOverpassFeature(feature))
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "roadOverpassBaseArea",
        category_color: categoryColor("roadOverpassBaseArea"),
        final_layer: "roadOverpassBaseArea",
        base_source: "road_surface",
      },
    }));
  const roadUnderpassBaseAreaFeatures = roadOutlineFeatures
    .filter(isUnderpassFeature)
    .flatMap((feature) =>
      bufferLineFeature(feature, "roadUnderpassBaseArea", 1.25, {
        final_layer: "roadUnderpassBaseArea",
        base_source: "road_edges",
      }),
    );
  const pedestrianOverpassFeatures = walkwayFeatures.filter(
    (feature) => isPedestrianGradeSeparatedFeature(feature) && isOverpassFeature(feature),
  ).map((feature) => ({
    ...feature,
    properties: {
      ...feature.properties,
      category: "pedestrianOverpass",
      category_color: categoryColor("pedOverpassBaseArea"),
      final_layer: "pedestrianOverpass",
    },
  }));
  const pedestrianUnderpassFeatures = walkwayFeatures.filter(
    (feature) => isPedestrianGradeSeparatedFeature(feature) && isUnderpassFeature(feature),
  ).map((feature) => ({
    ...feature,
    properties: {
      ...feature.properties,
      category: "pedestrianUnderpass",
      category_color: categoryColor("pedUnderpassBaseArea"),
      final_layer: "pedestrianUnderpass",
    },
  }));
  const pedOverpassBaseAreaFeatures = pedestrianOverpassFeatures.flatMap((feature) =>
    bufferLineFeature(feature, "pedOverpassBaseArea", Math.max(2.4, estimateWayWidthMeters(feature)), {
      final_layer: "pedOverpassBaseArea",
      base_source: "pedestrian_edges",
    }),
  );
  const pedUnderpassBaseAreaFeatures = pedestrianUnderpassFeatures.flatMap((feature) =>
    bufferLineFeature(feature, "pedUnderpassBaseArea", Math.max(2.4, estimateWayWidthMeters(feature)), {
      final_layer: "pedUnderpassBaseArea",
      base_source: "pedestrian_edges",
    }),
  );
  const bridgeAreaFeatures = miscFeatures
    .filter(isBridgeAreaFeature)
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "bridgeArea",
        category_color: categoryColor("bridgeArea"),
        final_layer: "bridgeArea",
      },
    }));
  const bridgeBaseAreaFeatures = [
    ...bridgeAreaFeatures,
    ...roadOverpassBaseAreaFeatures,
  ].map((feature) => ({
    ...feature,
    properties: {
      ...feature.properties,
      category: "bridgeArea",
      category_color: categoryColor("bridgeArea"),
      final_layer: "bridgeArea",
      bridge_base_source: feature.properties?.base_source || feature.properties?.db_sublayer || "bridge_area",
    },
  }));
  const underpassAreaFeatures = roadUnderpassBaseAreaFeatures.map((feature) => ({
    ...feature,
    properties: {
      ...feature.properties,
      category: "underpassArea",
      category_color: categoryColor("underpassArea"),
      final_layer: "underpassArea",
      underpass_base_source: feature.properties?.base_source || feature.properties?.db_sublayer || "underpass",
    },
  }));
  const kioskAreaFeatures = miscFeatures
    .filter(isKioskAreaFeature)
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "kioskArea",
        category_color: categoryColor("kioskArea"),
        final_layer: "kioskArea",
      },
    }));
  const immersiveFeatures = allFeatures.filter((feature) => feature.properties.category === "immersiveArea");
  const immersivePedestrianAreaFeatures = immersiveFeatures
    .filter(isImmersivePedestrianMarkingArea)
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "immersivePedestrianArea",
        category_color: categoryColor("immersivePedestrianArea"),
        final_layer: "immersivePedestrianArea",
      },
    }));
  const immersiveSafetyIslandAreaFeatures = immersiveFeatures
    .filter(isImmersiveSafetyIslandMarkingArea)
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "roadMarksFinal",
        category_color: categoryColor("roadMarksFinal"),
        final_layer: "roadMarksFinal",
        source_final_part: "safety_island_hatches",
      },
    }));
  const immersiveAreaOtherFeatures = immersiveFeatures
    .filter((feature) => !isImmersivePedestrianMarkingArea(feature))
    .map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        category: "immersiveAreaOther",
        category_color: categoryColor("immersiveAreaOther"),
        final_layer: "immersiveAreaOther",
      },
    }));
  const roadMarksFinalFeatures = [
    ...allFeatures
      .filter((feature) => feature.properties.category === "immersiveLine")
      .map((feature) => ({
        ...feature,
        properties: {
          ...feature.properties,
          category: "roadMarksFinal",
          category_color: categoryColor("roadMarksFinal"),
          final_layer: "roadMarksFinal",
          source_final_part: "road_marks",
        },
      })),
    ...allFeatures
      .filter((feature) => feature.properties.category === "roadMarkingPoint")
      .map((feature) => ({
        ...feature,
        properties: {
          ...feature.properties,
          category: "roadMarksFinal",
          category_color: categoryColor("roadMarksFinal"),
          final_layer: "roadMarksFinal",
          source_final_part: "marks",
        },
      })),
    ...zebraCrossingFeatures,
    ...immersiveSafetyIslandAreaFeatures,
  ];
  const roadShapeCombined = roadShapeBaseFeatures.map((feature) => ({
    ...feature,
    properties: {
      ...feature.properties,
      combined_layer: "roadShape",
      combined_source_category: feature.properties.category,
    },
  }));
  report.push({
    postProcess: true,
    bridgeAreaFinal: {
      originalBridgePolygons: bridgeAreaFeatures.length,
      roadOverpassSurfacePolygons: roadOverpassBaseAreaFeatures.length,
      roadOverpassEdgeBuffersDebug: roadOverpassEdgeAreaFeatures.length,
      pedestrianOverpassBuffersExcluded: pedOverpassBaseAreaFeatures.length,
      total: bridgeBaseAreaFeatures.length,
    },
  });
  writeFeatureCollection(path.join(decodedDir, "rofl-building-triangles.geojson"), buildingTriangles);
  writeFeatureCollection(path.join(decodedDir, "rofl-road-surface.geojson"), roadSurfaces);
  writeFeatureCollection(path.join(decodedDir, "rofl-walkway-surface-raw.geojson"), rawWalkwaySurfaces);
  writeFeatureCollection(path.join(decodedDir, "rofl-walkway-surface.geojson"), finalWalkwaySurfaces);
  writeFeatureCollection(path.join(decodedDir, "rofl-tileArea.geojson"), tileAreas);
  writeFeatureCollection(path.join(decodedDir, "rofl-rejectedGreenRoadbedArea.geojson"), rejectedGreenRoadbedFeatures);
  for (const category of [
    "road",
    "roadOutline",
    "rail",
    "walkway",
    "pedestrianArea",
    "tileArea",
    "immersiveRoad",
    "immersiveLine",
    "immersiveArea",
    "immersivePedestrianArea",
    "immersiveAreaOther",
    "roadMarksFinal",
    "roadOverpassBaseArea",
    "roadUnderpassBaseArea",
    "pedOverpassBaseArea",
    "pedUnderpassBaseArea",
    "pedestrianOverpass",
    "pedestrianUnderpass",
    "underpassArea",
    "roadShape",
    "greenArea",
    "flowerbedArea",
    "forestArea",
    "greenRoadbedArea",
    "rejectedGreenRoadbedArea",
    "waterArea",
    "shoreArea",
    "parkingArea",
    "indoorArea",
    "looseBuildingArea",
    "adminArea",
    "sportArea",
    "miscArea",
    "bridgeArea",
    "kioskArea",
    "building",
    "tree",
    "bush",
    "streetFurniture",
    "lightingPoint",
    "trafficControlPoint",
    "parkingPoint",
    "transportStopPoint",
    "labelPoint",
    "floorPoint",
    "poiPoint",
    "sightPoint",
    "fountainPoint",
    "monumentPoint",
    "recreationPoint",
    "modelPoint",
    "roadMarkingPoint",
    "point",
    "area",
    "other",
  ]) {
    const specialFeatures =
      category === "building"
        ? buildingBoundaries
        : category === "roadShape"
          ? roadShapeCombined
          : category === "tileArea"
            ? tileAreas
            : category === "greenRoadbedArea"
              ? greenRoadbedFeatures
              : category === "immersivePedestrianArea"
                ? immersivePedestrianAreaFeatures
                : category === "immersiveAreaOther"
                  ? immersiveAreaOtherFeatures
                  : category === "roadMarksFinal"
                    ? roadMarksFinalFeatures
                    : category === "roadOverpassBaseArea"
                      ? roadOverpassBaseAreaFeatures
                      : category === "roadUnderpassBaseArea"
                        ? roadUnderpassBaseAreaFeatures
                        : category === "pedOverpassBaseArea"
                          ? pedOverpassBaseAreaFeatures
                          : category === "pedUnderpassBaseArea"
                            ? pedUnderpassBaseAreaFeatures
                            : category === "pedestrianOverpass"
                              ? pedestrianOverpassFeatures
                              : category === "pedestrianUnderpass"
                                ? pedestrianUnderpassFeatures
                                : category === "underpassArea"
                                  ? underpassAreaFeatures
                                  : category === "bridgeArea"
                                    ? bridgeBaseAreaFeatures
                                    : category === "kioskArea"
                                      ? kioskAreaFeatures
                                      : category === "rejectedGreenRoadbedArea"
                                        ? rejectedGreenRoadbedFeatures
                                        : null;
    writeFeatureCollection(
      path.join(decodedDir, `rofl-${category}.geojson`),
      specialFeatures || filterFeatures(allFeatures, category),
    );
  }
  fs.writeFileSync(
    path.join(decodedDir, "rofl-stream-report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(decodedDir, "rofl-sublayer-summary.json"),
    `${JSON.stringify(summarizeSublayers(allFeatures), null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(decodedRoot, "latest.json"),
    `${JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        decodedDir,
        url: `./decoded/${path.basename(decodedDir)}`,
        sourceCapture: summary.sourceFile,
      },
      null,
      2,
    )}\n`,
  );

  console.log(`ROFL stream features: ${allFeatures.length}`);
  console.log(`Report: ${path.join(decodedDir, "rofl-stream-report.json")}`);
}

function summarizeSublayers(features) {
  const counts = new Map();
  for (const feature of features) {
    const props = feature.properties || {};
    const name = props.db_sublayer || props.db_object_class || props.db_geometry_type || "(no semantic attrs)";
    const key = [
      name,
      props.category || "",
      feature.geometry?.type || "",
      props.db_geometry_type || "",
      props.db_object_class || "",
      props.db_parking_type || "",
      props.db_road_part || "",
    ].join("\u001f");
    const item =
      counts.get(key) || {
        name,
        category: props.category || null,
        geometryType: feature.geometry?.type || null,
        dbGeometryType: props.db_geometry_type || null,
        objectClass: props.db_object_class || null,
        parkingType: props.db_parking_type || null,
        roadPart: props.db_road_part || null,
        count: 0,
      };
    item.count += 1;
    counts.set(key, item);
  }
  return Array.from(counts.values()).sort((a, b) => b.count - a.count);
}

function pushAll(target, source) {
  for (const item of source) {
    target.push(item);
  }
}

function* filterFeatures(features, category) {
  for (const feature of features) {
    if (feature.properties?.category === category) {
      yield feature;
    }
  }
}

function writeFeatureCollection(filePath, features) {
  const stream = fs.createWriteStream(filePath, { encoding: "utf8" });
  stream.write('{"type":"FeatureCollection","features":[\n');
  let first = true;
  for (const feature of features) {
    if (!first) stream.write(",\n");
    stream.write(JSON.stringify(feature));
    first = false;
  }
  stream.write("\n]}\n");
  stream.end();
}

function bufferWayFeatures(features, category) {
  const out = [];
  for (const feature of features) {
    if (feature.geometry?.type !== "LineString") continue;
    const widthM = estimateWayWidthMeters(feature);
    out.push(...bufferLineFeature(feature, category, widthM));
  }
  return out;
}

function bufferLineFeature(feature, category, widthM, extraProps = {}) {
  const out = [];
  if (feature.geometry?.type !== "LineString") return out;
  const polygons = bufferLineString(feature.geometry.coordinates, widthM);
  for (const polygon of polygons) {
    out.push({
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [polygon] },
      properties: {
        ...feature.properties,
        category,
        category_color: categoryColor(category),
        width_m: widthM,
        decoder_shape: "estimated-width-buffer",
        ...extraProps,
      },
    });
  }
  return out;
}

function bufferLineString(coords, widthM) {
  if (!Array.isArray(coords) || coords.length < 2) return [];
  const midLat = (coords.reduce((sum, coord) => sum + coord[1], 0) / coords.length) * Math.PI / 180;
  const metersPerLat = 111320;
  const metersPerLon = Math.max(1, 111320 * Math.cos(midLat));
  const points = coords.map((coord) => [coord[0] * metersPerLon, coord[1] * metersPerLat]);
  const segmentNormals = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const [ax, ay] = points[index];
    const [bx, by] = points[index + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.hypot(dx, dy);
    if (length < 0.1) {
      segmentNormals.push(null);
      continue;
    }
    segmentNormals.push([-dy / length, dx / length]);
  }
  const halfWidth = widthM / 2;
  const left = [];
  const right = [];
  for (let index = 0; index < points.length; index += 1) {
    const prev = segmentNormals[index - 1];
    const next = segmentNormals[index];
    const normal =
      prev && next
        ? normalize2d([prev[0] + next[0], prev[1] + next[1]]) || next
        : next || prev;
    if (!normal) continue;
    const [x, y] = points[index];
    left.push(roundMeterCoord(x + normal[0] * halfWidth, y + normal[1] * halfWidth, metersPerLon, metersPerLat));
    right.push(roundMeterCoord(x - normal[0] * halfWidth, y - normal[1] * halfWidth, metersPerLon, metersPerLat));
  }
  if (left.length < 2 || right.length < 2) return [];
  const ring = [...left, ...right.reverse(), left[0]];
  return [ring];
}

function zebraStripeFeatures(features, roadPolygons = [], stats = null) {
  const out = [];
  for (const feature of features) {
    if (feature.geometry?.type !== "LineString") continue;
    if (stats) stats.sourceFeatures += 1;
    const coords = feature.geometry.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const points = coords.map(lonLatToMeters);
    const widthM = 4.0;
    const halfWidth = widthM / 2;
    const stripeM = 0.5;
    const gapM = 0.5;
    const stepM = stripeM + gapM;
    let stripeIndex = 0;
    for (let index = 0; index < points.length - 1; index += 1) {
      const [ax, ay] = points[index];
      const [bx, by] = points[index + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const length = Math.hypot(dx, dy);
      if (length < stripeM * 1.5) continue;
      const tx = dx / length;
      const ty = dy / length;
      const nx = -ty;
      const ny = tx;
      for (let offset = stripeM * 0.5; offset < length - stripeM * 0.5; offset += stepM) {
        if (stats) stats.stripeCandidates += 1;
        const cx = ax + tx * offset;
        const cy = ay + ty * offset;
        const center = [cx, cy];
        const minT = -halfWidth;
        const maxT = halfWidth;
        if (stats) stats.clippedIntervals += 1;
        const hx = tx * (stripeM / 2);
        const hy = ty * (stripeM / 2);
        const wx0 = nx * minT;
        const wy0 = ny * minT;
        const wx1 = nx * maxT;
        const wy1 = ny * maxT;
        const ring = [
          metersToLonLat([cx - hx + wx0, cy - hy + wy0]),
          metersToLonLat([cx + hx + wx0, cy + hy + wy0]),
          metersToLonLat([cx + hx + wx1, cy + hy + wy1]),
          metersToLonLat([cx - hx + wx1, cy - hy + wy1]),
        ];
        ring.push(ring[0]);
        out.push({
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [ring] },
          properties: {
            ...feature.properties,
            category: "roadMarksFinal",
            category_color: categoryColor("roadMarksFinal"),
            final_layer: "roadMarksFinal",
            source_final_part: "path_fill_pedestrian_crossing_zebra",
            marking_kind: "polygon",
            marking_style: "pedestrian_crossing",
            zebra_stripe: true,
            zebra_source_feature: feature.properties?.feature_index ?? null,
            zebra_stripe_index: stripeIndex,
            width_m: widthM,
            stripe_width_m: stripeM,
            stripe_gap_m: gapM,
          },
        });
        if (stats) stats.produced += 1;
        stripeIndex += 1;
      }
    }
  }
  return out;
}

function normalize2d(vector) {
  const length = Math.hypot(vector[0], vector[1]);
  if (length < 0.0001) return null;
  return [vector[0] / length, vector[1] / length];
}

function roundMeterCoord(x, y, metersPerLon, metersPerLat) {
  return [round(x / metersPerLon), round(y / metersPerLat)];
}

function looksLikeUsableGreenRoadbed(feature) {
  const metrics = polygonShapeMetrics(feature);
  if (!metrics) return false;
  const vertexCount = feature.properties?.vertex_count || feature.geometry?.coordinates?.[0]?.length || 0;
  if (metrics.areaM2 < 3) return false;
  if (metrics.rectangularity >= 0.72) return true;
  if (metrics.areaM2 >= 120 && metrics.rectangularity >= 0.62) return true;
  if (vertexCount <= 5 && metrics.areaM2 >= 16 && metrics.rectangularity >= 0.55) return true;
  return false;
}

function polygonShapeMetrics(feature) {
  const ring = feature.geometry?.coordinates?.[0];
  if (!Array.isArray(ring) || ring.length < 4) return null;
  const midLat = (ring.reduce((sum, coord) => sum + coord[1], 0) / ring.length) * Math.PI / 180;
  const metersPerLat = 111320;
  const metersPerLon = Math.max(1, 111320 * Math.cos(midLat));
  const points = ring.map((coord) => [coord[0] * metersPerLon, coord[1] * metersPerLat]);
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const bboxArea = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  const areaM2 = polygonAreaMeters(points);
  return {
    areaM2,
    rectangularity: bboxArea > 0 ? areaM2 / bboxArea : 0,
  };
}

function polygonAreaMeters(points) {
  let area = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    area += points[index][0] * points[index + 1][1] - points[index + 1][0] * points[index][1];
  }
  return Math.abs(area) / 2;
}

function dissolvePolygonBoundaries(features) {
  const groups = new Map();
  for (const feature of features) {
    if (feature.geometry?.type !== "Polygon") continue;
    const props = feature.properties || {};
    const id = props.db_id || `${props.db_sublayer}:${props.capture_id}:${props.layer_index}`;
    const height = props.db_height ?? "";
    const basisHeight = props.db_basis_height ?? "";
    const key = `${props.capture_id}:${props.metatile_hash}:${props.db_sublayer}:${id}:${height}:${basisHeight}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(feature);
  }

  const out = [];
  for (const group of groups.values()) {
    const rings = boundaryRings(group);
    for (const ring of rings) {
      out.push({
        type: "Feature",
        geometry: { type: "Polygon", coordinates: [ring] },
        properties: {
          ...group[0].properties,
          triangle_count: group.length,
          decoder_shape: "dissolved-boundary",
        },
      });
    }
  }
  return out;
}

function boundaryRings(features) {
  const edges = new Map();
  for (const feature of features) {
    const ring = feature.geometry.coordinates[0] || [];
    for (let index = 0; index < ring.length - 1; index += 1) {
      const a = coordKey(ring[index]);
      const b = coordKey(ring[index + 1]);
      if (a === b) continue;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const item = edges.get(key) || { a, b, count: 0 };
      item.count += 1;
      edges.set(key, item);
    }
  }

  const adjacency = new Map();
  for (const edge of edges.values()) {
    if (edge.count !== 1) continue;
    addAdjacent(adjacency, edge.a, edge.b);
    addAdjacent(adjacency, edge.b, edge.a);
  }

  const used = new Set();
  const rings = [];
  for (const [start, neighbors] of adjacency.entries()) {
    for (const firstNext of neighbors) {
      const firstEdge = edgeKey(start, firstNext);
      if (used.has(firstEdge)) continue;
      const ring = [start];
      let prev = start;
      let current = firstNext;
      used.add(firstEdge);

      for (let guard = 0; guard < 20000; guard += 1) {
        ring.push(current);
        if (current === start) break;
        const next = (adjacency.get(current) || []).find((candidate) => {
          return candidate !== prev && !used.has(edgeKey(current, candidate));
        });
        if (!next) break;
        used.add(edgeKey(current, next));
        prev = current;
        current = next;
      }

      if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) {
        rings.push(ring.map(parseCoordKey));
      }
    }
  }
  return rings;
}

function addAdjacent(adjacency, from, to) {
  if (!adjacency.has(from)) adjacency.set(from, []);
  adjacency.get(from).push(to);
}

function edgeKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Lon/lat quantization when deduping streetFurniture points against modelPoint (~1 m). */
const MODEL_POINT_VS_STREET_DEDUP_DECIMALS = 6;

function modelPointStreetDedupCoordKey(coord) {
  if (!Array.isArray(coord) || coord.length < 2) return null;
  const lng = coord[0];
  const lat = coord[1];
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return `${lng.toFixed(MODEL_POINT_VS_STREET_DEDUP_DECIMALS)},${lat.toFixed(MODEL_POINT_VS_STREET_DEDUP_DECIMALS)}`;
}

function coordKey(coord) {
  return `${coord[0].toFixed(7)},${coord[1].toFixed(7)}`;
}

function parseCoordKey(key) {
  return key.split(",").map(Number);
}

function countBy(items, getter) {
  return items.reduce((acc, item) => {
    const key = getter(item);
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
}

main();
