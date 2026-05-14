# Viewer: слои и структура UI

Документ описывает **текущее** устройство слоёв во `tools/mapgl-capture/viewer.html` и что имеет смысл улучшать дальше (структура панели, пресеты, согласованность с порядком отрисовки).

## Рендеринг (как это устроено сейчас)

1. **MapGL** — подложка (стиль, ключ, проекция). Используется `map.project([lng, lat])` для перевода геометрии в пиксели canvas.
2. **`#underlay-canvas`** — опциональные **PNG** из `decoded/<session>/raster-underlay/` (после `capture-raster-underlay.js`).
3. **`#decoded-canvas`** — векторные слои из GeoJSON файлов сессии; отрисовка **Canvas 2D** (линии, полигоны, точки).

Флаг **`VIEWER_USE_GEOJSON_BATCH`** в `viewer.html` по умолчанию **`false`**. Альтернативный путь через `GeoJsonSource` + `map.addLayer()` оставлен в коде для экспериментов; на MapGL v1 он приводил к падению рендер-цикла. Рабочий режим — **canvas**.

## Синхронизация overlay с камерой MapGL

Пиксели из **`map.project([lng, lat])`** считаются **относительно контейнера карты** (см. документацию MapGL). Между элементом **`#map`** и **`#decoded-canvas`** на каждом кадре пересчитывается смещение **`projectCanvasOffsetDx` / `projectCanvasOffsetDy`** (`getBoundingClientRect()`), чтобы 2D overlay совпадал с DOM-областью MapGL, если flex/скролл сдвинули слои на доли пикселя.

### Цикл отрисовки (`scheduleCanvasDraw` / `runCanvasDrawFrame`)

- За один проход перерисовываются **underlay** и **decoded** (сначала общий `resizeCanvases()`, затем offset, затем растр и вектор).
- **Двойной `requestAnimationFrame`** используется только при «холодном» запуске отложенной отрисовки (после события, когда ещё нет активной цепочки кадров): так **`map.project`** чаще совпадает с матрицей камеры, уже применённой MapGL к тому же кадру. Во время **непрерывного** жеста цепочка идёт **одним** rAF на кадр, без удвоения нагрузки.
- **`canvasPainting`**: пока выполняется sync + paint, новые вызовы `scheduleCanvasDraw` не открывают второй параллельный пайплайн (хвост `canvasTailFrames` от событий при этом всё равно накапливается).
- Перед пересчётом offset вызывается лёгкий **forced layout** по `#map` (`offsetWidth`), чтобы `getBoundingClientRect` не отставал от текущей вёрстки.

### События карты и хвост перерисовки

- События **`move`**, **`movestart`**, **`zoom`**, **`rotation`**, **`pitch`** увеличивают **`canvasTailFrames`** и ставят отрисовку (в зоне «плотного» зума — более длинный минимальный хвост).
- **`resize`**, **`moveend`**, **`pitchend`**, **`rotationend`**, **`zoomend`** — только **`scheduleCanvasDraw()`** без раздувания хвоста на каждое касание.
- **`idle`** обрабатывается **отдельно**: при приближении к зоне 3D (см. ниже) на каждый `idle` задаётся **удлинённый хвост**, потому что при догрузке экструзий и мешей MapGL часто шлёт серию `idle`, а **`isIdle()`** может кратковременно становиться `true` раньше, чем GL «успокоится».

### Зум с 3D (экструзии, immersive, стриминг мешей)

Функция **`overlayHeavyDetailZoom()`** — это **`map.getZoom() >= 16.25`** (порог в коде можно сдвинуть, если стиль/регион меняют момент появления 3D).

В этой зоне:

- **`isIdle()`** и событие **`idle`** нередко **дребезжат**, пока подгружается геометрия; если остановить цикл overlay на один кадр раньше, чем совпадёт проекция с GL, визуально получается «глитч» при зуме.
- Вводится **`canvasMapIdleStreak`**: после того как карта перестала считаться «в движении» (`isIdle() === true`), в зоне плотного зума цикл отрисовки **ещё несколько кадров** продолжает идти (**`holdHeavySettle`**), чтобы пережить кратковременные колебания idle.

### Размер backing-store canvas

