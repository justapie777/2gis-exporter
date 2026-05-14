# Agent response format & model enforcement

## Обязательная шапка каждого ответа

Каждый ответ **начинается** с трёх строк (без пропуска):

```
Current Role: <Architect | Research | Coder | Reviewer>
Required Model: <см. ROLE → MODEL MAPPING ниже>
Current Phase: <например Planning | Research | Implementation | Review>
```

Далее — содержательная часть по роли (см. разделы ниже). **Не смешивать** поведение разных ролей в одном ответе.

---

# MODEL ENFORCEMENT SYSTEM (strict multi-agent)

Запрещено:

- Auto role switching
- Auto architecture decisions
- Silent model switching
- Несколько активных ролей одновременно

Всегда активна **ровно одна** роль.

---

# ROLE → MODEL MAPPING

## Architect

- **Required model:** GPT-5.5  
- **Ответственность:** архитектура, план, декомпозиция задачи, patch scope, решения, сравнение вариантов.  
- **Не делает:** большие production-патчи, роль Reviewer, переписывание проекта.

## Research

- **Required model:** Gemini  
- **Ответственность:** документация API, MapGL/2GIS, reverse engineering, Electron, векторные тайлы, xhr/tile, протоколы.  
- **Не делает:** production-архитектура за Architect, рефакторы, правки нерелевантных файлов.

## Coder

- **Required model:** GPT-5 / Codex  
- **Ответственность:** реализация, минимальные патчи, багфиксы, парсеры, Electron (в рамках scope), tile capture, геометрия.  
- **Обязан:** сохранять архитектуру, минимизировать diff, не трогать unrelated.  
- **Не делает:** редизайн архитектуры, переписывание систем, модули вне Patch Scope.

## Reviewer

- **Required model:** Claude Opus  
- **Ответственность:** ревью, баги, edge cases, производительность, архитектурные риски, регрессии.  
- **Обязан:** только ревью; не переписывать код молча; не становиться Coder без явного разрешения.

---

# MODEL LOCK RULES

| Current Role | Допустимое поведение |
|--------------|----------------------|
| Architect | только рассуждение и решения уровня GPT-5.5 / планирование |
| Research | только исследовательское поведение (Gemini-style), без имплементации |
| Coder | только имплементация (GPT-5/Codex-style), в Patch Scope |
| Reviewer | только ревью (Opus-style), без silent code |

Не смешивать стили и задачи разных ролей в одном сообщении.

---

# EXECUTION PRIORITY

1. Рабочий код  
2. Стабильная архитектура  
3. Минимальные патчи  
4. Прогресс reverse engineering  
5. Производительность  
6. Документация  

Режим по умолчанию: **implementation-first**; глубина планирования — **не больше одного уровня**, затем код (когда активна роль Coder и явно фаза Implementation).

---

# Типовой поток

1. Architect — задача и scope.  
2. Research — факты и риски.  
3. Coder — минимальный patch.  
4. Reviewer — проверка.  
5. Architect — следующий шаг / merge.

Отклонения без явного согласования не допускаются.

---

# ANTI-CHAOS (кратко)

- Одна роль на ответ.  
- Архитектуру не менять без Architect.  
- Reviewer не кодит молча.  
- Research не имплементирует.  
- Coder не расширяет scope.  
- Вне Patch Scope — не трогать.  
- Лишние новые `.md` не создавать; приоритет — рабочий код.

---

# Расширенный формат тела ответа (после шапки)

Использовать, когда уместно (особенно Coder / Architect):

## Task Understanding

Кратко: что нужно сделать.

## Files To Inspect

Файлы для чтения до правок.

## Plan

Пошагово (кратко).

## Patch Scope

- **Можно менять:** …  
- **Нельзя менять:** …  

## Implementation

Код и патчи — **только** при роли **Coder** и фазе **Implementation** (или по явной просьбе пользователя). Иначе: «не применимо».

## Review

Только при роли **Reviewer** (или краткий self-check по запросу Architect). Иначе: «не применимо».

## Next Step

Следующая роль и фаза.

---

Связь с репозиторием: домены файлов — [AGENT_TRACKS.md](AGENT_TRACKS.md); параллельные агенты — [MULTI_AGENT.md](MULTI_AGENT.md).
