# Data Gaps and Style Toggles

This note documents the current understanding of missing 2GIS visual data, especially seasonal tree models.

## Current capture state

- The richest ROFL geometry capture is `tools/mapgl-capture/decoded/mapgl-captures-2026-05-09T16-49-44-056Z`.
- It contains thousands of tree and bush points, including `Model_tree_lilac_point` and `Model_tree_apple_point`.
- The missing white and purple trees were not primarily a capture gap. They were a style-model selection gap in `extract-2gis-model-assets.js`.

## Seasonal model inventory

The local style file `tools/mapgl-capture/styles-c080bb6a.json` already contains seasonal tree assets:

- Summer special flowering trees:
  - `summer_siren` / `summer_siren_lod` for lilac/purple trees.
  - `summer_sakura` / `summer_sakura_lod`.
  - `summer_mimoza` / `summer_mimoza_lod`.
  - `summer_maralnik` / `summer_maralnik_lod`.
  - `summer_appletree` / `summer_appletree_lod`.
- Autumn trees:
  - `treeosen`, `bushosen`, `listvennoeosen`, `poroslosen`, `derezosen`.
  - LOD combo keys include `lodtreeautumncomb`, `lodbushautumncomb`, `lodlistvennoeautumncomb`, `lodporoslautumncomb`, `lodberezaautumncomb`.
- Winter/white trees:
  - `wtree`, `wpine`, `wbodh`, `wlistv`, `wberez`, `wsosna`, `wtuya`, `wpoprsl`, `wbigtee`.
  - LOD keys include `wtreelod`, `wpinelod`, `wbodhlod`, `wlistvlod`, `wberezlod`, `wsosnalod`, `wtuyalod`, `wpoprsllod`, `wbigteelod`.

There are no obvious `night`, `dark`, or `light` model keys in the local style file. Night mode currently looks like a rendering/style-state concern rather than a separate GLB model set.

## Why white/lilac trees were missing

The old asset extractor indexed model rules by first `db_sublayer` match. For common tree sublayers this usually selected the first summer/default layer and skipped later winter/autumn/special rules.

The extractor now evaluates style filters and supports explicit seasonal matching:

```powershell
node tools\mapgl-capture\extract-2gis-model-assets.js tools\mapgl-capture\decoded\mapgl-captures-2026-05-09T16-49-44-056Z --season=winter
```

Useful options:

- `--season=auto`: follow the first matching style rule.
- `--season=summer`: prefer summer tree layers.
- `--season=autumn`: prefer autumn tree layers when the style filter allows them for the region.
- `--season=winter`: prefer winter/white tree layers.
- `--graphics-preset=immersive`: sets the style global used by filters such as `["global", "graphicsPreset"]`.
- `--no-download`: rebuild manifests without downloading GLB files.

For the current Chelyabinsk capture, `--season=winter` produced and downloaded 43 assets, including:

- `wbodh`: 2716 instances.
- `wpoprsl`: 1543 instances.
- `wtree`: 984 instances.
- `wpine`: 722 instances.
- `wlistv`: 719 instances.
- `wtuya`: 518 instances.
- `wsosna`: 118 instances.
- `wberez`: 98 instances.
- `wbigtee`: 71 instances.
- `summer_siren`: 5 instances.
- `summer_appletree`: 8 instances.

## Region behavior

The style contains explicit region filters for autumn and winter tree layers. In the current decoded data, Chelyabinsk behaves as a winter region. Autumn model layers are present in the style, but did not match this region during the local test.

To find more flowering models such as sakura, mimosa, or maralnik, capture areas where the decoded ROFL tree layer contains:

- `Model_tree_sakura_point`
- `Model_tree_mimosa_point`
- `Model_tree_maralnik_point`

The current rich Chelyabinsk capture contains lilac and apple tree points, but no sakura/mimosa/maralnik points were found in the local counts.

## Capture UI toggles

`tools/mapgl-capture/index.html` now exposes more `map.patchStyleState(...)` controls:

- `immersiveRoadsOn`
- `graphicsPreset`
- `trafficOn`
- `parkingOn`
- `terrainEnabled`
- `floorStackOn`

Confidence notes for toggles:

- `[official/inferred]` `terrainEnabled`, `trafficOn`, `parkingOn`, and `graphicsPreset` are meaningful style/runtime controls, but project-specific data impact must be confirmed per capture session.
- `[inferred]` `immersiveRoadsOn` is expected to affect vector-tile related behavior.
- `[unknown]` `floorStackOn` has no stable project proof yet as a required trigger for additional decoded geometry.

MapGL's bundled code indicates `immersiveRoadsOn` changes vector-tile-related behavior. Other flags can trigger additional requests, but they should not be assumed to change ROFL geometry content until capture artifacts confirm it.

Next capture experiments should compare request logs and decoded outputs with:

- immersive roads on/off;
- graphics preset `immersive`, `normal`, `light`;
- traffic/parking/floor/terrain toggles on/off;
- different regions known to show autumn or decorative flowering trees on the public 2GIS site.

For each experiment, store:

- selected toggle set,
- session id,
- endpoint deltas (captured request families),
- decode deltas (new/changed layer files and feature counts).
