# Parallel work: ownership by domain (no “track letters”)

This document **fixes ownership** when several agents or chats work at once: who may touch which files so merges stay predictable. It does **not** use Track A/B naming — only **domains** and explicit merge rules.

- Onboarding and file index: [AGENT_ONBOARDING.md](AGENT_ONBOARDING.md)
- How to run parallel agents (briefs, merge order, checklist): [MULTI_AGENT.md](MULTI_AGENT.md)

## Two domains (why split)

- **UI & presentation** — what the user sees and clicks: Electron shell, MapGL/Viewer pages, stable preload API, Blender add-on *UI* (panels, operators wiring, labels).
- **Data pipeline** — bytes and formats: proxy, `captureStore`, decoders, `decoded/` layout, model/raster scripts, Blender *geometry import* (`import_*`, meshes, collections).

```mermaid
flowchart LR
  subgraph ui [UI and presentation]
    ElectronChrome[Electron chrome windows menus]
    PreloadAPI[preload API surface]
    CapturePage[index.html MapGL UX]
    ViewerPage[viewer.html layers layout]
    BlenderUI[blender panels operators wiring]
  end
  subgraph data [Data pipeline]
    Proxy[proxy captureStore]
    Decode1[decode-captures.js]
    Decode2[decode-rofl-streams.js]
    Models[extract-2gis-model-assets.js]
    Raster[capture-raster-underlay.js]
    BlenderGeom[blender import geometry parsers]
  end
  CapturePage --> PreloadAPI
  ViewerPage --> PreloadAPI
  PreloadAPI --> Proxy
  Proxy --> Decode1 --> Decode2 --> Models
  Decode2 --> Raster
  Models --> BlenderGeom
  BlenderUI --> BlenderGeom
```

---

## Domain: UI & presentation

**Owns:** UX, layout, accessibility, panel stability, renderer calls, MapGL options driven by controls, window packaging.

### Primary files

| Area | Path | Notes |
|------|------|--------|
| Main process (shell) | [electron/main.js](../electron/main.js) | Window size, custom chrome, loading `index.html` / `viewer.html`, `pathToFileURL`, `window-control`, `menu-popup`, `hard-reset-session`. **Do not** change proxy rules, `captureStore`, or `runDecodePipeline` unless coordinated with whoever owns the **data pipeline** for that change. |
| Preload | [electron/preload.js](../electron/preload.js) | Stable `window.electronAPI` / `dgisEnv` names; thin `invoke` wrappers only. |
| Capture page | [tools/mapgl-capture/index.html](../tools/mapgl-capture/index.html) | MapGL bootstrap, stats, log, export, viewer entry. |
| Viewer | [tools/mapgl-capture/viewer.html](../tools/mapgl-capture/viewer.html) | Layout, layer toggles, canvases, resize observers. |
| Map style from UI | [tools/mapgl-capture/map-style-state.js](../tools/mapgl-capture/map-style-state.js) | `patchStyleState`, MapGL-facing toggles **for user-driven map behavior** (not inventing new tile binary formats here). |
| Packaged app | [package.json](../package.json) (`build`) | Icons, `asarUnpack`, installer artifacts. |
| Blender add-on UI | [tools/mapgl-capture/blender_import_2gis.py](../tools/mapgl-capture/blender_import_2gis.py) | `bl_info`, `Panel`, `PropertyGroup`, operator classes, button labels, default paths in the UI, **presets of import options**. |

### Out of scope (unless explicitly asked with pipeline owner)

- `runDecodePipeline`, URL filtering in the proxy, protobuf/ROFL parsing, generating `rofl-*.geojson`, heavy mesh/material logic in `import_*`.

### Coder brief template (UI domain)

> You only touch **UI & presentation**. Do **not** edit `decode-*.js`, `extract-2gis-model-assets.js`, `capture-raster-underlay.js`, or heavy `import_*` in the Blender file. Do **not** change proxy / `captureStore` / `runDecodePipeline` in `main.js` without a coordinated plan. Work in: `index.html`, `viewer.html`, `preload.js`, chrome/menu in `main.js`, Blender panels. Task: …

---

## Domain: data pipeline

**Owns:** what enters `captureStore`, canonical URLs, decoder compatibility, `latest.json` / session artifacts, GLB pipeline, Blender geometry import.

### Primary files

