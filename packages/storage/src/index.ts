export * from "./errors.js";
export * from "./schemas.js";
export type {
  CreateSaveInput,
  Preferences,
  PreferencesPatch,
  SaveKind,
  SaveListing,
  SaveMetadata,
  StorageAdapter,
  StoredSave,
  UpdateSaveInput,
} from "./types.js";
export { MemoryStorageAdapter, MemoryStore } from "./adapters/memory-adapter.js";
export { DEFAULT_DB_NAME, IndexedDBStorageAdapter, type IndexedDBAdapterOptions } from "./adapters/indexeddb-adapter.js";
export { checkCompatibility, validateSaveGame, type Compatibility, type CompatibilityTarget } from "./core/save-validation.js";
export { PreferencesManager } from "./core/preferences-manager.js";
export {
  SaveManager,
  type ImportConflictPolicy,
  type ImportOutcome,
  type CorruptEntry,
  type SaveListEntry,
  type SaveInventory,
  type SaveManagerOptions,
  type SaveState,
  type SaveStatus,
} from "./core/save-manager.js";
export { createSemanticValidator, type SemanticValidator } from "./integration/runtime-save-adapter.js";
export { serializeSave, safeFileName, type SerializedExport } from "./serialization/export-save.js";
export { MAX_IMPORT_DEPTH, checkImportSize, exceedsDepth, parseImport, readImportFile, type ParsedImport } from "./serialization/import-save.js";
export { downloadExport, requestPersistentStorage } from "./serialization/download.js";
export { useSaveState } from "./hooks/use-save-state.js";
