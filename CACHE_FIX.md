#  Решение проблемы с кэшированием интерфейса

## Проблема

Electron кэширует HTML/CSS/JS файлы, и после обновления кода интерфейс не меняется.

---

## ✅ Решение (уже внедрено)

### 1. Система версионирования файлов

При каждом запуске приложения автоматически:
- ✅ Генерируется уникальный timestamp
- ✅ Обновляется [index.html](file://c:\Users\dmitr\Documents\New%20project\tools\mapgl-capture\index.html) с новой версией
- ✅ Обновляется [main.js](file://c:\Users\dmitr\Documents\New%20project\electron\main.js) с новой версией
- ✅ URL загружается с параметром `?v=TIMESTAMP`

### 2. Принудительная очистка кэша

В [main.js](file://c:\Users\dmitr\Documents\New%20project\electron\main.js):
```javascript
session.clearCache()
session.clearStorageData({...})
```

### 3. Автоматический reload

Приложение автоматически перезагружается через 2 секунды после запуска с bypass cache.

### 4. Принудительные стили

В [index.html](file://c:\Users\dmitr\Documents\New%20project\tools\mapgl-capture\index.html) добавлены forced styles с `!important`:
```css
.panel {
  background: #1a1d24 !important;
}
button.primary {
  background: #00d4aa !important;
}
```

---

## 🚀 Как запустить с новой версией

### Способ 1: Через npm (рекомендуется)

```bash
npm start
```

Этот скрипт:
1. Генерирует новый timestamp
2. Обновляет все файлы
3. Запускает Electron
4. Автоматически перезагружает страницу

### Способ 2: Через PowerShell скрипт

```bash
.\clean-restart.ps1
```

Этот скрипт:
1. Убивает все процессы Electron
2. Очищает кэш из AppData
3. Пересобирает native addon
4. Запускает с флагами `--disable-cache`

### Способ 3: Ручная очистка (если ничего не помогает)

```powershell
# 1. Убей все процессы
Get-Process | Where-Object {$_.ProcessName -like "*electron*"} | Stop-Process -Force

# 2. Удали кэш
Remove-Item -Recurse -Force "$env:APPDATA\mapgl-capture-app" -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force "$env:APPDATA\2gis-capture" -ErrorAction SilentlyContinue

# 3. Запусти заново
npm start
```

---

## 🔍 Как проверить что новая версия загрузилась

### 1. Открой DevTools (F12)

В консоли должна быть такая информация:

```
════════════════════════════════════════════
 2GIS Capture - Build Information
════════════════════════════════════════════
Version: 1715328000000
Loaded at: 2024-05-10T12:00:00.000Z
Cache timestamp: 1715328000000
════════════════════════════════════════════
🎨 Applying forced dark theme styles...
✓ Dark theme styles applied successfully
```

### 2. Проверь URL в DevTools

URL должен содержать timestamp:
```
file:///.../index.html?v=1715328000000&t=1715328000000
```

### 3. Проверь стили в Elements

Должны быть принудительные стили:
```css
.panel {
  background: #1a1d24 !important;
  border-right: 1px solid #2a2d35 !important;
}
```

---

##  Что должно измениться

### Старый интерфейс (❌ НЕПРАВИЛЬНО):
- ⬜ Белый фон панели
- 🔵 Синяя кнопка "Init map"
- ⬜ Обычные квадратные карточки
- ⬜ Нет нумерации в логе

### Новый интерфейс (✅ ПРАВИЛЬНО):
-  **Тёмный фон** (#0f1117)
- 🎨 **Тёмная панель** (#1a1d24)
- 🟢 **Зелёная кнопка** "Initialize Map" (#00d4aa)
- 📊 **Современная статистика** с большими цифрами
- 🔢 **Пронумерованный лог** (1., 2., 3...)
-  **Пульсирующий индикатор** "Immersive Roads"
- ️ **Скруглённые углы** у всех элементов

---

## 📋 Чеклист после запуска

- [ ] Приложение запустилось
- [ ] DevTools открылись (в режиме dev)
- [ ] В консоли есть "Build Information"
- [ ] В консоли есть "✓ Dark theme styles applied"
- [ ] URL содержит `?v=` параметр
- [ ] Фон панели тёмный (#1a1d24)
- [ ] Кнопка "Initialize Map" зелёная
- [ ] Статистика отображается корректно
- [ ] Лог имеет нумерацию

---

## 🆘 Если всё ещё не работает

### 1. Полная очистка системы

```powershell
# Закрой VS Code полностью
# Открой Task Manager (Ctrl+Shift+Esc)
# Убей ВСЕ процессы:
#   - electron.exe
#   - node.exe (если есть)
#   - 2GIS Capture.exe

# Удали папки:
Remove-Item -Recurse -Force "$env:APPDATA\mapgl-capture-app"
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\mapgl-capture-app"
Remove-Item -Recurse -Force "$env:APPDATA\2gis-capture"

# Перезапусти компьютер (опционально но рекомендуется)

# Запусти заново
cd "c:\Users\dmitr\Documents\New project"
npm start
```

### 2. Проверь файлы вручную

Открой `tools/mapgl-capture/index.html` и проверь:
```javascript
const BUILD_VERSION = '1715328000000'; // Должно быть число, не '__BUILD_TIMESTAMP__'
```

Если там `__BUILD_TIMESTAMP__`, значит скрипт не сработал. Запусти:
```bash
npm start
```

### 3. Проверь консоль DevTools

Если есть ошибки - скинь скриншот консоли.

---

##  Версионирование файлов

### Какие файлы обновляются автоматически:

| Файл | Что обновляется | Когда |
|------|----------------|-------|
| `index.html` | `BUILD_VERSION` | При каждом запуске |
| `main.js` | `BUILD_VERSION` | При каждом запуске |
| URL | `?v=TIMESTAMP` | При каждой загрузке |

### Как работает:

```
npm start
  ↓
start-with-version.js
  ↓
Генерирует timestamp: 1715328000000
  ↓
Обновляет index.html
  ↓
Обновляет main.js
  ↓
Запускает Electron
  ↓
Загружает index.html?v=1715328000000
  ↓
Браузер видит новый URL и НЕ использует кэш
```

---

##  Преимущества новой системы

✅ **Автоматическое версионирование** - timestamp при каждом запуске  
✅ **Принудительные стили** - `!important` гарантирует применение  
✅ **Очистка кэша** - полная очистка session и storage  
✅ **Автоматический reload** - страница перезагружается через 2 сек  
✅ **Подробное логирование** - видно что происходит в консоли  
✅ **Несколько способов** - npm, PowerShell, ручная очистка  

---

** Всё готово! Теперь интерфейс должен обновляться автоматически!** 