| Area | Path |
|------|------|
| Main process (data) | [electron/main.js](../electron/main.js) — HTTP proxy, `captureStore`, save JSON, **`runDecodePipeline`**, `runRasterUnderlay`, decode/raster IPC handlers |
| Decoders | [decode-captures.js](../tools/mapgl-capture/decode-captures.js), [decode-rofl-streams.js](../tools/mapgl-capture/decode-rofl-streams.js) |
| Models & raster | [extract-2gis-model-assets.js](../tools/mapgl-capture/extract-2gis-model-assets.js), [capture-raster-underlay.js](../tools/mapgl-capture/capture-raster-underlay.js) |
| Optional native speedup | [native-addon/](../native-addon/) |
| Blender import core | [blender_import_2gis.py](../tools/mapgl-capture/blender_import_2gis.py) — `import_decoded_scene`, `import_*`, GeoJSON parsing, meshes, collections, origin |

### Contract docs when formats change

- [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md)
- [DATA_COVERAGE_AUDIT.md](DATA_COVERAGE_AUDIT.md)
- [DATA_GAPS_AND_STYLE_TOGGLES.md](DATA_GAPS_AND_STYLE_TOGGLES.md)

### Out of scope (unless UI needs a new control — coordinate)

- Visual theme of Electron, Viewer grid/flex, ordering of Capture buttons without a functional requirement.

### Coder brief template (data pipeline domain)

> You only touch the **data pipeline**. Do **not** change Viewer/Capture visual theme or layout unless required for a new flag. Work in: proxy / `captureStore` / `runDecodePipeline` in `main.js`, `decode-*.js`, extractors, `blender_import_2gis.py` geometry. Task: …

---

## Shared contract (merge safety)

### 1. `preload.js`

- **UI domain** keeps **stable method names and argument shapes** used by HTML/Viewer.
- **Data pipeline** may add **new** `ipcRenderer.invoke` entries; do **not** rename or remove existing methods without explicit coordination.

### 2. `main.js`

Single file, **two regions** (search comments `UI shell` / `Data pipeline` in [main.js](../electron/main.js)). Prefer **sequential** merges: **data pipeline first** when both touch `main.js`, then UI on top of stable IPC — or one PR with clearly separated hunks.

Avoid two agents editing the **same hunk** at the same time.

### 3. `decoded/latest.json` and session file set

- **Owner: data pipeline.**  
- UI domain only **displays** paths and user-facing errors.

### 4. Viewer layers vs GeoJSON files

- [VIEWER_LAYERS.md](VIEWER_LAYERS.md) — `RENDER_ORDER` and checkbox mapping.
- **Data pipeline** adds or renames decoded outputs.
- **UI domain** adds toggles / draw order when the **set of layers** exposed to the user changes.

### 5. `ipcMain` handler map (reference)

| Handler | Primary domain |
|---------|----------------|
| `window-control`, `menu-popup`, `hard-reset-session` | UI |
| `dialog-pick-json`, `dialog-pick-folder`, `path-to-file-url` | UI (UX); pipeline may extend return shape — coordinate |
| `settings-get-api-key`, `settings-set-api-key` | Shared (pipeline reads for raster/decode; UI exposes field) |
| `decode-capture-json`, `generate-raster-underlay` | Pipeline |
| `get-captures`, `clear-captures`, `save-captures`, `get-stats` | Pipeline |
| `get-decoded-captures` | Pipeline (reads `decoded/`) |
| `get-captures` event `capture-added` | Pipeline emits, UI consumes |
| `open-external`, `get-user-data-path`, `get-version`, `get-runtime-info` | UI / shared info |
| `dgis-get-mapgl-proxy-url` (sync) | Pipeline |

---

## “Addon” naming

- **Blender add-on** = [blender_import_2gis.py](../tools/mapgl-capture/blender_import_2gis.py): panels/operators = **UI domain**, `import_*` core = **data pipeline**.
- **Native addon** ([native-addon/](../native-addon/)) = **data pipeline** (decode performance). If the app needs a **toggle or status**, the **copy/button** is **UI domain**, wiring and implementation **data pipeline**.

---

## Optional: four-step workflow (any models)

Not tied to vendor names — use as a **process** on top of the two domains:

1. **Research** — docs, APIs, captures, risks; **no** architecture decisions, **no** production rewrites.
2. **Plan** — one owner decides scope, files to touch, risks; **no** code until agreed.
3. **Code** — minimal patch in **one** domain per PR unless pre-split; follow templates above.
4. **Review** — bugs, edge cases, perf; no silent refactors.

Final merge order when both domains touched `main.js`: **pipeline first**, then **UI**.
