# Руководство по участию в проекте

Спасибо за интерес к проекту MapGL Capture! Это руководство поможет вам внести свой вклад.

## 📋 Содержание

- [Как сообщить о проблеме](#как-сообщить-о-проблеме)
- [Как предложить улучшение](#как-предложить-улучшение)
- [Процесс разработки](#процесс-разработки)
- [Стандарты кода](#стандарты-кода)
- [Коммиты](#коммиты)

---

## Как сообщить о проблеме

### Перед созданием issue

1. Проверьте существующие [Issues](../../issues)
2. Убедитесь, что проблема воспроизводится на последней версии
3. Соберите информацию об окружении

### Шаблон отчёта об ошибке

```markdown
**Описание проблемы:**
Краткое описание проблемы

**Шаги воспроизведения:**
1. ...
2. ...
3. ...

**Ожидаемое поведение:**
Что должно произойти

**Фактическое поведение:**
Что происходит на самом деле

**Окружение:**
- OS: Windows 10/11
- Node.js версия: `node --version`
- Версия приложения: из package.json

**Дополнительная информация:**
Скриншоты, логи, примеры данных
```

---

## Как предложить улучшение

### Типы улучшений

- 🚀 **Производительность** - ускорение декодирования, оптимизация памяти
- ✨ **Новые функции** - новые типы слоёв, форматы экспорта
- 🎨 **UI/UX** - улучшение интерфейса, визуализации
- 📝 **Документация** - исправления, дополнения, переводы
- 🔧 **Инструменты** - улучшение сборки, тестирования

### Шаблон предложения

```markdown
**Тип улучшения:**
[Производительность/Функция/UI/Документация/Инструменты]

**Описание:**
Подробное описание предлагаемого улучшения

**Мотивация:**
Почему это улучшение важно

**Альтернативы:**
Рассмотренные альтернативные решения

**Дополнительный контекст:**
Примеры, скриншоты, ссылки
```

---

## Процесс разработки

### 1. Форк репозитория

Нажмите кнопку "Fork" на GitHub

### 2. Клонирование

```bash
git clone https://github.com/YOUR_USERNAME/mapgl-capture.git
cd mapgl-capture
```

### 3. Установка зависимостей

```bash
npm install
```

### 4. Создание ветки

```bash
git checkout -b feature/my-awesome-feature
# или
git checkout -b fix/bug-fix-name
```

**Именование веток:**
- `feature/...` - новые функции
- `fix/...` - исправления ошибок
- `docs/...` - изменения документации
- `refactor/...` - рефакторинг кода
- `perf/...` - улучшения производительности

### 5. Разработка

Вносите изменения, следуя стандартам кода (см. ниже)

### 6. Тестирование

```bash
# Запуск в режиме разработки
npm start

# Сборка native addon
npm run addon:build

# Проверка сборки
npm run build
```

### 7. Коммит изменений

```bash
git add .
git commit -m "type: description"
```

Следуйте [Conventional Commits](#коммиты)

### 8. Push и Pull Request

```bash
git push origin feature/my-awesome-feature
```

Создайте Pull Request на GitHub с описанием изменений

---

## Стандарты кода

### JavaScript/TypeScript

```javascript
// ✅ Хорошо
const decodeProtobuf = (buffer) => {
  const fields = [];
  let offset = 0;

  while (offset < buffer.length) {
    // implementation
  }

  return fields;
};

// ❌ Плохо
function decode(buffer){const f=[];let o=0;while(o<buffer.length){}return f}
```

**Правила:**
- Используйте camelCase для переменных и функций
- Используйте PascalCase для классов
- Используйте CONST_CASE для констант
- Всегда используйте точки с запятой
- Отступы: 2 пробела
- Максимальная длина строки: 100 символов
- Используйте стрелочные функции где возможно
- Добавляйте JSDoc комментарии для публичных API

### C++

```cpp
// ✅ Хорошо
std::vector<ProtobufField> ParseProtobufFields(
  const uint8_t* data,
  size_t length
) {
  std::vector<ProtobufField> fields;
  size_t offset = 0;

  while (offset < length) {
    // implementation
  }

  return fields;
}

// ❌ Плохо
vector<ProtobufField> ParseProtobufFields(const uint8_t* data,size_t length){vector<ProtobufField> fields;size_t offset=0;while(offset<length){}return fields;}
```

**Правила:**
- Используйте PascalCase для функций
- Используйте camelCase для переменных
- Отступы: 2 пробела
- Всегда добавляйте типы возвращаемых значений
- Используйте const correctness
- Избегайте using namespace std в header файлах

### HTML/CSS

```html
<!-- ✅ Хорошо -->
<div class="capture-container">
  <button id="export-btn" class="btn btn-primary">
    Export
  </button>
</div>

<!-- ❌ Плохо -->
<div class=capture-container><button id=export-btn class="btn btn-primary">Export</button></div>
```

**Правила:**
- Используйте lowercase для тегов и атрибутов
- Используйте kebab-case для классов и ID
- Отступы: 2 пробела
- Всегда закрывайте теги
- Используйте двойные кавычки для атрибутов

---

## Коммиты

Используйте [Conventional Commits](https://www.conventionalcommits.org/)

### Формат

```
type(scope): description

[optional body]

[optional footer(s)]
```

### Типы

- `feat:` новая функция
- `fix:` исправление ошибки
- `docs:` изменения документации
- `style:` форматирование, отсутствие изменений кода
- `refactor:` рефакторинг кода
- `perf:` улучшение производительности
- `test:` добавление/исправление тестов
- `build:` изменения системы сборки
- `ci:` изменения CI конфигурации
- `chore:` другие изменения

### Примеры

```bash
# Новая функция
git commit -m "feat(decoder): add support for new ROFL layer type"

# Исправление ошибки
git commit -m "fix(capture): handle timeout errors gracefully"

# Документация
git commit -m "docs(readme): update installation instructions"

# Производительность
git commit -m "perf(parser): optimize varint reading by 30%"

# Рефакторинг
git commit -m "refactor(electron): simplify IPC communication"
```

---

## Code Review

### Чеклист перед отправкой PR

- [ ] Код следует стандартам проекта
- [ ] Все тесты проходят
- [ ] Документация обновлена
- [ ] Коммиты следуют Conventional Commits
- [ ] Нет лишних файлов (console.log, debug code)
- [ ] Изменения протестированы вручную
- [ ] Нет конфликтов с основной веткой

### Процесс review

1. Автоматические проверки (CI)
2. Review от maintainer'ов
3. Обсуждение и правки
4. Merge в основную ветку

---

## Вопросы?

- 📧 Email: your-email@example.com
- 💬 Discussions: [GitHub Discussions](../../discussions)
- 🐛 Issues: [GitHub Issues](../../issues)

---

Спасибо за ваш вклад! 🎉