- **`resizeCanvases()`** вызывается **один раз** в начале `runCanvasDrawFrame`, а не из каждого `drawRasterUnderlay` / `drawCanvasLayers`.
- Игнорируется смена размера буфера на **±1 px** относительно текущего (меньше лишних полных clear при микродрожании layout при перекладке слоёв / 3D).

### PNG raster underlay (`#underlay-canvas`)

- Тайлы в географии Web Mercator; при **pitch / rotation** один квад из **двух** треугольников в Canvas 2D даёт сильное **аффинное** искажение текстуры (не перспективно-корректная развёртка).
- В коде: при небольшом наклоне — **один квад** (два треугольника); при заметном наклоне — **полосы по широте** (разрез только по `v`), без плотной сетки N×N (она давала швы и тяжёлый FPS).
- Кадр для экрана собирается через **scratch canvas**, затем один **`drawImage`** на видимый underlay — меньше мерцания между `clearRect` и концом отрисовки.

### CSS композиции

У **`#underlay-canvas`** и **`#decoded-canvas`** заданы **`transform: translateZ(0)`** и **`backface-visibility: hidden`**, чтобы слой 2D стабильнее композился с WebGL поверхностью карты в браузере.

### Запуск viewer и ключ в браузере

- Открывать **`http://127.0.0.1:8765/viewer.html`** (из корня репозитория: **`npm run serve-mapgl`**), не через **`file://`** — иначе CSP/загрузка MapGL и файлов сессии могут вести себя непредсказуемо.
- Query-параметр **`?mapglKey=…`** записывает ключ в **`localStorage`** (`mapglCaptureKey`) для быстрого теста без ручного ввода в поле.

## Порядок отрисовки (`RENDER_ORDER`)

Ниже — порядок, в котором слои попадают на **`decoded-canvas`** (ниже в списке = рисуются **поверх** предыдущих):

1. `ald`
2. `building`
3. `road`
4. `roadOutline`
5. `trafficLines`
6. `rail`
7. `walkway`
8. `walkwaySurface`
9. `tileArea`
10. `pedestrianArea`
11. `roadShape`
12. `immersiveRoad`
13. `immersiveLine`
14. `immersiveArea`
15. `flowerbedArea`
16. `forestArea`
17. `greenRoadbedArea`
18. `waterArea`
19. `shoreArea`
20. `looseBuildingArea`
21. `sportArea`
22. `miscArea`
23. `area`
24. `streetFurniture`
25. `lightingPoint`
26. `trafficControlPoint`
27. `parkingPoint`
28. `transportStopPoint`
29. `poiPoint`
30. `sightPoint`
31. `fountainPoint`
32. `monumentPoint`
33. `recreationPoint`
34. `modelPoint`
35. `modelInstances`
36. `roadMarkingPoint`
37. `bush`
38. `tree`

После этого, если выбран exact sublayer, рисуется слой **`exact`** (поверх перечисленного).

Порядок **чекбоксов в левой панели** может **не совпадать** с `RENDER_ORDER` — это основной источник путаницы и то, что стоит поправить в рамках «структуры слоёв».

## Соответствие id слоя → файл в `decoded/<session>/`

| UI id (`ui.checks.*`) | Файл (относительно папки сессии) |
|----------------------|-----------------------------------|
| `ald` | `ald-combined.geojson` |
| `road` | `rofl-road.geojson` |
| `roadOutline` | `rofl-roadOutline.geojson` (falls back to filtering `rofl-road.geojson` in older decoded folders) |
| `trafficLines` | `traffic-lane-centerlines.geojson` (derived by `extract-traffic-lanes.js`; missing file renders as an empty layer for older decoded folders) |
| `rail` | `rofl-rail.geojson` |
| `walkway` | `rofl-walkway.geojson` |
| `walkwaySurface` | `rofl-walkway-surface.geojson` |
| `tileArea` | `rofl-tileArea.geojson` |
| `pedestrianArea` | `rofl-pedestrianArea.geojson` |
| `roadShape` | `rofl-roadShape.geojson` |
| `immersiveRoad` | `rofl-immersiveRoad.geojson` |
| `immersiveLine` | `rofl-immersiveLine.geojson` |
| `immersiveArea` | `rofl-immersiveArea.geojson` |
| `building` | `rofl-building.geojson` |
| `flowerbedArea` | `rofl-flowerbedArea.geojson` |
| `forestArea` | `rofl-forestArea.geojson` |
| `greenRoadbedArea` | `rofl-greenRoadbedArea.geojson` |

Green layer routing note:

- `Lawns/Green` includes `Flowerbed_quarter` and non-roadbed `Immersive_park_polygon_green`.
- `Green flat` includes `Flowerbed_quarter`, `Forest_quarter`, `Internal_forest_quarter`, `Suburban_forest_quarter`, `Immersive_park_polygon_green`, `Area_of_interest`, and `Supplementary_quarter` when `db_road_part=roadbed_flat`.
- `Green flat` also receives derived visual-green duplicates for `Pedestrian_quarter`, `Sport_quarter`, `Sport_place`, `Immersive_park_polygon_football`, and `Immersive_park_polygon_tennis`; these features keep their original category elsewhere and carry `derived_green_fill=true` in the green layer.
- `Misc` is not a generic landuse layer. In the current capture it mostly shows `Bridge_area` and `Kiosk`.
- Viewer display limits are intentionally higher for `Lawns/Green`, `Forest`, and especially `Green flat`; the Chelyabinsk capture has more than 12k `greenRoadbedArea` polygons, and older low limits could hide valid decoded greenery.

| `waterArea` | `rofl-waterArea.geojson` |
| `shoreArea` | `rofl-shoreArea.geojson` |
| `looseBuildingArea` | `rofl-looseBuildingArea.geojson` |
| `sportArea` | `rofl-sportArea.geojson` |
| `miscArea` | `rofl-miscArea.geojson` |
| `area` | `rofl-area.geojson` |
| `tree` | `rofl-tree.geojson` |
| `bush` | `rofl-bush.geojson` |
| `streetFurniture` | `rofl-streetFurniture.geojson` |
| `lightingPoint` | `rofl-lightingPoint.geojson` |
| `trafficControlPoint` | `rofl-trafficControlPoint.geojson` |
| `parkingPoint` | `rofl-parkingPoint.geojson` |
| `transportStopPoint` | `rofl-transportStopPoint.geojson` |
| `poiPoint` | `rofl-poiPoint.geojson` |
| `sightPoint` | `rofl-sightPoint.geojson` |
| `fountainPoint` | `rofl-fountainPoint.geojson` |
| `monumentPoint` | `rofl-monumentPoint.geojson` |
| `recreationPoint` | `rofl-recreationPoint.geojson` |
| `modelPoint` | `rofl-modelPoint.geojson` (+ опционально неразрешённые точки из `2gis-model-assets.json`) |
| `modelInstances` | `2gis-model-instances.geojson` |
| `roadMarkingPoint` | `rofl-roadMarkingPoint.geojson` |
| `exact` | фильтр по `rofl-stream-decoded.geojson` (sublayer) |

Дополнительно подгружаются: `rofl-sublayer-summary.json`, `raster-underlay/manifest.json`, `raster-reference.json` (для растра и Blender).

## Лимиты отображения

Функция **`featureLimitForLayer(name)`** уменьшает число feature’ов на canvas, если включено много слоёв (**`activeLayerCount() > 12`** — режим «heavy»). Это **только отображение**; полные GeoJSON на диске не обрезаются.

При переключении одного чекбокса вызывается **`renderOneLayer`** только для этого слоя. Если число активных слоёв сильно изменилось, лимиты других слоёв могут остаться с предыдущего прохода до полного **`renderAll()`** (например после **Select all** или повторной загрузки Viewer).

## Рекомендуемые следующие шаги (структура слоёв)

1. **Сгруппировать чекбоксы** в UI по смыслу (дороги / здания / зелень / вода / точки / модели) и явно подписать порядок «снизу вверх» или синхронизировать порядок панели с `RENDER_ORDER`.
2. **Пресеты:** «Минимум», «Дороги+здания», «Все геометрии», «Точки+POI» — набор предопределённых включений.
3. **Кнопка «Обновить все видимые слои»** после массового включения/выключения — пересчитать лимиты для всех активных слоёв.
4. **Сводка в панели:** путь сессии, число объектов по ключевым слоям, число PNG растра, кратко по `2gis-model-assets.json`.

При изменении `RENDER_ORDER` или набора файлов обновляйте этот документ и при необходимости — подсказки в Blender-импорте, если порядок влияет на ожидаемую визуальную иерархию.
