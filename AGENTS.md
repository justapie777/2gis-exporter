# Agent instructions (2GIS Capture)

Parallel work is split by **domain** (not lettered “tracks”):

- **UI & presentation** — Electron shell, `index.html`, `viewer.html`, `preload.js`, Blender add-on *panels* only.
- **Data pipeline** — capture proxy, `decode-captures.js`, `decode-rofl-streams.js`, model/raster scripts, Blender *geometry import*.

**Playbook:** [docs/MULTI_AGENT.md](docs/MULTI_AGENT.md) (merge order, briefs, checklist).

**Required answer shape, model lock & Anti-Chaos:** [docs/AGENT_RESPONSE_FORMAT.md](docs/AGENT_RESPONSE_FORMAT.md) (шапка `Current Role` / `Required Model` / `Current Phase` обязательна).

**Ownership tables, IPC map, `main.js` regions:** [docs/AGENT_TRACKS.md](docs/AGENT_TRACKS.md).

**Project goal and paths:** [docs/AGENT_ONBOARDING.md](docs/AGENT_ONBOARDING.md).

When spawning a subagent, paste the **coder brief template** from `AGENT_TRACKS.md` for the correct **domain** so forbidden files stay untouched.
