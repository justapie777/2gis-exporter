# Agent instructions (2GIS Capture)

Parallel work is split by **domain** (not lettered “tracks”):

- **UI & presentation** — Electron shell, `index.html`, `viewer.html`, `preload.js`, Blender add-on *panels* only.
- **Data pipeline** — capture proxy, `decode-captures.js`, `decode-rofl-streams.js`, model/raster scripts, Blender *geometry import*.

**Playbook:** [docs/MULTI_AGENT.md](docs/MULTI_AGENT.md) (merge order, briefs, checklist).

**Required answer shape, model lock & Anti-Chaos:** [docs/AGENT_RESPONSE_FORMAT.md](docs/AGENT_RESPONSE_FORMAT.md) (шапка `Current Role` / `Required Model` / `Current Phase` обязательна).

**Ownership tables, IPC map, `main.js` regions:** [docs/AGENT_TRACKS.md](docs/AGENT_TRACKS.md).

**Project goal and paths:** [docs/AGENT_ONBOARDING.md](docs/AGENT_ONBOARDING.md).

When spawning a subagent, paste the **coder brief template** from `AGENT_TRACKS.md` for the correct **domain** so forbidden files stay untouched.

## Cursor Task: только кастомные субагенты

В **Task** (`subagent_type`) разрешены **только** роли, для которых есть файл в [`.cursor/agents/`](.cursor/agents/): `architect`, `research`, `coder`, `reviewer`, `verifier`. Типы вроде `explore`, `shell`, `generalPurpose`, `ci-investigator` и любые другие без нашего `.md` в этом репозитории **не использовать**.

Обход репозитория, команды в терминале (`npm run …`, git), разбор CI — выполняет **ведущий агент в этом чате** или передаётся в промпте как контекст следующему кастомному субагенту; отдельный Task под это не поднимать.

Один проход роли за раз (шапка ответа — [docs/AGENT_RESPONSE_FORMAT.md](docs/AGENT_RESPONSE_FORMAT.md)).

| Этап | `subagent_type` | Когда вызывать |
|------|-----------------|----------------|
| План и границы | `architect` | Нетривиальная задача, несколько файлов, нужен Patch Scope и риски |
| Факты по API/бинарникам | `research` | Поведение 2GIS/MapGL/tiles/protobuf неочевидно из репозитория |
| Имплементация | `coder` | После явного scope; **один домен** (UI **или** data pipeline) за запуск |
| Ревью | `reviewer` | Перед merge или после крупного диффа |
| Префлайт | `verifier` | Крупный/рискованный change: проверить план или дифф до/после кода |

**Цепочка по умолчанию:** `architect` → (опционально `research`) → `coder` → `reviewer` → (опционально `verifier`).

**Параллельно:** два `coder` допустимы только с **разными** брифами доменов из [docs/AGENT_TRACKS.md](docs/AGENT_TRACKS.md) и **непересекающимися** файлами; при правках обоих в `electron/main.js` — merge: **сначала data pipeline, потом UI** ([docs/MULTI_AGENT.md](docs/MULTI_AGENT.md)).
