# Data Coverage Audit

This audit is based on the local decoded sessions, especially:

- `tools/mapgl-capture/decoded/mapgl-captures-2026-05-09T16-49-44-056Z`

## Confidence labels used in this document

- `[official]` confirmed by external vendor documentation.
- `[inferred]` confirmed by current repository code paths.
- `[reverse-engineered]` derived from captured payload behavior and local parsers.
- `[unknown]` not yet confirmed by artifacts in this repository.

## Captured Endpoint Families

The current capture proxy stores:

- `/vt`
- `/v2/ald`
- `/metafiles/{hash}/metatile.json`
- DEM-like payloads (saved as raw `dem-*.bin` artifacts after decode)
- auxiliary tile XHR classes matched by host/path heuristics in `electron/main.js`

This is enforced in:

- `electron/main.js`
- `tools/mapgl-capture/index.html`
- `tools/mapgl-capture/server.js`

Important implementation detail `[inferred]`: MapGL can request `/vt` from a Web Worker. Renderer-level monkey-patching of `window.fetch` / `XMLHttpRequest` does not see worker traffic, so the Electron app installs `session.webRequest.onBeforeRequest` redirect for matching 2GIS URLs and sends them through the local capture proxy.

MapGL also uses endpoint families that are not fully covered as first-class capture data:

- `/metafiles/{regionId}/models.json`
- `/metafiles/{regionId}/{name}?ts=...`
- `/metafiles/{modelSrc}?ts=...`
- `/metafiles/{hash}/convert.json`
- `/metafiles/{regionId}/poi/{id}_{width}_{height}.png`
- `/metafiles/{regionId}/{floorComplexId}.json`
- traffic tiles: `https://jam.api.2gis.com/tiles?...`
- traffic metadata: `https://jam.api.2gis.com/meta?...`
- DEM/elevation structured decode payloads
- raster/icon/font/style assets

Coverage notes:

- `[inferred]` Worker-originated requests are covered better in Electron (`session.webRequest`) than in renderer-only monkey patches.
- `[inferred]` Traffic capture has a known matcher gap: current auxiliary matcher may miss `jam.api.2gis.com/meta` and query-only `/tiles?...` forms.
- `[reverse-engineered]` DEM is currently preserved/indexed as raw artifacts, not fully decoded into terrain geometry.

Some GLB models are downloaded later by `extract-2gis-model-assets.js`, but they are not stored as raw captures.

Raster map imagery is not stored in the raw capture JSON. It is now generated as a post-decode helper artifact by `capture-raster-underlay.js`: the script reads decoded GeoJSON bounds, chooses the highest zoom whose tile count stays below the configured limit, downloads PNG tiles, and writes `raster-underlay/manifest.json`. It also writes `raster-reference.json` / `raster-2gis-tiles.json` so the same PNG files can be imported by the Blender raster path. The viewer uses those PNGs as a stable underlay for decoded layers instead of running a second live MapGL comparison pane.

This raster step needs a 2GIS API key. In Electron it uses the saved API key and is intentionally non-fatal: decode remains successful if the key is absent or tile download fails.

## Captured But Partly Skipped

`decode-rofl-streams.js` currently skips vector tiles below z14. Existing sessions have z8 VT captures that are extracted by `decode-captures.js` but skipped by the ROFL stream classifier:

- `mapgl-captures-2026-05-06T09-37-32-934Z`: 1 z8 VT skipped.
- `mapgl-captures-2026-05-07T11-07-26-200Z`: 1 z8 VT skipped.
- `mapgl-captures-2026-05-07T11-53-13-433Z`: 1 z8 VT skipped.
- `mapgl-captures-2026-05-09T16-45-06-613Z`: 1 z8 VT skipped.
- `mapgl-captures-2026-05-09T16-49-44-056Z`: 2 z8 VT skipped.

These are probably overview/global layers. They may include useful low zoom labels, admin polygons, or generalized geometry, but they are not needed for close city-block Blender imports yet.

