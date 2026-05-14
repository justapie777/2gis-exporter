# Структура проекта MapGL Capture

## 📁 Дерево файлов

```
New project/
│
├── 📄 Корневые файлы документации
│   ├── README.md                    # Главная документация (русский)
│   ├── ИНСТРУКЦИЯ_ПО_СБОРКЕ.md      # Инструкция по сборке (русский)
│   ├── QUICKSTART.md                # Quick start guide (English)
│   ├── BUILD.md                     # Build quick reference (English)
│   ├── PROJECT_SUMMARY.md           # Project overview (English)
│   ├── CHANGELOG.md                 # История версий
│   ├── CONTRIBUTING.md              # Руководство по участию
│   ├── CODE_OF_CONDUCT.md           # Кодекс поведения
│   ├── SECURITY.md                  # Политика безопасности
│   ├── LICENSE                      # MIT License
│   ├── СБОРКА.txt                   # Шпаргалка по сборке
│   ├── .gitignore                   # Git ignore rules
│   ├── .gitattributes               # Git attributes
│   ├── .editorconfig                # Editor configuration
│   └── package.json                 # Project configuration
│
├── 🔧 Исходный код приложения
│   ├── electron/                    # Electron оболочка
│   │   ├── main.js                  # Main process
│   │   └── preload.js               # Preload script (IPC bridge)
│   │
│   ├── native-addon/                # C++ Native Addon
│   │   ├── src/
│   │   │   ├── decoder.cc           # N-API bindings
│   │   │   ├── decoder.h            # Header declarations
│   │   │   └── protobuf_parser.cc   # Protobuf/ROFL parser implementation
│   │   ├── binding.gyp              # Node-gyp build configuration
│   │   └── index.js                 # JavaScript wrapper with fallback
│   │
│   └── tools/mapgl-capture/         # Основной функционал
│       ├── index.html               # Capture UI interface
│       ├── viewer.html              # Decoded data viewer
│       ├── server.js                # Development HTTP server
│       ├── decode-captures.js       # Main decoder logic
│       ├── capture-sw.js            # Service Worker for request interception
│       ├── decode-rofl-streams.js   # ROFL stream decoder
│       ├── extract-2gis-model-assets.js # 3D model extractor
│       └── ...                      # Other utility files
│
├── 🏗️ Сборочные ресурсы
│   └── build/
│       ├── icon.svg                 # Application icon (SVG)
│       ├── icon.png                 # Icon placeholder
│       └── README.md                # Icon instructions
│
├── 📦 Генерируемые директории (не в Git)
│   ├── dist/                        # Built portable EXE
│   │   └── MapGLCapture.exe
│   │
│   ├── node_modules/                # Dependencies
│   ├── captures/                    # Captured responses (generated)
│   └── decoded/                     # Decoded output (generated)
│
└── 🗑️ Лишние файлы кэша 2GIS (игнорируются Git)
    ├── *.js (bundled files from 2GIS)
    ├── Yandex/
    ├── afScript/
    ├── clickstream/
    └── examples/
```

---

## 🎯 Ключевые компоненты

### 1. Electron Application (`electron/`)

**Назначение:** Обёртка веб-приложения в desktop приложение

**Файлы:**
- `main.js` - Главный процесс Electron
  - Управление окнами
  - IPC handlers для сохранения/загрузки
  - Запуск процесса декодирования
  - Интеграция с файловой системой

- `preload.js` - Preload script
  - Безопасный мост между main и renderer
  - Предоставление API через contextBridge
  - Изоляция privileged кода

### 2. Native Addon (`native-addon/`)

**Назначение:** Высокопроизводительное декодирование бинарных данных

**Компоненты:**
- `decoder.cc` - N-API bindings
  - Экспорт функций в JavaScript
  - Преобразование типов данных
  
- `decoder.h` - Заголовочные файлы
  - Объявления структур данных
  - Прототипы функций
  
- `protobuf_parser.cc` - Реализация
  - Парсинг protobuf сообщений
  - Извлечение ROFL данных
  - Поиск строковых пулов
  - Конвертация координат геометрии

- `binding.gyp` - Конфигурация сборки
  - Компилятор flags
  - Include paths
  - Source files list

- `index.js` - JavaScript обёртка
  - Динамическая загрузка addon
  - Fallback на JavaScript реализацию
  - Единый API независимо от наличия addon

**Производительность:**
- Protobuf parsing: 25x быстрее
- ROFL extraction: 24x быстрее
- String pools: 25x быстрее
- Geometry search: 25x быстрее

### 3. Core Tools (`tools/mapgl-capture/`)

**Назначение:** Основная функциональность захвата и декодирования

**Компоненты:**

#### Capture Interface
- `index.html` - Пользовательский интерфейс
  - Инициализация карты 2GIS MapGL
  - Управление API ключом
  - Кнопки экспорта/импорта
  - Отображение статистики

- `capture-sw.js` - Service Worker
  - Перехват fetch запросов
  - Фильтрация целевых endpoint'ов
  - Сохранение ответов в IndexedDB
  - Поддержка перехвата из воркеров

