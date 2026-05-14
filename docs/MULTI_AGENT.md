# Мультиагентная работа (параллельные чаты / субагенты)

Формат ответа (роли, Patch Scope, Anti-Chaos): **[AGENT_RESPONSE_FORMAT.md](AGENT_RESPONSE_FORMAT.md)**.

## Зачем

- **UI & presentation** и **data pipeline** делят один `electron/main.js` и один `blender_import_2gis.py`; без правил два агента ломают друг друга мержами.
- Параллельно имеет смысл, когда зоны **не пересекаются** или заранее согласован контракт (новый IPC, новый файл в `decoded/`).

## Два домена (кратко)

| Домен | Что делаем | Чего не трогаем без согласования |
|-------|------------|-----------------------------------|
| **UI & presentation** | Electron chrome, `index.html` / `viewer.html`, `preload.js`, панели Blender | прокси, `decode-*.js`, ROFL, тяжёлый `import_*` |
| **Data pipeline** | прокси, захват, декод, `decoded/`, экстракторы, геометрия в Blender | тема/раскладка UI без нужды |

Подробные таблицы и IPC — **[AGENT_TRACKS.md](AGENT_TRACKS.md)**.

## Как запускать в Cursor

1. Два чата / два фоновых агента с **разными** брифами (шаблоны ниже).
2. **Порядок merge**, если оба трогали `main.js`: сначала **data pipeline** (контракт и IPC), потом **UI** поверх стабильного API.
3. Либо один агент и одна ветка с двумя последовательными задачами — меньше конфликтов.
4. Если pipeline поменял имена/набор GeoJSON — обновить viewer и **[VIEWER_LAYERS.md](VIEWER_LAYERS.md)**.

## Шаблон брифа: только UI

> Ты работаешь только в домене **UI & presentation**. Не правь `decode-captures.js`, `decode-rofl-streams.js`, `extract-2gis-model-assets.js`, `capture-raster-underlay.js`, HTTP-прокси, `captureStore`, `runDecodePipeline` в `main.js`, и тяжёлый геометрический `import_*` в `blender_import_2gis.py`. Работай в: `index.html`, `viewer.html`, `preload.js`, chrome/menu в `main.js`, панели Blender. Задача: …

## Шаблон брифа: только data pipeline

> Ты работаешь только в домене **data pipeline**. Не меняй внешний вид и раскладку capture/viewer без необходимости. Работай в: прокси, `captureStore`, `runDecodePipeline` в `main.js`, `decode-*.js`, экстракторы, `blender_import_2gis.py` (импорт геометрии). Задача: …

## Контракт (кратко)

- **preload**: UI держит стабильные имена методов; pipeline может **добавлять** новые `invoke`, не переименовывая старые.
- **`decoded/latest.json`** и файлы сессии — зона **pipeline**; UI только показывает пути и ошибки.
- Новый слой в UI — согласовать имя файла с **VIEWER_LAYERS.md**.

## Чеклист перед merge

- [ ] Нет ли двух правок в одном **регионе** `main.js` (комментарии `UI shell` / `Data pipeline`)?
- [ ] Preload: только добавления или явно согласованный breaking change?
- [ ] Менялся ли формат `decoded/` → обновлены viewer и **VIEWER_LAYERS.md**?
- [ ] После правок pipeline — прогон decode на тестовом capture?

## Тяжёлый decode

См. heap дочерних процессов в `electron/main.js` и память в `decode-rofl-streams.js`. Бриф для агента на pipeline: «не ломать `summary.json` и имена выходов без миграции viewer/importer».

## Опционально: четырёхшаговый процесс

См. конец **[AGENT_TRACKS.md](AGENT_TRACKS.md)** — Research → Plan → Code → Review поверх двух доменов.
