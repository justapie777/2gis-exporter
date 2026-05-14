# Production Roadmap

This is the working plan for taking the project from research prototype to production-quality tool.

## Definition of Production Ready

The project is production ready when a user can:

1. Install or run the Electron app on Windows.
2. Enter a valid 2GIS key and capture a selected area.
3. Export a capture and get a decoded session without manual CLI steps.
4. Open the decoded session in Viewer.
5. Import the same decoded session into Blender.
6. See stable geometry, roads, building volumes, ground surfaces, markings, point objects, and available GLB model instances.
7. Diagnose failures from clear logs and docs.

**Current status (workspace):** the Capture → decode → Viewer → Blender chain is **working** for intended use. Remaining UX/product gaps are incremental (see Viewer layer structure below, pipeline manifest, etc.).

## Workstreams

### 1. Decode Pipeline

Status: partially productionized.

Done:

- Raw capture export exists.
- ALD decode exists.
- VT protobuf envelope extraction exists.
- ROFL stream parser exists.
- GeoJSON layer classification exists.
- Model asset extraction exists as a script.
- Electron now invokes model asset extraction after ROFL decode.

Next:

- Add a single machine-readable decode manifest with version, script versions, counts, and warnings.
- Make failed model downloads non-fatal but visible in UI.
- Remove stale text saying ROFL is opaque.
- Add regression checks for feature counts on known sessions.

### 2. Electron App

Status: usable prototype.

Next:

- Surface decode stages in UI: capture, first pass, ROFL pass, model extraction.
- Show model asset counts and failed downloads.
- Add a production log file in user data.
- Review `webSecurity: false` and document why it is currently required.
- Ensure packaged app includes all scripts required by the pipeline.

### 3. Viewer

Status: **stable for visual QA** (MapGL + raster underlay canvas + decoded vector canvas). Optional `GeoJsonSource` batching remains **off by default** (`VIEWER_USE_GEOJSON_BATCH = false`) due to MapGL v1 instability.

Next (priority: **layer structure**):

- **Group / preset the sidebar:** e.g. Base map, Transport, Buildings, Green/Water, Points, Models — map to the same internal layer ids.
- **Align UI order with `RENDER_ORDER`** (or document the difference and add a “draw order” tooltip).
- Quick summary panel: session path, feature counts, raster tile count, model asset summary, decode warnings.
- Optional “Refresh all visible layers” when crossing the heavy layer threshold so `featureLimitForLayer` stays consistent without toggling each box.
- Link or copy-paste hint for Blender import path / `decoded/latest.json`.

### 4. Blender Add-on

Status: substantial importer exists.

Next:

- Add versioned import report after each import.
- Add graceful handling for sessions without model assets.
- Add a lightweight smoke import mode for QA.
- Document exact Blender versions tested.
- Decide packaging format for add-on distribution.

### 5. Native Addon

Status: present but not the active source of truth.

Next:

- Decide: either wire it into the real pipeline with tests, or mark it experimental.
- If kept, compare outputs byte-for-byte or feature-for-feature with JS decoder.
- Remove performance claims until measured in the current pipeline.

### 6. Documentation

Status: improving.

Next:

- Keep `docs/AGENT_ONBOARDING.md` current.
- Keep `docs/VIEWER_LAYERS.md` in sync when `RENDER_ORDER` or layer file mapping changes.
- Keep this roadmap current.
- Fix mojibake in older Russian docs.
- Add `docs/DATA_FORMATS.md` for capture JSON, VT envelope, ROFL streams, metatile dictionaries, Blender manifests.
- Add `docs/RELEASE_CHECKLIST.md`.

## Immediate Backlog

1. **Viewer layer structure:** группы/пресеты в панели, согласование порядка с `RENDER_ORDER`, опционально «обновить все видимые слои» — см. `docs/VIEWER_LAYERS.md`.
2. Run model extraction on the latest rich geometry session and inspect results.
3. Add `docs/DATA_FORMATS.md`.
4. Add decode manifest output.
5. Add syntax and fixture-count checks to npm scripts.
6. Fix root README encoding or rewrite it cleanly.
7. Add UI indication for model extraction results.
8. Audit package build includes and ignored generated data behavior.

## Coordination With Multiple Agents

Use this ownership split to avoid collisions:

- Codex: pipeline, docs, production readiness, tests, release structure.
- Cursor: UI polish, Viewer improvements, Blender UX, small focused fixes.

Before starting a task, each agent should read:

1. `docs/AGENT_ONBOARDING.md`
2. `docs/PRODUCTION_ROADMAP.md`
3. For Viewer layer work: `docs/VIEWER_LAYERS.md`
4. The specific source file they will edit

After finishing a task, each agent should update docs if behavior changed.
