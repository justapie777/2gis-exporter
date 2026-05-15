# 2GIS Capture - Desktop Application

Полноценное десктопное приложение для захвата, декодирования и просмотра данных 2GIS MapGL. Всё работает **без сервера** - нативно через Electron + C++ Addon.

**Agent onboarding:** [docs/AGENT_ONBOARDING.md](docs/AGENT_ONBOARDING.md). **Multi-agent playbook:** [docs/MULTI_AGENT.md](docs/MULTI_AGENT.md). **Answer format / Anti-Chaos:** [docs/AGENT_RESPONSE_FORMAT.md](docs/AGENT_RESPONSE_FORMAT.md). Root [AGENTS.md](AGENTS.md).  
**Production roadmap:** [docs/PRODUCTION_ROADMAP.md](docs/PRODUCTION_ROADMAP.md).  
**Viewer layers (draw order, files, next UX):** [docs/VIEWER_LAYERS.md](docs/VIEWER_LAYERS.md).  
**Data gaps and seasonal style toggles:** [docs/DATA_GAPS_AND_STYLE_TOGGLES.md](docs/DATA_GAPS_AND_STYLE_TOGGLES.md).  
**Data coverage audit:** [docs/DATA_COVERAGE_AUDIT.md](docs/DATA_COVERAGE_AUDIT.md).  
**Подробная архитектура, MapGL / Map Tiles API и потоки данных:** [docs/PROJECT_ARCHITECTURE.md](docs/PROJECT_ARCHITECTURE.md).

## 📋 Обзор

Приложение предоставляет удобный интерфейс для работы с картой 2GIS, перехватывая запросы к API, декодируя полученные данные (Protobuf, ROFL) и позволяя экспортировать результаты в удобные форматы (GeoJSON, JSON).

---

## 🚀 Быстрый старт

### 1. Запуск приложения

```bash
# Режим разработки (с DevTools)
npm run dev

# Или обычное
npm start
```

### 2. Использование Capture Page

1. **Введи API Key** от 2GIS
2. **Нажми "Initialize Map"** - карта загрузится
3. **Перемещай карту** - захваты происходят автоматически через HTTP прокси
4. **Следи за статистикой** - Total, /vt, /v2/ald, metafile
5. **Нажми "Export Capture"** - сохрани данные с автоматическим декодированием

---

## 🎨 Дизайн

Исходные макеты (**@4x PNG**): папка **`Design MockUps/`** в корне репозитория (`Capture Page.png`, `Viewer Page.png`, `Addon.png`). В portable-сборку они **не включаются** (остаются в git для дизайна и ревью).

### Capture Page (Главная)

