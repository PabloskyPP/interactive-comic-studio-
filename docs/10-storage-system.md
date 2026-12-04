# Storage system (ICS-006)

Package `@ics/storage`. Demo: `pnpm dev:storage` (port 4175, `apps/storage-demo`, story in `projects/storage-demo`). Windows: `corepack.cmd pnpm dev:storage`.

## Architecture
- `StorageAdapter`: `IndexedDBStorageAdapter` (Dexie) and `MemoryStorageAdapter`. Adapters return `StorageResult` and never throw. Error codes: unavailable, blocked, version, closed, quota, write-failed, not-found, conflict, already-exists, corrupt, invalid, incompatible, unstable, restore-failed, too-large, not-json, cancelled.
- `SaveManager`: autosave on checkpoints, manual saves, load/continue, rename, duplicate, delete, export/import. Writes are serialised per save (FIFO) with sequence numbers and revision checks; stale writes return `conflict`. An async context token discards results that finish after the engine/project changed.
- `PreferencesManager`: language, volumes, muted, fullscreen; independent from saves.
- Saves are validated (Zod) and semantically (restored into a throw-away engine) before use. Unstable states (mid-animation/input) are refused (`unstable`).

## Corrupt records
`inspectSaves()` lists valid saves and corrupt records separately. Corrupt records are never restored or deleted automatically; `deleteCorrupt(id, {confirmed: true})` is required.

## Import/export
Export produces `<name>.ics-save.json`. Import limits: 10 MiB, nesting depth 64, keys `__proto__`/`constructor`/`prototype` rejected, strict envelope, project/version compatibility, semantic checkpoint validation. Import never touches the active save; default conflict policy is `copy` (`replace` needs the expected revision).

## Limitations
- A save deleted in the current session cannot be re-imported until reload (`conflict`): a tombstone prevents late autosaves from resurrecting it.
- Exports are plain JSON and contain the reader's variables (e.g. names); treat them as personal data.
- Browser storage can be evicted; `requestPersistentStorage()` is best-effort.
- Cross-tab changes are detected by revision (conflict + explicit overwrite), not merged.
