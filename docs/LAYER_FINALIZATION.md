# Layer finalization contract

This document is the short handoff for agents working on the current Chelyabinsk map chunk.

Do not change finalized layers again while finishing this map chunk unless a new visible defect is found. When moving to a new city/region, re-audit these assumptions.

## Finalized now

- `building` / `rofl-building.geojson`: final Blender building source. Former loose building/floor-plan house polygons are folded into this category; `rofl-looseBuildingArea.geojson` is legacy-compatible and should be empty for the current decoder.
- `rail` / `rofl-rail.geojson`: final tram/rail lines.
- `waterArea` / `rofl-waterArea.geojson`: final water.
- PNG underlay / `raster-underlay/manifest.json` plus `raster-reference.json`: final and imported by Blender.
- `walkwaySurface` / `rofl-walkway-surface.geojson`: final path fill; `Pedestrian_road_zebra` is removed. Raw backup is `rofl-walkway-surface-raw.geojson`.
- `bridgeArea` / `rofl-bridgeArea.geojson`: final above-ground vehicle bridge/interchange base layer. It is rebuilt from filled `Main_Roadbed|overpass` roadbed polygons plus old `Bridge_area` polygons. Pedestrian overpasses are intentionally excluded.
- `underpassArea` / `rofl-underpassArea.geojson`: final vehicle tunnel/underpass base layer rebuilt from `roadOutline` tunnel edges. Underground pedestrian crossings are intentionally excluded.
- `pedestrianOverpass` / `rofl-pedestrianOverpass.geojson`: final above-ground pedestrian crossings/bridges as centerlines.
- `pedestrianUnderpass` / `rofl-pedestrianUnderpass.geojson`: final underground pedestrian crossings as centerlines.
- `kioskArea` / `rofl-kioskArea.geojson`: final kiosk polygons split out of old `Misc`.
- `immersivePedestrianArea` / `rofl-immersivePedestrianArea.geojson`: pedestrian crossing polygons split out of old `Imm. areas`.
- `immersiveAreaOther` / `rofl-immersiveAreaOther.geojson`: old `Imm. areas` minus pedestrian crossings.
- `roadMarksFinal` / `rofl-roadMarksFinal.geojson`: final composite road marking layer. It contains old `Road Marks` (`immersiveLine`), old `Marks` (`roadMarkingPoint`), generated zebra stripes from `Pedestrian_road_zebra`, and `PolygonMarkings_save_island_strokes` hatched safety-island areas. Old solid `PolygonMarkings_pedestrian_crossing` polygons are intentionally excluded to avoid duplicate crossings. Generated zebra stripes are fixed-size physical rectangles: 0.5 m stripe, 0.5 m gap, 4.0 m total crossing width. Do not stretch zebra stripes to road polygon bounds; that creates huge diagonal stripes at intersections.

## Current counts after decode

- `rofl-walkway-surface-raw.geojson`: 4003 features.
- `rofl-walkway-surface.geojson`: 3712 features after removing 291 `Pedestrian_road_zebra` crossings.
- `rofl-roadMarksFinal.geojson`: 13398 features.
  - generated `Pedestrian_road_zebra` stripes: 6265
  - `PolygonMarkings_save_island_strokes`: 316
- `rofl-immersivePedestrianArea.geojson`: 3297 features.
- `rofl-immersiveAreaOther.geojson`: 1191 features.
- `rofl-bridgeArea.geojson`: 252 combined above-ground vehicle bases: 241 filled `Main_Roadbed|overpass` polygons plus 11 original `Bridge_area` polygons.
- `rofl-underpassArea.geojson`: 139 vehicle tunnel/underpass edge-buffer base polygons.
- `rofl-roadOverpassBaseArea.geojson`: 241 filled road overpass base polygons.
- `rofl-roadUnderpassBaseArea.geojson`: 139 source/debug road tunnel base polygons.
- `rofl-pedOverpassBaseArea.geojson`: 14 source/debug pedestrian overpass base polygons.
- `rofl-pedUnderpassBaseArea.geojson`: 23 source/debug underground pedestrian base polygons.
- `rofl-pedestrianOverpass.geojson`: 14 above-ground pedestrian centerlines.
- `rofl-pedestrianUnderpass.geojson`: 23 underground pedestrian centerlines.
- `rofl-kioskArea.geojson`: 22 features.
- `rofl-rail.geojson`: 71 features.
- `rofl-waterArea.geojson`: 132 features.
- `raster-reference.json`: 225 raster tiles.

## Blender notes

- `blender_import_2gis.py` imports raster by default through `import_raster_tiles`.
- Addon UI is grouped as `Base`, `Transport`, `Surfaces`, `Objects`, and `Debug / optional`; keep finalized layers in the first four groups and old/debug layers in the last group or clearly labeled as legacy.
- `Tile chunk import` is enabled by default. The scene structure is tile-first for everything except global ground/water: `Tiles / tile_<hash> / tile_<hash>_<LayerName> / mesh`. Do not return to `Layer / tile_<hash>` because future culling/LOD needs to hide/show a whole tile at once.
- `Ground_base` and `Water` stay as single root-level meshes, not per-tile collections. Ground is a generated grid with ground-level roads cut out; water is one merged water mesh slightly below road/base surfaces.
- `Terrain_3D` is now the first optional base import. It reads `terrain-dem-index.json` and raw `dem-*.bin` payloads when a fresh capture contains MapGL terrain/DEM requests. Existing Chelyabinsk captures before this change have no DEM payloads, so the importer logs `no decoded DEM terrain tiles` and falls back to synthetic ground.
- Tile assignment is object-centric: whole buildings, polygons, line groups, and object instances go into one tile by their centroid/representative point. Do not split a complete building or model across tile borders.
- Road marking and line-strip imports intentionally use fast direct polygon meshes instead of CDT/union meshing. These layers contain thousands of tiny rectangles where boolean-style merging is expensive and visually unnecessary.
- For performance, `Indoor areas`, `POI/parking markers`, and `Site objects` are off by default in Blender. They are still available as explicit optional imports, but they add thousands of objects/polygons before those layers are finalized.
- Blender diagnostics are part of the addon UI. `Open console before import` is on by default, and every import writes a flushed log file named `blender-import-YYYYMMDD-HHMMSS.log` inside the decoded folder. If Blender appears frozen, inspect the newest log; the last line names the active stage or mesh chunk.
- `Ground_base` must not use CDT holes. The current importer uses a coarse generated grid and removes cells that overlap ground-level road/water masks to avoid z-fighting without recreating the old `meshing Ground_base` hang.
- `Path fill` imports finalized `rofl-walkway-surface.geojson`; `Legacy ped areas` still imports old `rofl-pedestrianArea.geojson` and should stay off by default.
- Grade-separated import is split into `Vehicle bridges`, `Vehicle underpasses`, and `Ped over/under`. These use `rofl-bridgeArea.geojson`, `rofl-underpassArea.geojson`, `rofl-pedOverpassBaseArea.geojson`, `rofl-pedUnderpassBaseArea.geojson`, `rofl-pedestrianOverpass.geojson`, and `rofl-pedestrianUnderpass.geojson`.
- Blender keeps grade-separated bases on real meter Z levels: road/bridge tier 1 is `+5m`, tier 2 is `+10m`, vehicle underpasses are `-5m`, pedestrian overpasses are `+6m`, and pedestrian underpasses are `-6m`. Elevated road surfaces use per-vertex smoothstep ramps near flat road polygons; road outline edges still get a tiny surface offset and tunnel descent edges use an intermediate half-depth level for smoother visual ramps.
- Road surfaces sit slightly above the base ground (`ROAD_SURFACE_OFFSET_M = 0.035`) to avoid ground/parking/road z-fighting. Road markings sit above the road surface (`MARKING_AREA_Z = 0.08`) so crossings and lane marks do not flicker or render black.
- `Roads_fill` is one road surface object per tile and Z level. Flat roads are unioned; elevated/tunnel roads use direct variable-Z polygon meshing so ramps can interpolate instead of stepping abruptly.
- Road marking line/point/polygon imports infer their Z from the road polygon under their center point and use the same surface-height helper, so bridge/tunnel markings move with elevated road surfaces. This is necessary because many raw marking features do not carry bridge/overpass tier metadata themselves.
- Road marking import now prefers `rofl-roadMarksFinal.geojson`; old raw files remain as fallback/debug artifacts. After changing zebra generation in `decode-rofl-streams.js`, re-run the ROFL decoder before importing in Blender because zebra stripes are baked into `rofl-roadMarksFinal.geojson`.
- Kiosk import now prefers `rofl-kioskArea.geojson`; old `rofl-miscArea.geojson` remains as fallback for older decoded folders.
