# Agent Onboarding

This document is the fast entry point for Codex, Cursor, or any new agent joining the project.

## Goal

Build a production-ready desktop and Blender workflow that captures 2GIS MapGL data, decodes it into usable geospatial layers, extracts 3D model placements/assets, and imports the result into Blender as a city scene.

The intended working chain is:

1. Electron capture app intercepts selected 2GIS MapGL network responses.
2. Raw captures are saved as `mapgl-captures-*.json`.
3. `decode-captures.js` extracts ALD GeoJSON, metatile JSON, and ROFL binary layers.
4. `decode-rofl-streams.js` parses ROFL streams into categorized GeoJSON.
5. `extract-traffic-lanes.js` derives traffic lane centerlines and a first-pass lane graph.
6. `extract-2gis-model-assets.js` maps point/model features to GLB assets and writes model placements.
7. `capture-raster-underlay.js` optionally downloads high-detail 2GIS PNG raster tiles for the decoded bounds.
8. `blender_import_2gis.py` imports decoded layers and GLB instances into Blender.

## Important Paths

- `electron/main.js`: Electron main process, capture proxy, save/decode pipeline.
- `electron/preload.js`: safe renderer API exposed through `window.electronAPI`.
- `tools/mapgl-capture/index.html`: capture UI and MapGL bootstrap.
- `tools/mapgl-capture/viewer.html`: decoded GeoJSON viewer.
- `docs/VIEWER_LAYERS.md`: порядок отрисовки слоёв (`RENDER_ORDER`), соответствие файлам, план по структуре панели.
- `tools/mapgl-capture/decode-captures.js`: first pass decoder for capture JSON.
- `tools/mapgl-capture/decode-rofl-streams.js`: ROFL stream parser and classifier.
- `tools/mapgl-capture/extract-2gis-model-assets.js`: model source resolution, GLB download, placement manifests.
- `tools/mapgl-capture/extract-traffic-lanes.js`: derives `traffic-lane-centerlines.geojson` and `traffic-lane-graph.json`.
- `tools/mapgl-capture/capture-raster-underlay.js`: optional PNG tile underlay downloader for decoded viewer alignment.
- `tools/mapgl-capture/blender_import_2gis.py`: Blender add-on/importer.
- `tools/mapgl-capture/decoded/latest.json`: pointer to the latest decoded session.
- `2gis/Data_Chelyabinsk.dgdat`: large offline 2GIS dataset, not yet integrated into the pipeline.
- `docs/DATA_GAPS_AND_STYLE_TOGGLES.md`: seasonal tree model findings and capture style-state experiments.
- `docs/DATA_COVERAGE_AUDIT.md`: what is not captured, partly decoded, or not used by Blender yet.
- `docs/BLENDER_IMPORT_TARGET_PIPELINE.md`: target Blender scene assembly order, terrain/base-layer/roads/bridges/material-mask contract.

**Parallel agents:** ownership by **domain** (UI vs data pipeline), IPC rules, and `main.js` regions — [`docs/AGENT_TRACKS.md`](AGENT_TRACKS.md). **How to run multiple agents** (briefs, merge order, checklist): [`docs/MULTI_AGENT.md`](MULTI_AGENT.md). **Answer format + Anti-Chaos:** [`docs/AGENT_RESPONSE_FORMAT.md`](AGENT_RESPONSE_FORMAT.md). Repo root [`AGENTS.md`](../AGENTS.md) points Cursor/agents here.

Generated data lives under:

- `tools/mapgl-capture/captures/`
- `tools/mapgl-capture/decoded/`

These directories are intentionally ignored by Git, but they exist in the local workspace and are essential for research.

## Current Data State

Known decoded sessions:

- `mapgl-captures-2026-05-09T16-49-44-056Z`: richest geometry session.
  - `rofl-stream-decoded.geojson`: 91852 features.
  - `rofl-building.geojson`: 2108 dissolved building polygons.
  - `rofl-building-triangles.geojson`: 9356 original building triangle polygons.
  - `rofl-roadShape.geojson`: 7817 polygons.
  - `rofl-tree.geojson`: 5231 points.
  - `rofl-modelPoint.geojson`: 1677 points.
  - `2gis-model-assets.json`: can be generated with `--season=winter`; latest local run produced 43 downloaded assets and 12960 model instances.

