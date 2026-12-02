# Interactive Comic Studio — ICS-001 / ICS-002

This repository contains the shared v0.1.0 narrative data schema and static validator described in [`docs/03-data-model.md`](docs/03-data-model.md), plus the pure narrative engine described in [`docs/05-narrative-engine.md`](docs/05-narrative-engine.md). It includes no editor, renderer, database, or external service.

## Requirements and setup on Windows

Use Node.js 22 or later and pnpm 10.11.0. From PowerShell in the repository root:

```powershell
corepack enable
corepack prepare pnpm@10.11.0 --activate
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
```

The root `package.json` pins TypeScript 5.8.3 and Vitest 3.2.6. The shared schema package pins Zod 4.6.6. The lockfile records the complete dependency resolution; use `--frozen-lockfile` for reproducible installs.

## Layout

- `packages/schema`: strict Zod schemas, inferred TypeScript types, and structural/semantic project validation.
- `projects/demo/project.json`: normalized fixture with a name prompt, physical-key interaction, and two explicitly terminal choice branches.
- `projects/demo/assets/background.svg`: text-based placeholder asset referenced by the fixture.
- `packages/runtime`: pure narrative engine (`@ics/runtime`, ICS-002) with injectable clock, interactions, timers, checkpoints and restore. No React, DOM or external services.
- `projects/runtime-demo/project.json`: fixture exercising the runtime (text, timed key, choice, `once`, `otherwise`, checkpoint).
- `docs/03-data-model.md`: normative v0.1.0 contract.
- `docs/05-narrative-engine.md`: engine API, semantics, decisions and limitations.

## Validation boundary

`validateProject` accepts an in-memory normalized project, performs strict structural parsing first, then checks statically knowable references, IDs, value types, paths, ranges, track targets, event fields, and terminal action ordering. Diagnostics contain severity, code, path, message, and an entity ID when available. It never evaluates scripts or executes project-supplied code.

Runtime-dependent guarantees remain unvalidated here: interaction enablement and consumption, timer deadlines and clock behavior, animation/audio completion, pending asynchronous events, checkpoint stability and restore behavior, and reachability under runtime state. These are covered by the ICS-002 engine in `packages/runtime` (see `docs/05-narrative-engine.md`); static validation cannot determine which conditional branch will run.