## Decoded But Weakly Classified

For the rich session `mapgl-captures-2026-05-09T16-49-44-056Z`, `rofl-stream-decoded.geojson` contains 91852 features.

The broad catch-all categories are still large:

- `other`: 3270 features.
- `point`: 1002 features.
- `area`: 582 features.

Top unresolved or weakly used sublayers include:

- `Fence`: 1161 features, currently treated as site objects in Blender.
- `Bus_line`: 444 features.
- `Tourist_routes`: 370 features.
- `Parking_line_forbiden`: 347 features.
- generic `Porch`: 655 point features.

These are decoded, but the semantic classification is still heuristic.

When a `modelPoint` and a `streetFurniture` point share the same quantized lon/lat (6 decimals, ~1 m), ROFL decode and `extract-2gis-model-assets.js` keep the 3D point and omit the duplicate street-furniture feature so Viewer and GLB placements stay complete without two objects on one spot.

## Decoded But Not Used Much In Blender

Current finalized layer contract for this map chunk is documented in `docs/LAYER_FINALIZATION.md`. Treat those layers as locked until the project moves to a new capture area or a visible defect appears.

The Blender importer currently focuses on:

- ground base
- admin quarters
- roads and parking fill
- pedestrian areas
- green and flowerbeds
- forest
- water
- buildings
- road markings
- GLB model instances
- selected site objects

Green coverage note:

- `Immersive_park_polygon_green` is now decoded into `rofl-flowerbedArea.geojson` or `rofl-greenRoadbedArea.geojson` instead of staying hidden in `rofl-immersiveArea.geojson`.
- `Area_of_interest` and `Supplementary_quarter` with `db_road_part=roadbed_flat` are now treated as `greenRoadbedArea`; this covers large MapGL green fills such as park lawns and greenery under road interchanges.
- Visually green but semantically non-green fills (`Pedestrian_quarter`, `Sport_quarter`, `Sport_place`, `Immersive_park_polygon_football`, `Immersive_park_polygon_tennis`) are duplicated into `rofl-greenRoadbedArea.geojson` with `derived_green_fill=true`.
- `rofl-miscArea.geojson` currently contains bridge/kiosk-style service polygons on the active capture and should not be considered missing green coverage.

Traffic simulation prep now has a first-pass derived layer:

- `traffic-lane-centerlines.geojson`: one LineString per estimated traffic lane.
- `traffic-lane-graph.json`: snapped lane endpoints and edge metadata for future traffic graph work.
- Lane count comes from roadbed width when a matching `rofl-roadShape.geojson` polygon is found; otherwise it falls back to road class.
- `PointMarkings_lane_directions` arrows are matched to nearby lane centerlines and stored as `allowed_turns`.

The following decoded layers were previously underused and now have first-pass Blender coverage:

- `rofl-indoorArea.geojson`: 6456 features, imported as translucent indoor overlays.
- `rofl-poiPoint.geojson`: 4781 features, imported as marker meshes.
- `rofl-parkingPoint.geojson`: 1889 features, imported as marker meshes.
- `rofl-labelPoint.geojson`: 1345 features, optionally imported as text labels.
- `rofl-floorPoint.geojson`: 394 features, imported as marker meshes.
- `rofl-transportStopPoint.geojson`: 93 features, imported as marker meshes.
- `rofl-sightPoint.geojson`, `rofl-monumentPoint.geojson`, `rofl-recreationPoint.geojson`: imported as marker meshes.
- `rofl-rail.geojson`: 71 features, imported as rail strips.
- `ald-combined.geojson`: 335 point features, imported as markers and optionally as text labels.

The first-pass Blender coverage is intentionally simple: it preserves presence, position, and semantic grouping, but does not yet create polished custom props for every point class.

Remaining opportunities:

- parking points can become parking signs/props instead of flat markers;
- transport stops can become bus stop props;
- floor metadata capture can turn floor markers into real floor overlays;
- ALD explicit `model_src` entries should be treated as high-confidence landmark placements and deduplicated against generic POI markers.

## Decoded But Procedurally Simplified

Some decoded data is used, but simplified:

- Buildings are dissolved/extruded from polygons; facade details, roof type, windows, entrances, and materials are not reconstructed.
- Roads are imported as fills/markings; traffic lane centerlines and a coarse lane graph are generated, but intersection topology is still first-pass and needs validation before full traffic simulation.
- Road grade-separation hints are now preserved: outline/border features are decoded into `rofl-roadOutline.geojson`, and road/roadShape/walkway features carry tier/elevation metadata. Blender uses those hints to separate flat roads, overpasses, and tunnels vertically instead of welding every road surface into one ground-level mesh.
- Trees and props are placed as GLB instances, but LOD, season, and style variants are selected by extractor options rather than a full style-state simulation.
- Ground is generated locally from bounds and holes; DEM/elevation is not captured/imported yet.
- The viewer renders decoded layers in a canvas overlay for performance. Cached PNG raster tiles provide visual context, but they are not decoded into semantic geometry and are not imported into Blender.

## Not Yet Captured Experiments

Next useful capture experiments:

- Enable `terrainEnabled` and inspect DEM/elevation requests.
- Enable `trafficOn` and capture `jam.api.2gis.com` traffic tiles/meta.
- Enable `parkingOn` and compare `/vt` and additional requests.
- Enable `floorStackOn`, click buildings with floors, and capture floor metadata.
- Test `graphicsPreset=immersive|normal|light` against the same bbox.
- Capture regions with visible autumn and special flowering trees to get `Model_tree_sakura_point`, `Model_tree_mimosa_point`, and `Model_tree_maralnik_point`.

## Immediate Production Candidates

Highest-value next decoder/importer tasks:

1. Capture and classify DEM/elevation.
2. Promote ALD explicit `model_src` placements into the Blender path with priority over style guesses.
3. Replace generic point markers with class-specific props for parking, transport stops, entrances, floor anchors, and POI categories.
4. Add indoor/floor metadata capture and a real floor overlay importer.
5. Reduce `other`, `point`, and `area` by expanding classifier rules from `rofl-sublayer-summary.json`.

## Viewer (current implementation)

The Viewer is considered **working and stable** for QA on decoded sessions. Rendering stack:

- **MapGL** (`#map`) provides the basemap, projection, and `map.project()` for screen coordinates.
- **`#underlay-canvas`** draws cached **PNG** tiles from `raster-underlay/manifest.json` when present (post-decode step via `capture-raster-underlay.js` / Electron).
- **`#decoded-canvas`** draws decoded GeoJSON features with **2D Canvas** (lines, polygons, points). This avoids creating thousands of `Polyline` / `HtmlMarker` / dynamic style layers.

**Layer draw order** is fixed in code as `RENDER_ORDER` in `tools/mapgl-capture/viewer.html` (ALD → buildings → roads → … → points → `exact` last). The left-panel **checkbox list order** may differ; only `RENDER_ORDER` affects stacking.

**Interaction:** changing one checkbox calls `renderOneLayer` for that layer only. **Select all** and initial load use `renderAll()`.

**Feature limits:** `featureLimitForLayer(name)` lowers per-layer caps when many layers are active (`activeLayerCount() > 12` → “heavy” mode). Limits apply at **load time** for each layer; after toggling many layers on/off, a full **Select all** / reload can resync counts if needed.

**Optional GeoJSON path:** `VIEWER_USE_GEOJSON_BATCH` remains **`false`** by default. MapGL v1 `GeoJsonSource` + `addLayer` has been observed to crash the internal render loop (`T.forEach is not a function`). The code path is kept for experiments only.

Decoded files on disk are always complete; canvas limits are **display-only**.