- `mapgl-captures-2026-05-07T11-53-13-433Z`: best model-asset session.
  - `2gis-model-placements.json`: 1748 placements.
  - `2gis-model-assets.json`: 41 assets, 41 downloaded, 0 unresolved.
  - `models/2gis/*.glb`: local GLB files for landmarks, trees, benches, lamps, fountains, etc.

## Decoder Facts

Layer finalization status for the active Chelyabinsk chunk is tracked in `docs/LAYER_FINALIZATION.md`. New agents should read it before touching classifier or viewer layer names.

The ROFL format is no longer opaque for the current captures. `decode-rofl-streams.js` parses:

- ROFL magic/version, currently v4 for useful z15 tiles.
- descriptor tables.
- typed streams.
- feature attribute deltas.
- vertex streams.
- metatile dictionaries and enum values.

The output is categorized with heuristics into layers such as:

- `building`
- `roadShape`
- `roadOutline`
- `road`
- `walkway`
- `pedestrianArea`
- `tileArea`
- `waterArea`
- `greenRoadbedArea`
- `immersiveLine`
- `roadMarkingPoint`
- `tree`
- `bush`
- `streetFurniture`
- `lightingPoint`
- `modelPoint`

Road grade-separation data:

- `decode-rofl-streams.js` now routes road outline/border features to `rofl-roadOutline.geojson`.
- Related road features carry `road_elevation_kind`, `road_tier_values`, `road_tier_index`, `road_z_level`, `road_separation_layer`, and `road_grade_separated`.
- The viewer exposes this as the `Road edges` layer. Older decoded folders are supported by filtering outline features out of `rofl-road.geojson`.
- Blender imports road fill by separation groups: flat roads stay at ground level, overpasses are slightly raised, tunnels/underpasses are lowered, and `rofl-roadOutline.geojson` is imported as `Road_grade_edges`.
- Capture/decode now preserves MapGL DEM/terrain responses as raw `dem-*.bin` files plus `terrain-dem-index.json`. The current older Chelyabinsk capture has none; make a fresh capture with terrain enabled before debugging `Terrain_3D`.
- Blender imports `Terrain_3D` before ground when DEM exists. Elevated road surfaces use per-vertex smoothstep ramps near flat roads and can sample imported terrain height, while flat roads remain merged per tile/Z level for performance.

Green area classification:

- `Immersive_park_polygon_green` is real park/lawn geometry, not a generic immersive overlay. The decoder routes normal polygons to `rofl-flowerbedArea.geojson` (`Lawns/Green`) and `roadbed_flat` polygons to `rofl-greenRoadbedArea.geojson` (`Green flat`).
- `Area_of_interest` and `Supplementary_quarter` with `db_road_part=roadbed_flat` are used by MapGL for large flat green fills, including greenery under/around interchanges. These are routed to `rofl-greenRoadbedArea.geojson`.
- Some visually green MapGL fills are semantically named `Pedestrian_quarter`, `Sport_quarter`, `Sport_place`, `Immersive_park_polygon_football`, or `Immersive_park_polygon_tennis`. The decoder duplicates these into `rofl-greenRoadbedArea.geojson` with `derived_green_fill=true` while keeping the original layer/category.
- `rofl-miscArea.geojson` is intentionally narrow at the moment; on the current Chelyabinsk capture it mainly contains `Bridge_area` and `Kiosk`, so do not use `Misc` as a catch-all green/landuse layer.

Traffic lane data:

- `extract-traffic-lanes.js` runs after ROFL decode in Electron and dev server pipelines.
- It writes `traffic-lane-centerlines.geojson` for the Viewer layer `Traffic lines`.
- It writes `traffic-lane-graph.json` with snapped lane endpoints for future traffic simulation.
- Lanes are derived from `rofl-road.geojson`; lane count is estimated from roadbed polygon width when possible, otherwise from road class.
- `PointMarkings_lane_directions` arrows from `rofl-roadMarkingPoint.geojson` are matched to the nearest lane and stored as `allowed_turns`.

Coordinate conversion uses tile-local extent `32768` and accounts for flipped/TMS Y.

## Production Priorities

