# Архитектура проекта «2GIS Capture» и связь с MapGL / 2GIS API

Документ для дальнейших фиксов: как устроен репозиторий, какие внешние API задействованы, где проходит поток данных и какие ограничения у браузерного/Electron-стека.

---

## 1. Внешние платформы: 2GIS MapGL и Map Tiles API

### 1.1. MapGL JS API (клиентская библиотека карты)

- **Назначение:** WebGL-карта 2GIS в браузере/Electron; загрузка стилей, тайлов, моделей; управление камерой и слоями.
- **Подключение в проекте:** тег `<script src="https://mapgl.2gis.com/api/js/v1"></script>` в `tools/mapgl-capture/index.html` и `viewer.html`.
- **Глобальный объект:** после загрузки скрипта доступен **`mapgl`** (в т.ч. при асинхронной подгрузке чанков — в коде есть ожидание `waitForMapgl()` во Viewer).
- **Инициализация карты:** `new mapgl.Map(containerId | HTMLElement, options)`.
  - Обязательные/типовые поля: `key`, `center` (в документации и в коде — **`[lng, lat]`**), `zoom`, `pitch`, `rotation`.
  - В проекте дополнительно: **`zoomControl: false`** — скрывает стандартные кнопки +/- ([документация по controls](https://docs.2gis.com/en/mapgl/map/configuration/controls)).
- **Стиль / данные:** библиотека сама запрашивает сетевые ресурсы (часто **`fetch`** и **`XMLHttpRequest`**, часть трафика может идти из **Web Workers** — см. раздел про захват).
- **См. официально:**
  - [Quick start / First steps](https://docs.2gis.com/en/mapgl/start/first-steps)
  - [Map options (reference)](https://docs.2gis.com/en/mapgl/reference/interface#map-options)
  - [Конфигурация карты](https://docs.2gis.com/en/mapgl/map/configuration/overview)
  - [Стили](https://docs.2gis.com/en/mapgl/map-style/create)
  - [Объекты / источники данных](https://docs.2gis.com/en/mapgl/objects)

### 1.2. Map Tiles API (облачный сервис тайлов)

- **Назначение:** выдача **векторных тайлов** для MapGL; тарификация по числу запросов (условно «один запрос ≈ один векторный тайл»).
- **Ключ:** тот же ключ из [Platform Manager](https://platform.2gis.ru/), что и для MapGL в облаке; срок и тариф смотрятся в кабинете.
- **Ограничение по продукту:** прямой доступ к «сырым» векторным тайлам **без** MapGL/SDK **не поддерживается** коммерчески/документально — интеграция идёт через библиотеку.
- **См. официально:** [Map Tiles API overview](https://docs.2gis.com/en/maps/others/maptiles/overview)

### 1.3. Хосты и типичные URL (релевантно захвату)

В рантайме MapGL обращается не только к `mapgl.2gis.com`, но и к CDN/тайловым хостам вида **`*.2gis.com`** (например `*.maps.2gis.com`, `tile*-sdk.maps.2gis.com` и т.д.).

В проекте в логике прокси/матчинга фигурируют пути (не исчерпывающий список всего продукта, а то, что **целенаправленно сохраняем**):

| Тип в приложении | Типичные признаки пути | Назначение данных |
|------------------|------------------------|-------------------|
| `vt` | путь содержит сегмент **`/vt`** | векторный тайл (бинарный конверт в ROFL в пайплайне декода) |
| `ald` | путь содержит **`/v2/ald`** | ALD (в декоде — GeoJSON) |
| `metatile` | **`/metafiles/.../metatile.json`** (только JSON, не `.glb`) | метатайлы словаря/описания тайлов |

**Важно:** под `/metafiles/` лежат и **модели (.glb)** и прочие ресурсы — их **нельзя** отправлять через capture-proxy, иначе ломается MapGL (см. историю фикса в репозитории).

---

## 2. Цели приложения и границы системы

**Цель:** локально (без отдельного HTTP-сервера в production-сценарии Electron) **захватить** ответы MapGL по выбранным эндпоинтам, **сохранить** JSON с base64-телами, **декодировать** в каталог `decoded/`, **просмотреть** слои во Viewer и опционально импортировать в Blender.

**Не цель:** полная замена Platform Manager, прокси для всего интернета, MITM всех приложений.

---

## 3. Структура репозитория (физические модули)

```
New project/
├── electron/                    # Оболочка десктопа
│   ├── main.js                  # Главный процесс: окно, меню, IPC, HTTP-прокси, пайплайн декода
│   ├── preload.js               # contextBridge: dgisEnv, electronAPI
│   └── start-with-version.js    # Подстановка BUILD_VERSION в index.html + запуск Electron
├── tools/mapgl-capture/         # UI + скрипты захвата/декода (грузится как file:// из Electron)
│   ├── index.html               # Capture: карта, прокси-обёртки fetch/XHR, SW, статистика
│   ├── viewer.html              # Viewer: выбор JSON/папки, MapGL фон, GeoJSON слои
│   ├── capture-sw.js            # Service Worker: дублирующий перехват fetch (worker-трафик частично)
│   ├── decode-captures.js       # JSON захвата → decoded/<session>/ (ALD GeoJSON, VT→rofl.bin, metatile)
│   ├── decode-rofl-streams.js # Второй проход: классификация ROFL → rofl-*.geojson, latest.json
│   ├── server.js                # Опциональный локальный сервер (разработка без Electron)
│   └── blender_import_2gis.py # Аддон Blender
├── native-addon/                # C++ N-API (rofl_decoder.node) + JS fallback в index.js
├── scripts/                     # Вспомогательные скрипты сборки (rebuild-dist и т.д.)
├── assets/                      # Логотипы
├── Design MockUps/              # Макеты (в portable по package.json не включаются)
├── docs/                        # Документация (этот файл)
├── STRUCTURE.md, PROJECT_SUMMARY.md, README.md  # Уже существующие обзоры
└── package.json                 # electron-builder, исключения из asar
```

---

## 4. Процессы Electron и IPC

### 4.1. Главный процесс (`electron/main.js`)

| Обязанность | Детали |
|-------------|--------|
| **Окно** | `BrowserWindow`, `partition: persist:2gis-capture(-dev)`, `webSecurity: false` (исторически для file:// + mixed/proxy). |
| **Меню** | Windows: кастомный chrome + `Menu.setApplicationMenu(null)`; пункты View в шаблоне + `menu-popup` IPC. |
| **HTTP-прокси** | `http.createServer` на **`127.0.0.1:0`**; апстрим по HTTPS на хост из **`X-DGIS-Proxy-Target`** или по умолчанию `mapgl.2gis.com`. |
| **Захват в main** | `shouldCapture(url)` по **каноническому** URL; тела в `captureStore`, событие `capture-added` в renderer. |
| **Декод** | `runDecodePipeline(absJsonPath)` → `decode-captures.js` → при наличии `decode-rofl-streams.js` второй проход. |
| **Диалоги** | `dialog-pick-json`, `dialog-pick-folder`, `path-to-file-url`, `decode-capture-json`, `save-captures`, … |

### 4.2. Preload (`electron/preload.js`)

Экспорт в renderer:

- **`dgisEnv`:** `isDev`, **`mapglProxyUrl`** (синхронно через `sendSync` — до первого запроса MapGL).
- **`electronAPI`:** `getCaptures`, `clearCaptures`, `saveCaptures`, `getStats`, `getDecodedCaptures`, `getRuntimeInfo`, `hardResetSession`, `pickJsonFile`, `pickFolder`, `pathToFileUrl`, `decodeCaptureJson`, управление окном/меню, `onCaptureAdded`.

### 4.3. Renderer (Capture / Viewer)

- **Нет** `nodeIntegration`; только то, что проброшено в `electronAPI` / `dgisEnv`.
- **CSP** в HTML: разрешены `https://*.2gis.com`, `http://127.0.0.1:*`, inline-скрипты (для прототипирования).

---

## 5. Поток данных: от карты до Blender

### 5.1. Захват (Capture, `index.html`)

1. **Подмена транспорта до прокси** (`__ensureMapglProxyFetch` в head + доустановка из `getRuntimeInfo`):
   - Для URL **`https://*.2gis.com`** с путями, похожими на **`/vt`**, **`/v2/ald`**, **`.../metatile.json`**, запрос перенаправляется на `http://127.0.0.1:<port>/__dgis_capture__` с заголовком **`X-DGIS-Proxy-Target: <исходный https URL>`**.
   - Патчится и **`fetch`**, и **`XMLHttpRequest`** (MapGL часто грузит тайлы через XHR).
2. **Параллельно** в том же документе: обёртки **`fetch` / XHR** пишут в in-page **`captureStore`** совпадения по regex (для браузерного режима и дублирования логики).
3. **Service Worker** (`capture-sw.js`): те же regex; полезен, если запросы идут через SW; **worker внутри MapGL** основной патч на главном потоке не видит**.
4. **Main `captureStore`:** используется для **статистики в UI Electron** и для **экспорта** (`save-captures`).

### 5.2. Экспорт

- `save-captures`: диалог сохранения JSON → запись файла → **`runDecodePipeline(filePath)`** (те же скрипты, что и из Viewer).

### 5.3. Декод (`decode-captures.js`)

- Вход: JSON со схемой `mapgl-captures.v1`, массив **`captures`** с полями `kind`, `url`, `status`, `bodyBase64` / `data`, …
- Выход: каталог **`tools/mapgl-capture/decoded/<имя_файла_без_json>/`**
  - ALD → объединённый **`ald-combined.geojson`**
  - VT → protobuf-разбор, извлечение **`*.rofl.bin`**, вспомогательные geojson-кандидаты/строки
  - metatile → JSON-артефакты для словарей
  - **`summary.json`**, **`README.md`**

Запуск из CLI: `node decode-captures.js [path/to/capture.json]`; без аргумента — последний файл из `captures/`.

### 5.4. Второй проход (`decode-rofl-streams.js`)

- Вход: каталог сессии после `decode-captures.js`.
- Выход: набор **`rofl-*.geojson`**, отчёты, **`decoded/latest.json`** (для Viewer и Blender).

### 5.5. Viewer (`viewer.html`)

- **MapGL** — базовая карта и проекция координат.
- **Растр:** при наличии артефактов `raster-underlay/` PNG рисуются в **`#underlay-canvas`** поверх карты.
- **Декодированные векторные слои:** рисуются в **`#decoded-canvas`** через **Canvas 2D** (не тысячи `Polyline`/`HtmlMarker` на каждый feature). Порядок отрисовки задаётся массивом **`RENDER_ORDER`** в скрипте страницы.
- Данные подгружаются из **`file://`** или относительных URL (`pathToFileUrl` в main для абсолютных путей Windows/macOS).
- Режим **`VIEWER_USE_GEOJSON_BATCH`** по умолчанию **`false`**: батч через `GeoJsonSource` + `map.addLayer()` оставлен как опциональный путь; в MapGL v1 на динамических слоях встречался краш рендер-цикла (`T.forEach is not a function`).
- Выбор **JSON** / **папки decode**, режим источника (capture vs decoded), загрузка Viewer; IPC **`decodeCaptureJson`**, **`generateRasterUnderlay`**, настройки ключа и т.д. — см. `preload.js`.

Подробнее о слоях и планах по структуре UI: **`docs/VIEWER_LAYERS.md`**.

### 5.6. Blender

- `blender_import_2gis.py` читает `decoded/` и `latest.json`; см. README в корне.

---

## 6. Схема хранения захвата (main process)

Элемент `captureStore` (упрощённо):

- `id`, `kind` (`vt` | `ald` | `metatile`), `url` (**канонический https**, не localhost), `status`, `byteLength`, `contentType`, `tileSet` (из query `ts`), `timestamp`, **`data`** (base64 тела ответа).

Связь с экспортом: при сохранении в JSON тела попадают в поле, совместимое с `decode-captures.js` (`captures[].data` / `bodyBase64`).

---

## 7. Native addon (`native-addon/`)

- Собирается в **`rofl_decoder.node`** (`binding.gyp`, target `rofl_decoder`).
- Экспортирует: `decodeProtobuf`, `extractRofl`, `extractStringPools`, `extractGeometryCandidates`.
- **`tools/mapgl-capture/decode-captures.js` в текущем виде использует собственную JS-реализацию** парсинга/пулов строк (см. функции `readProtobufFields`, `extractStringPools` в файле). Модуль `native-addon/index.js` **не подключён** из decode-скриптов напрямую — он предназначен как **ускоритель/общий API** для других сценариев или будущей интеграции.
- README про «25× быстрее» относится к **потенциалу** аддона, а не к тому, что каждый запуск `decode-captures.js` автоматически грузит `.node`.

---

## 8. Известные ограничения и риски для фиксов

| Тема | Суть |
|------|------|
| **Web Workers** | Запросы из worker не используют `window.fetch`/`XHR` страницы и не попадают в renderer-обёртки. В Electron есть частичное покрытие через `session.webRequest.onBeforeRequest` + redirect в локальный proxy (`electron/main.js`), но полнота по всем семействам запросов должна подтверждаться артефактами сессий. |
| **CSP** | Блокировка `127.0.0.1` или `*.maps.2gis.com` ломает карту/захват. |
| **metatile vs glb** | Проксировать только **`metatile.json`**, не все `/metafiles/`. |
| **`webSecurity: false`** | Упрощает жизнь с `file://` и смешанным контентом; для production нужен отдельный security review. |
| **Сборка `!**/*.md`** | Markdown из репозитория **не попадает** в asar portable — документация для разработчиков в git, не в установщике. |

### Статус ключевых спорных тем (на сегодня)

- **Worker capture:** `[inferred]` покрытие есть на уровне main-process redirect, но не следует считать абсолютным без проверки конкретных endpoint families в сохраненных артефактах.
- **Traffic capture (`jam.api.2gis.com`):** `[inferred]` покрытие неполное; текущий matcher в `electron/main.js` требует отдельного точечного улучшения.
- **DEM:** `[reverse-engineered]` код сохраняет raw payload (`dem-*.bin`) и индекс (`terrain-dem-index.json`), но полноценный общий декод формата не завершен.

---

## 9. Сопутствующая документация в репозитории

| Файл | Содержание |
|------|------------|
| `README.md` | Быстрый старт, обзор, Blender, сборка |
| `STRUCTURE.md` | Дерево модулей (частично пересекается с этим документом) |
| `PROJECT_SUMMARY.md` | История/сводка проекта |
| `tools/mapgl-capture/README.md` | Исходный harness + decode из CLI |
| `docs/VIEWER_LAYERS.md` | Viewer: `RENDER_ORDER`, файлы слоёв, лимиты отображения, план по группировке UI |

Рекомендация: при крупных изменениях обновлять **этот файл** (`docs/PROJECT_ARCHITECTURE.md`) и краткий раздел в `README.md` со ссылкой «Подробная архитектура: …». Изменения списка слоёв во Viewer — синхронно с `docs/VIEWER_LAYERS.md`.

---

## 10. Официальные ссылки (шпаргалка)

- MapGL first steps: https://docs.2gis.com/en/mapgl/start/first-steps  
- MapGL reference (Map, options): https://docs.2gis.com/en/mapgl/reference/class#map  
- MapGL controls: https://docs.2gis.com/en/mapgl/map/configuration/controls  
- Map Tiles API: https://docs.2gis.com/en/maps/others/maptiles/overview  
- Platform / keys: https://platform.2gis.ru/  
- Dev portal: https://dev.2gis.com/  

---

*Документ сгенерирован для сопровождения разработки; при расхождении с кодом приоритет у исходников в `electron/` и `tools/mapgl-capture/`.*