#### Decoding Engine
- `decode-captures.js` - Главный декодер
  - Парсинг protobuf envelope
  - Извлечение ROFL binary layers
  - Декодирование ALD как GeoJSON
  - Обработка metatile JSON
  - Извлечение string pools
  - Поиск geometry candidates

- `decode-rofl-streams.js` - ROFL stream decoder
  - Чтение бинарных потоков
  - Парсинг ROFL формата
  - Извлечение метаданных слоёв

- `extract-2gis-model-assets.js` - 3D model extractor
  - Извлечение 3D моделей зданий
  - Конвертация в GeoJSON
  - Сохранение текстур

#### Utilities
- `server.js` - Development server
  - Раздача статических файлов
  - Endpoint для сохранения капчур
  - Автоматический запуск декодера
  - CORS поддержка

- `viewer.html` - Data viewer
  - Визуализация декодированных слоёв
  - Интерактивные маркеры
  - Фильтрация по типам объектов
  - Inspection свойств

---

## 🔄 Поток данных

```
Пользователь взаимодействует с картой
        ↓
Service Worker перехватывает запросы
        ↓
Ответы сохраняются в IndexedDB
        ↓
Пользователь нажимает "Export"
        ↓
Данные сериализуются в JSON (base64)
        ↓
Отправка на /save-captures endpoint
        ↓
Сохранение в captures/*.json
        ↓
Автоматический запуск decode-captures.js
        ↓
Native addon парсит бинарные данные
        ↓
Декодированные файлы в decoded/
        ↓
Viewer отображает результаты
```

---

## 📊 Типы файлов

### Исходный код
- `.js` - JavaScript (Electron, Node.js, Browser)
- `.cc` - C++ source (Native addon)
- `.h` - C++ header (Native addon)
- `.html` - HTML templates
- `.gyp` - Build configuration

### Документация
- `.md` - Markdown documentation
- `.txt` - Plain text notes
- `LICENSE` - License file

### Конфигурация
- `.json` - JSON configuration
- `.gitignore` - Git exclusion rules
- `.gitattributes` - Git file attributes
- `.editorconfig` - Editor settings

### Ресурсы
- `.svg` - Vector graphics (icons)
- `.png` - Raster graphics (placeholders)

### Генерируемые (не в Git)
- `.exe` - Portable application
- `.node` - Compiled native addon
- `/captures/*` - User capture data
- `/decoded/*` - Decoded results

---

## 🎨 Организация кода

### JavaScript стиль
- ES6+ синтаксис
- Async/await для асинхронности
- Модульная структура
- JSDoc комментарии для публичных API

### C++ стиль
- C++17 стандарт
- RAII для управления ресурсами
- Const correctness
- Exception handling

### Архитектурные паттерны
- **Electron:** Main/Renderer separation
- **Native Addon:** N-API bindings
- **Decoder:** Strategy pattern для разных форматов
- **Service Worker:** Interceptor pattern

---

## 🔐 Безопасность

### Защита данных
- API ключи не коммитятся в Git
- Чувствительные данные в .env файлах
- Base64 encoding для бинарных данных
- Локальное хранение всех данных

### Изоляция процессов
- Context isolation в Electron
- No nodeIntegration в renderer
- Preload script для безопасного IPC
- Sandbox для untrusted content

---

## 🚀 Build Process

```bash
# 1. Установка зависимостей
npm install
    ↓
# 2. Сборка native addon (опционально)
npm run addon:build
    ↓ node-gyp компилирует C++ код
    ↓ Создаёт .node файл
    ↓
# 3. Сборка portable EXE
npm run build
    ↓ electron-builder упаковывает всё
    ↓ Создаёт self-extracting archive
    ↓ Результат: dist/MapGLCapture.exe
```

---

## 📝 Conventions

### Именование файлов
- kebab-case для всех файлов
- lowercase для расширений
- Описательные имена

### Именование папок
- kebab-case
- Единственное число для коллекций
- camelCase для namespaces

### Версионирование
- Semantic Versioning (SemVer)
- Формат: MAJOR.MINOR.PATCH
- Changelog ведётся в CHANGELOG.md

---

## 🔍 Поиск информации

### По типу функциональности
- **Захват данных:** `tools/mapgl-capture/index.html`, `capture-sw.js`
- **Декодирование:** `decode-captures.js`, `native-addon/src/`
- **Визуализация:** `viewer.html`
- **Desktop integration:** `electron/main.js`

### По языку
- **JavaScript:** `*.js` files
- **C++:** `native-addon/src/*.cc`, `*.h`
- **HTML:** `*.html` files
- **Configuration:** `*.json`, `*.gyp`

### По назначению
- **Documentation:** `*.md` files in root
- **Source code:** `electron/`, `native-addon/`, `tools/`
- **Build config:** `package.json`, `binding.gyp`
- **Generated:** `dist/`, `captures/`, `decoded/`

---

Эта структура обеспечивает:
✅ Чёткое разделение ответственности  
✅ Легкость навигации  
✅ Масштабируемость  
✅ Поддержку multiple platforms  
✅ Быструю сборку  
✅ Простое тестирование  