**Левая панель:**
-  Тёмная тема (#1a1d24)
- 🟢 Зелёная кнопка "Initialize Map" (#00d4aa)
- 📊 Статистика в реальном времени
-  Лог с нумерацией захватов
- 🔄 Индикатор "Immersive Roads"

**Правая часть:**
- 🗺️ Интерактивная карта 2GIS
- ➕➖ Контролы зума
- 🎯 Координаты центра карты

---

## 🏗️ Архитектура

```
2GIS Capture App
├── Electron Main Process
│   ├── HTTP Proxy (port 8766) - перехват запросов к 2GIS
│   ├── IPC Handlers - API для renderer
│   ├── Native Addon Loader - загрузка C++ decoder
│   └── File System - сохранение данных
│
├── Renderer Process (HTML/JS)
│   ├── Capture UI - интерфейс захвата
│   ├── Map View - отображение карты
│   ├── Stats Display - статистика
│   └── Log Viewer - лог захватов
│
└── Native Addon (C++)
    ├── Protobuf Parser - парсинг protobuf данных
    ├── ROFL Decoder - декодирование ROFL формата
    └── Performance - 25x быстрее JavaScript
```

---

## 🔧 Технические детали

### HTTP Proxy

- **Порт:** динамический свободный порт на `127.0.0.1` (не фиксированный); актуальный URL прокси renderer получает через preload / `get-runtime-info`.
- **Цель:** перехват выбранных HTTPS-запросов к хостам `*.2gis.com` (см. `docs/PROJECT_ARCHITECTURE.md`).
- **Захватываемые типы (основные):**
  - `/vt` — векторные тайлы
  - `/v2/ald` — ALD
  - `…/metatile.json` под `/metafiles/` — только JSON метатайла (не все ресурсы `/metafiles/`)

### Electron IPC API

```javascript
// Renderer process
window.electronAPI.getCaptures()      // Получить все захваты
window.electronAPI.clearCaptures()    // Очистить захваты
window.electronAPI.saveCaptures()     // Сохранить с декодированием
window.electronAPI.getStats()         // Получить статистику
window.electronAPI.getDecodedCaptures() // Список декодированных
window.electronAPI.onCaptureAdded(cb)  // Подписка на события
```

### Native Addon (опционально)

Сборка: `npm run addon:build`. В типичном пайплайне декодирования **`decode-captures.js` использует свою JS-логику**; модуль `native-addon` может ускорить отдельные операции, если явно подключён в будущем. Подробнее: [docs/PROJECT_ARCHITECTURE.md](docs/PROJECT_ARCHITECTURE.md) (раздел Native addon).

---

## ⚡ Производительность

Основной путь декодирования в репозитории — **JavaScript** в `decode-captures.js` / `decode-rofl-streams.js`. Опциональный **native-addon** (`npm run addon:build`) может дать ускорение отдельных низкоуровневых операций, если будет явно интегрирован в пайплайн; см. [docs/PROJECT_ARCHITECTURE.md](docs/PROJECT_ARCHITECTURE.md).

**Viewer:** тяжёлые слои рисуются на **Canvas 2D** поверх MapGL, чтобы не создавать тысячи объектов MapGL на каждый feature. Синхронизация с камерой, зумом и подгрузкой 3D, растр и порядок слоёв — [docs/VIEWER_LAYERS.md](docs/VIEWER_LAYERS.md).

---

## 📦 Сборка

### Portable EXE

```bash
npm run build
```

**Результат:** `dist/2GIS-Capture.exe` (~70-150 MB)

### Installer (NSIS)

```bash
npm run build:installer
```

**Результат:** `dist/2GIS Capture Setup.exe`

### macOS (DMG и ZIP)

```bash
npm run build:mac
```

Сборка под **архитектуру текущего Mac** (без подписи Apple Developer). Артефакты: `dist/*.dmg` и `dist/*.zip`. Подробности: [BUILD.md](BUILD.md).

---

## Blender (аддон)

Файл: `tools/mapgl-capture/blender_import_2gis.py` (рядом с `decoded/` после экспорта из приложения).

1. Blender → **Edit** → **Preferences** → **Add-ons** → **Install…** — выбери этот файл.
2. Включи аддон **2GIS Capture (Blender)**.
3. Во вьюпорте **Sidebar (N)** → вкладка **2GIS** → панель **Capture**.
4. Папка decode: вручную или кнопка **Use Latest Export** (берёт `decoded/latest.json` рядом со скриптом или из `MAPGL_CAPTURE_ROOT`).
5. **Import map to scene** — основной импорт включённых слоёв.

---

## 🎯 Возможности

✅ **Desktop приложение** - не нужен браузер  
✅ **Захват** - выбранные ответы MapGL (`/vt`, `/v2/ald`, `metatile.json`) через локальный прокси  
✅ **Декодирование** - protobuf, ROFL, GeoJSON (основной путь — JS; addon опционален)  
✅ **Визуализация** - MapGL + canvas-слои декода + опциональный PNG underlay  
✅ **Экспорт** - JSON + base64 бинарные данные  

---

## 🔧 Требования

### Для сборки:
- Node.js >= 18.x
- npm >= 9.x
- Python 3.x (для node-gyp)
- Visual Studio Build Tools (опционально, для native addon)

### Для использования:
- **Windows 10/11 (64-bit)** — готовый portable/installer из `npm run build` / `npm run build:installer`.
- **macOS** — локальная сборка `npm run build:mac`; без нотаризации Gatekeeper может потребовать явное «Открыть» при первом запуске.

---

## 💡 Советы

### Разработка

- Используй `npm run dev` для режима с DevTools
- Proxy автоматически запускается с приложением
- Все захваты сохраняются в памяти приложения

### Production

- Собери portable EXE для распространения
- Данные сохраняются рядом с EXE в `userData/`
- Native addon — опциональное ускорение при отдельной интеграции; основной decode — JS

### Troubleshooting

**Карта не загружается:**
- Проверь API Key
- Убедись, что прокси поднят (в DevTools / `get-runtime-info` посмотри актуальный `127.0.0.1:порт`)
- Проверь DevTools на ошибки

**Захваты не появляются:**
- Убедись, что карта двигается
- Проверь тип запросов в Network tab
- Перемести карту для загрузки новых тайлов

**Декодирование не работает:**
- Проверь, что native-addon собран (`npm run addon:build`)
- Или используй JavaScript decoder (по умолчанию в `decode-captures.js`)

---

## 📞 Поддержка

-  Email: [твой email]
-  Issues: GitHub Issues
-  Discussions: GitHub Discussions

---

## 📄 Лицензия

MIT

---

** Всё готово! Приложение работает без сервера, нативно через Electron!**
