import type { SaveGame } from "@ics/schema";
import type { StorageResult } from "./errors.js";
import type { Preferences, PreferencesPatch, SaveKind, SaveMetadata, StoredSave } from "./schemas.js";

export type { Preferences, PreferencesPatch, SaveKind, SaveMetadata, StoredSave };

export type CreateSaveInput = {
  save: SaveGame;
  displayName: string;
  saveKind: SaveKind;
  lastPlayedAt?: string;
};

export type UpdateSaveInput = {
  /** The revision the writer last saw. A mismatch is rejected as a conflict. */
  expectedRevision: number;
  save: SaveGame;
  saveKind?: SaveKind;
};

export type SaveListing = {
  /** Sorted by most recently played/updated first. */
  saves: SaveMetadata[];
  /** Records that exist but cannot be read. They are reported, never deleted. */
  corrupt: { projectId: string; saveId: string; reason: string }[];
};

/**
 * Asynchronous persistence contract, independent of IndexedDB. Implementations must:
 *  - never throw: every failure is a typed {@link StorageResult};
 *  - isolate saves by (projectId, saveId);
 *  - return copies the caller may mutate freely;
 *  - re-derive metadata from the SaveGame inside the same atomic write;
 *  - check `expectedRevision` inside the same atomic step as the write.
 * `revision` increases on every save/rename; `touchSave` (lastPlayedAt) does not change it.
 */
export interface StorageAdapter {
  open(): Promise<StorageResult<void>>;
  close(): Promise<StorageResult<void>>;
  listSaves(projectId: string): Promise<StorageResult<SaveListing>>;
  getSave(projectId: string, saveId: string): Promise<StorageResult<StoredSave>>;
  createSave(input: CreateSaveInput): Promise<StorageResult<StoredSave>>;
  updateSave(projectId: string, saveId: string, input: UpdateSaveInput): Promise<StorageResult<StoredSave>>;
  renameSave(projectId: string, saveId: string, displayName: string, expectedRevision?: number): Promise<StorageResult<StoredSave>>;
  touchSave(projectId: string, saveId: string, lastPlayedAt: string): Promise<StorageResult<StoredSave>>;
  /** With `expectedRevision`, a record whose revision differs is kept and a `conflict` is returned. */
  deleteSave(projectId: string, saveId: string, expectedRevision?: number): Promise<StorageResult<boolean>>;
  getPreferences(): Promise<StorageResult<Preferences>>;
  updatePreferences(patch: PreferencesPatch): Promise<StorageResult<Preferences>>;
  resetPreferences(): Promise<StorageResult<Preferences>>;
}
