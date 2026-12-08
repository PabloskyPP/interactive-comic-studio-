# Interactive Comic Studio — ICS-001 / ICS-002

This repository contains the shared v0.1.0 narrative data schema and static validator described in [`docs/03-data-model.md`](docs/03-data-model.md), the pure narrative engine described in [`docs/05-narrative-engine.md`](docs/05-narrative-engine.md), and the shared React renderer described in [`docs/07-visual-renderer.md`](docs/07-visual-renderer.md). It includes no editor, reader, database, or external service.

## Requirements and setup on Windows

Use Node.js 22 or later and pnpm 10.11.0. From PowerShell in the repository root:

```powershell
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm dev:renderer
```

Use `pnpm build:renderer` to compile the demo for production. The root `package.json` pins TypeScript 5.8.3, Vitest 3.2.6, and Vite 6.4.4. The lockfile records the complete dependency resolution; use `--frozen-lockfile` for reproducible installs.

## Layout

- `packages/schema`: strict Zod schemas, inferred TypeScript types, and structural/semantic project validation.
- `projects/demo/project.json`: normalized fixture with a name prompt, physical-key interaction, and two explicitly terminal choice branches.
- `projects/demo/assets/background.svg`: text-based placeholder asset referenced by the fixture.
- `packages/runtime`: pure narrative engine (`@ics/runtime`, ICS-002) with injectable clock, interactions, timers, checkpoints and restore. No React, DOM or external services.
- `packages/interactions`: reader input (`@ics/interactions`, ICS-004): click zones, keys, text, choices, pause handling; see `docs/08-interaction-system.md`. Demo: `pnpm dev:interactions`; e2e: `pnpm test:e2e` (Playwright/Chromium).
- `packages/animation`: keyframe animation engine (`@ics/animation`, ICS-005): pure evaluators, controller bound to the runtime, visual projection; see `docs/09-animation-system.md`. Demo: `pnpm dev:animation` (`apps/animation-demo`, `projects/animation-demo`).
- `packages/storage`: persistence engine (`@ics/storage`, ICS-006): IndexedDB/memory adapters, `SaveManager` (autosave, manual saves, import/export, corrupt-record handling), reader preferences; see `docs/10-storage-system.md`. Demo: `pnpm dev:storage` (`apps/storage-demo`, `projects/storage-demo`, port 4175); build: `pnpm build:storage`. On Windows PowerShell use `corepack.cmd pnpm dev:storage`.
- `packages/audio`: shared audio playback and runtime integration (`@ics/audio`, ICS-007); see `docs/11-audio-system.md`. Demo: `pnpm dev:audio` (`apps/audio-demo`, `projects/audio-demo`, port 4176); build: `pnpm build:audio`. The browser requires a user gesture to unlock audio.
- `packages/renderer`: shared React composition renderer (`@ics/renderer`, ICS-003), pure geometry utilities, safe text interpolation, asset resolver contract, and optional runtime adapter.
- `apps/renderer-demo`: independent Vite app for exercising composition and runtime updates; see [`docs/07-visual-renderer.md`](docs/07-visual-renderer.md).
- `projects/renderer-demo`: validated demo project and original schematic SVG assets.
- `projects/runtime-demo/project.json`: fixture exercising the runtime (text, timed key, choice, `once`, `otherwise`, checkpoint).
- `docs/03-data-model.md`: normative v0.1.0 contract.
- `docs/05-narrative-engine.md`: engine API, semantics, decisions and limitations.
- `docs/07-visual-renderer.md`: renderer API, coordinate system, asset policy, demo and verification instructions.

## Validation boundary

`validateProject` accepts an in-memory normalized project, performs strict structural parsing first, then checks statically knowable references, IDs, value types, paths, ranges, track targets, event fields, and terminal action ordering. Diagnostics contain severity, code, path, message, and an entity ID when available. It never evaluates scripts or executes project-supplied code.

Runtime-dependent guarantees remain unvalidated here: interaction enablement and consumption, timer deadlines and clock behavior, animation/audio completion, pending asynchronous events, checkpoint stability and restore behavior, and reachability under runtime state. These are covered by the ICS-002 engine in `packages/runtime` (see `docs/05-narrative-engine.md`); static validation cannot determine which conditional branch will run.


## Para ejecutar programa en local
npm install --prefix "$env:LOCALAPPDATA\ics-tools" corepack@latest
$env:PATH = "$env:LOCALAPPDATA\ics-tools;$env:PATH"

corepack.cmd prepare pnpm@10.11.0 --activate
corepack.cmd pnpm install --frozen-lockfile
corepack.cmd pnpm dev:renderer

Si error:
npm install --prefix "$env:LOCALAPPDATA\ics-tools" corepack@latest
Luego:
& "$env:LOCALAPPDATA\ics-tools\corepack.cmd" pnpm install --frozen-lockfile
Y luego para probar interfaz renderizado: 
& "$env:LOCALAPPDATA\ics-tools\corepack.cmd" pnpm --filter renderer-demo dev
 E interfaz interacciones:
& "$env:LOCALAPPDATA\ics-tools\node_modules\.bin\corepack.cmd" pnpm --filter interactions-demo dev
 E interfaz animaciones:
& "$env:LOCALAPPDATA\ics-tools\node_modules\.bin\corepack.cmd" pnpm --filter animation-demo dev