1. Make the decode pipeline deterministic and identical in Electron and dev server.
2. Ensure every successful capture export produces Blender-ready outputs.
3. Add reliable validation commands and smoke tests.
4. Improve docs so agents can safely continue work without rediscovering the project.
5. Fix encoding issues in Russian documentation and UI labels.
6. Decide whether to keep or remove the unfinished native addon from the production path.
7. Add a release checklist for the packaged Windows app and Blender add-on.

## Viewer (implemented)

The Viewer is a **single-map** workspace (no split MapGL comparison pane):

- **MapGL** — basemap and `map.project()` for geodesy → pixels.
- **`#underlay-canvas`** — optional **PNG** raster from `capture-raster-underlay.js` (`raster-underlay/manifest.json`).
- **`#decoded-canvas`** — decoded GeoJSON drawn with **2D Canvas** for performance.

Default MapGL style state in Viewer load uses conservative toggles (`immersiveRoadsOff`, `graphicsPreset: light`, etc.) so the basemap stays predictable during inspection.

**Layer stacking** follows the `RENDER_ORDER` array in `viewer.html`, not necessarily the order of checkboxes in the sidebar. **Next product work:** improve **layer structure** (grouping, presets, alignment of UI order with draw order) — see `docs/VIEWER_LAYERS.md` and `docs/PRODUCTION_ROADMAP.md`.

Raster underlay files are generated under:

- `tools/mapgl-capture/decoded/<session>/raster-underlay/manifest.json`
- `tools/mapgl-capture/decoded/<session>/raster-underlay/<z>/<x>/<y>.png`
- `tools/mapgl-capture/decoded/<session>/raster-reference.json` for Blender raster import compatibility

In Electron, `runDecodePipeline()` calls `capture-raster-underlay.js` after model extraction if a MapGL API key has been saved. The step is non-fatal: decode still succeeds without network or without a saved key.

## Agent Rules

- Do not delete or overwrite generated captures/decoded sessions unless the user explicitly asks.
- Do not assume ignored data is unimportant; this project depends on local ignored fixtures.
- Prefer adding docs whenever behavior changes.
- Keep Electron and `server.js` decode behavior aligned.
- Treat `decode-rofl-streams.js` as the source of truth for current ROFL understanding.
- If changing Blender import behavior, test against both the rich geometry session and the model-asset session.
- Blender collection names are global. Tile child collections must be unique per parent layer; otherwise `Lawns/tile_X` can share the same collection object as `Roads/tile_X` and the outliner becomes corrupt.
- Blender road markings and line-strip layers use fast direct polygon meshes. Do not route thousands of small marking rectangles through CDT/union meshing unless there is a visible need.
- If a command needs network, expect sandbox failure and request escalation when it is necessary.

## Useful Commands

```powershell
npm run dev
```

```powershell
node tools\mapgl-capture\decode-captures.js tools\mapgl-capture\captures\mapgl-captures-2026-05-09T16-49-44-056Z.json
node tools\mapgl-capture\decode-rofl-streams.js tools\mapgl-capture\decoded\mapgl-captures-2026-05-09T16-49-44-056Z
node tools\mapgl-capture\extract-traffic-lanes.js tools\mapgl-capture\decoded\mapgl-captures-2026-05-09T16-49-44-056Z
node tools\mapgl-capture\extract-2gis-model-assets.js tools\mapgl-capture\decoded\mapgl-captures-2026-05-09T16-49-44-056Z
node tools\mapgl-capture\extract-2gis-model-assets.js tools\mapgl-capture\decoded\mapgl-captures-2026-05-09T16-49-44-056Z --season=winter
node tools\mapgl-capture\capture-raster-underlay.js tools\mapgl-capture\decoded\mapgl-captures-2026-05-09T16-49-44-056Z --key=YOUR_2GIS_KEY
```

```powershell
node --check electron\main.js
node --check tools\mapgl-capture\decode-captures.js
node --check tools\mapgl-capture\decode-rofl-streams.js
node --check tools\mapgl-capture\extract-2gis-model-assets.js
node --check tools\mapgl-capture\capture-raster-underlay.js
```

## Handoff Template

When an agent finishes a work chunk, update this section or link to a new note:

- What changed:
- Files changed:
- Commands run:
- Known risks:
- Recommended next task:
