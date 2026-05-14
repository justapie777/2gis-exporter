# Blender import target pipeline

This document describes the intended final Blender scene assembly order. It is the product contract for future agents; do not treat the current addon implementation as the final design when it conflicts with this file.

## Core principle

Import everything by tile, one tile chunk at a time, and store generated objects in tile child collections:

`Layer / tile_<metatile_hash> / objects...`

This keeps Blender responsive, gives useful logs, and prepares the scene for future viewport/camera tile visibility tools.

## Target order

1. **3D terrain**
   - Source: DEM/elevation captures indexed in `terrain-dem-index.json`.
   - Current fallback: simple synthetic `Ground_base` when the capture has no DEM payloads.
   - Terrain must remain under interchanges; do not delete ground under bridges.

2. **Water**
   - Use `rofl-waterArea.geojson`.
   - Water should be extruded slightly downward from terrain, not raised above it.
   - Target offset: about `-0.05m` until real terrain is available.

3. **Vehicle bridges and interchanges**
   - Use `rofl-bridgeArea.geojson`.
   - Heights must follow road grade tiers and, in the final DEM version, terrain elevation at the tile/feature.
   - Current tier contract: tier 1 is `+5m`, tier 2 is `+10m`.

4. **Vehicle underpasses**
   - Use `rofl-underpassArea.geojson`.
   - Current tier contract: vehicle underpasses are `-5m`.

5. **Road surfaces**
   - Use `rofl-roadShape.geojson`.
   - Roads must be laid onto ground/bridges/underpasses according to their grade metadata.
   - Intersections between flat road and bridge/tunnel levels must preserve about `5m` vertical separation.

6. **Road markings**
   - Use `rofl-roadMarksFinal.geojson`.
   - Markings must sit on top of road surfaces. Long term, marking Z should follow the road/bridge/tunnel surface underneath.

7. **Base layer / curbs**
   - Target meaning: everything that is not water, not vehicle bridge/interchange base, and not road surface.
   - This should be the pedestrian/base land surface, extruded roughly `+0.10m` relative to surrounding road level for curb height.
   - It must use materials as masks by surface type: tile/plaza, grass, gravel, sport coating, asphalt-like service pads, etc.
   - Current status: not fully implemented as a boolean/difference layer. Existing inputs are `rofl-walkway-surface.geojson`, `rofl-tileArea.geojson`, `rofl-greenRoadbedArea.geojson`, `rofl-sportArea.geojson`, and related area layers.

8. **Life/simulation guide layers**
   - `rofl-rail.geojson`: tram/rail guide lines, later also rail mesh generation.
   - `rofl-walkway.geojson` / path centerlines: pedestrian paths and future pedestrian simulation.
   - `traffic-lane-centerlines.geojson`: future traffic simulation graph and vehicle lanes.

9. **Lawns / flowerbeds / green overlays**
   - Use `rofl-flowerbedArea.geojson`, `rofl-forestArea.geojson`, and finalized green surfaces.
   - These should be slightly depressed or embedded, target about `-0.05m` relative to the base layer, so they read as soil/planting areas rather than raised slabs.

10. **Buildings**
    - Use `rofl-building.geojson` plus `rofl-looseBuildingArea.geojson`.
    - Buildings are extruded after terrain/base/roads so their bases can later snap to terrain.

11. **2GIS models and scene props**
    - Use `2gis-model-placements.json`, `2gis-model-assets.json`, and downloaded GLB files.
    - Models should be placed onto the relevant surface height: terrain, bridge, path/base, or building if the feature requires it.
    - Includes trees, street furniture, lamps, fountains, unique buildings, monuments, etc.

12. **Future procedural city-life pass**
    - Generate lamp posts along roads.
    - Place traffic lights at intersections.
    - Add road signs, bus stop props, poles, rail details, and other generated infrastructure.

## Current implementation notes

- Tile chunk import is enabled by default.
- Collection layout is tile-first for non-global layers: `Tiles / tile_<hash> / tile_<hash>_<LayerName> / mesh`.
- `Ground_base` and `Water` remain global root-level meshes. All other whole objects are assigned to a tile by centroid; complete buildings and GLB models must not be split by tile borders.
- `Terrain_3D` imports before ground when decoded DEM data exists. Older captures without DEM still produce only the synthetic ground layer.
- Ground is grid-cut by ground-level roads and water to reduce z-fighting with road surfaces.
- Elevated roads use per-vertex smooth ramp interpolation near flat roads and sample imported terrain height when available.
- Bridge/road grade separation still uses meter tiers for base polygons; detailed bridge base terrain draping is the next pass.
- Base-layer boolean composition is not done yet.
- Surface material classification exists only partially: `tile_stone`, `tile_ground`, `path_fill`, `green`, `lawn`, `forest`, `sport`, and generic materials.

## Next implementation chunks

1. Capture a fresh session with terrain enabled and verify real DEM payloads in `terrain-dem-index.json`.
2. Tighten the DEM decoder against the first real terrain binary if MapGL uses a second payload variant.
3. Implement a per-tile base-layer builder that subtracts water, road surfaces, and vehicle bridge/interchange bases from land surfaces.
4. Expand decoder surface material classification for grass, gravel, sport coatings, plaza/tile variants, service asphalt, and soil.
5. Make bridge bases, buildings, paths, green overlays, and model placement sample the active surface height instead of using fixed Z offsets.
6. Add tile visibility/culling tools in Blender using the tile child collection structure.
