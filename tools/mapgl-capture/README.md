# MapGL response capture

Local harness for collecting real 2GIS MapGL network responses before writing a decoder.

It loads the official MapGL JS API, initializes a map with a user-provided access key, intercepts `fetch` and `XMLHttpRequest`, and also registers a local Service Worker so MapGL worker requests can be captured. It stores matching responses for:

- `/vt`
- `/v2/ald`

## Usage

1. Open `http://127.0.0.1:8765/` after running `node server.js` from this folder.
2. Paste a 2GIS MapGL / Map Tiles API key in the key field.
3. Click `Init map`.
4. Pan, zoom, rotate, and pitch the map over the target area.
5. Click `Export captures` to download JSON with captured response bodies encoded as base64.

The page does not hardcode API keys. If you create local capture output or a `config.local.js`, both are ignored by Git.

## Decode captures

Run:

```bash
node decode-captures.js
```

The decoder reads the newest capture from `captures/` and writes decoded output to `decoded/`.

- `/v2/ald` responses are written as readable GeoJSON.
- `/vt` responses are parsed as a protobuf envelope, and each inner `ROFL` payload is extracted as `*.rofl.bin`.
- Decoded summaries redact API keys and session ids from URLs.

To inspect extracted `ROFL` payloads:

```bash
node inspect-rofl.js
```

## Output shape

Each captured item has:

- `id`
- `kind`: `vt` or `ald`
- `url`
- `method`
- `status`
- `contentType`
- `responseType`
- `byteLength`
- `bodyBase64`
- `capturedAt`

This is intentionally raw. The next step is to group examples by endpoint and start a decoder against the exported fixtures.

## Decoded viewer (`viewer.html`)

After captures are decoded into `decoded/<session>/`, open the **viewer** in a browser over HTTP (not `file://`):

```bash
# from repo root
npm run serve-mapgl
# then open http://127.0.0.1:8765/viewer.html
```

Optional: **`?mapglKey=YOUR_KEY`** stores the MapGL key in `localStorage` for faster reloads.

Canvas overlays (PNG underlay + decoded GeoJSON layers), sync with MapGL camera at close zoom / 3D, and layer file mapping are documented in **[`docs/VIEWER_LAYERS.md`](../docs/VIEWER_LAYERS.md)**.
