/**
 * Helpers for map.patchStyleState.
 *
 * VT URLs append `&dt=` from DefaultSource options (`constructTileUrl`). In the MapGL v1 bundle from
 * mapgl.2gis.com, `updateDataToggle()` only calls `defaultSource.setDataType` with either `undefined`
 * or the fixed pair `["static","immersive_roads"]` when `immersiveRoadsOn` is true — there are no
 * season/winter/summer-style literals beside `dt` / `setDataType`. Seasonal tree meshes therefore come
 * from tile data and region, not from extra `dt` tokens in this API surface.
 *
 * We still route `setDataType` through `applyDefaultSourceDataType` after patches so Capture/Viewer stay
 * aligned with immersive roads and can merge additional tokens if MapGL ever exposes them.
 */
(function () {
  const g = typeof window !== "undefined" ? window : globalThis;

  /** Matches minified `ox` used next to `immersive_roads` in MapGL v1 `updateDataToggle`. */
  const MAPGL_DEFAULT_SOURCE_DT_IMMERSIVE = Object.freeze(["static", "immersive_roads"]);

  /** Видимые отличия: immersive — максимум 3D/деревьев по стилю; light — упрощённая картинка. */
  const SEASON_PRESETS = {
    spring: { graphicsPreset: "immersive", immersiveRoadsOn: true, terrainEnabled: true },
    summer: { graphicsPreset: "immersive", immersiveRoadsOn: true, terrainEnabled: true },
    autumn: { graphicsPreset: "normal", immersiveRoadsOn: true, terrainEnabled: true },
    winter: { graphicsPreset: "light", immersiveRoadsOn: true, terrainEnabled: true },
  };

  /** Placeholder for future MapGL `dt` tokens (none known for season in current bundle). */
  function extraDefaultSourceDataTypes(_mergedStyleState) {
    return [];
  }

  function mergeDefaultSourceDataTypes(immersiveRoadsOn, extra) {
    if (!immersiveRoadsOn) return undefined;
    const add = (Array.isArray(extra) ? extra : []).filter(Boolean);
    const out = [...MAPGL_DEFAULT_SOURCE_DT_IMMERSIVE];
    for (const t of add) {
      if (!out.includes(t)) out.push(t);
    }
    return out;
  }

  function applySeasonPreset(state) {
    if (!state || typeof state !== "object") return {};
    const season = state.mapSeason;
    if (!season || season === "auto") return { ...state };
    const ov = SEASON_PRESETS[season];
    if (!ov) return { ...state };
    return { ...state, ...ov };
  }

  /**
   * Resolved `dt` list for `defaultSource.setDataType` (undefined = omit immersive pair, matching MapGL).
   * @param {object} state — StyleState fields + optional mapSeason
   */
  function getDefaultSourceDataTypesForStyleState(state) {
    const merged = applySeasonPreset(state);
    const immersive = Boolean(merged.immersiveRoadsOn);
    return mergeDefaultSourceDataTypes(immersive, extraDefaultSourceDataTypes(merged));
  }

  function resolveMapDefaultSource(map) {
    if (!map) return null;
    if (typeof map.getDefaultSource === "function") return map.getDefaultSource();
    const impl = map._impl;
    if (impl && typeof impl.getDefaultSource === "function") return impl.getDefaultSource();
    return null;
  }

  /**
   * Call after `patchStyleState` with the same style object that includes `mapSeason` (if any).
   */
  function applyDefaultSourceDataType(map, styleStateWithSeason) {
    // By default do not force default source dt tokens; forcing `static,immersive_roads`
    // can hide season-specific objects that are present on production 2GIS.
    if (!styleStateWithSeason || styleStateWithSeason.forceDefaultSourceDataType !== true) return;
    const src = resolveMapDefaultSource(map);
    if (!src || typeof src.setDataType !== "function") return;
    src.setDataType(getDefaultSourceDataTypesForStyleState(styleStateWithSeason));
  }

  function maybeInstallDtFetchLogger() {
    try {
      const qs =
        typeof location !== "undefined" && new URLSearchParams(location.search).get("debugDt");
      const ls = typeof localStorage !== "undefined" && localStorage.getItem("mapglDebugDt") === "1";
      if (!qs && !ls) return;
      if (g.__mapglDtFetchLoggerInstalled) return;
      g.__mapglDtFetchLoggerInstalled = true;
      const orig = g.fetch;
      if (typeof orig !== "function") return;
      g.fetch = function mapglDtFetchWrap(input, init) {
        let url = "";
        if (typeof input === "string") url = input;
        else if (input && typeof input.url === "string") url = input.url;
        if (url && url.includes("dt=")) {
          console.info("[mapgl debugDt]", url);
        }
        return orig.call(this, input, init);
      };
    } catch (_) {
      /* ignore */
    }
  }

  maybeInstallDtFetchLogger();

  /**
   * Готовит объект для map.patchStyleState (без поля mapSeason).
   * @param {object} state — поля StyleState + опционально mapSeason: auto|spring|summer|autumn|winter
   */
  function toPatchStyleState(state) {
    const merged = applySeasonPreset(state);
    const { mapSeason: _dropSeason, forceDefaultSourceDataType: _dropDtFlag, ...patch } = merged;
    return patch;
  }

  g.MapStyleStateHelpers = {
    SEASON_PRESETS,
    applySeasonPreset,
    toPatchStyleState,
    MAPGL_DEFAULT_SOURCE_DT_IMMERSIVE,
    mergeDefaultSourceDataTypes,
    getDefaultSourceDataTypesForStyleState,
    resolveMapDefaultSource,
    applyDefaultSourceDataType,
  };
})();
