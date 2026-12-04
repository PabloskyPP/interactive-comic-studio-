import { fail, ok, StorageError, toStorageError, type StorageResult } from "../errors.js";
import type { Preferences, PreferencesPatch, StoredSave } from "../schemas.js";
import type { CreateSaveInput, SaveListing, StorageAdapter, UpdateSaveInput } from "../types.js";
import {
  buildCreate,
  buildPreferences,
  buildRename,
  buildTouch,
  buildUpdate,
  readPreferences,
  readRecord,
  sortByRecency,
  toStored,
} from "./records.js";
import { DEFAULT_PREFERENCES, type SaveRecord } from "../schemas.js";

/** Backing data that several adapter instances may share (like two connections to one database). */
export class MemoryStore {
  readonly saves = new Map<string, unknown>();
  preferences: unknown = undefined;
  /** Test hook: the next write fails with this error, leaving the data untouched. */
  failNextWrite: StorageError | undefined;
}

const keyOf = (projectId: string, saveId: string) => JSON.stringify([projectId, saveId]);

export class MemoryStorageAdapter implements StorageAdapter {
  private opened = false;
  constructor(readonly store: MemoryStore = new MemoryStore()) {}

  async open(): Promise<StorageResult<void>> {
    this.opened = true;
    return ok(undefined);
  }
  async close(): Promise<StorageResult<void>> {
    this.opened = false;
    return ok(undefined);
  }

  private guard(): StorageResult<void> {
    return this.opened ? ok(undefined) : fail("closed", "The storage adapter is not open.");
  }

  private takeInjectedFailure(): StorageError | undefined {
    const error = this.store.failNextWrite;
    this.store.failNextWrite = undefined;
    return error;
  }

  async listSaves(projectId: string): Promise<StorageResult<SaveListing>> {
    const g = this.guard();
    if (!g.ok) return g;
    const listing: SaveListing = { saves: [], corrupt: [] };
    for (const raw of this.store.saves.values()) {
      const record = readRecord(raw);
      const rawIds = raw as { projectId?: unknown; saveId?: unknown };
      if (!record.ok) {
        if (rawIds.projectId === projectId) listing.corrupt.push({ projectId, saveId: String(rawIds.saveId), reason: record.error.message });
        continue;
      }
      if (record.value.projectId !== projectId) continue;
      const { save: _save, ...metadata } = structuredClone(record.value);
      listing.saves.push(metadata);
    }
    sortByRecency(listing.saves);
    return ok(listing);
  }

  async getSave(projectId: string, saveId: string): Promise<StorageResult<StoredSave>> {
    const g = this.guard();
    if (!g.ok) return g;
    const raw = this.store.saves.get(keyOf(projectId, saveId));
    if (raw === undefined) return fail("not-found", "Save not found.");
    const record = readRecord(raw);
    return record.ok ? ok(toStored(record.value)) : record;
  }

  private mutate(
    projectId: string,
    saveId: string,
    change: (record: SaveRecord) => StorageResult<SaveRecord>,
  ): StorageResult<StoredSave> {
    const g = this.guard();
    if (!g.ok) return g;
    const raw = this.store.saves.get(keyOf(projectId, saveId));
    if (raw === undefined) return fail("not-found", "Save not found.");
    const current = readRecord(raw);
    if (!current.ok) return current;
    const next = change(current.value);
    if (!next.ok) return next;
    const injected = this.takeInjectedFailure();
    if (injected) return { ok: false, error: injected };
    this.store.saves.set(keyOf(projectId, saveId), structuredClone(next.value));
    return ok(toStored(next.value));
  }

  async createSave(input: CreateSaveInput): Promise<StorageResult<StoredSave>> {
    const g = this.guard();
    if (!g.ok) return g;
    const record = buildCreate(input);
    if (!record.ok) return record;
    const key = keyOf(record.value.projectId, record.value.saveId);
    if (this.store.saves.has(key)) return fail("already-exists", "A save with this identity already exists.");
    const injected = this.takeInjectedFailure();
    if (injected) return { ok: false, error: injected };
    this.store.saves.set(key, structuredClone(record.value));
    return ok(toStored(record.value));
  }

  async updateSave(projectId: string, saveId: string, input: UpdateSaveInput) {
    return this.mutate(projectId, saveId, (record) => buildUpdate(record, input));
  }
  async renameSave(projectId: string, saveId: string, displayName: string, expectedRevision?: number) {
    return this.mutate(projectId, saveId, (record) => buildRename(record, displayName, expectedRevision));
  }
  async touchSave(projectId: string, saveId: string, lastPlayedAt: string) {
    return this.mutate(projectId, saveId, (record) => buildTouch(record, lastPlayedAt));
  }

  async deleteSave(projectId: string, saveId: string, expectedRevision?: number): Promise<StorageResult<boolean>> {
    const g = this.guard();
    if (!g.ok) return g;
    const raw = this.store.saves.get(keyOf(projectId, saveId));
    if (raw !== undefined && expectedRevision !== undefined && (raw as { revision?: unknown }).revision !== expectedRevision) {
      return fail("conflict", "The save changed since it was last seen; it was not deleted.");
    }
    return ok(this.store.saves.delete(keyOf(projectId, saveId)));
  }

  async getPreferences(): Promise<StorageResult<Preferences>> {
    const g = this.guard();
    return g.ok ? readPreferences(this.store.preferences) : g;
  }

  async updatePreferences(patch: PreferencesPatch): Promise<StorageResult<Preferences>> {
    const g = this.guard();
    if (!g.ok) return g;
    try {
      const current = readPreferences(this.store.preferences);
      if (!current.ok) return current;
      const next = buildPreferences(current.value, patch);
      if (!next.ok) return next;
      const injected = this.takeInjectedFailure();
      if (injected) return { ok: false, error: injected };
      this.store.preferences = structuredClone(next.value);
      return next;
    } catch (error) {
      return { ok: false, error: toStorageError(error) };
    }
  }

  async resetPreferences(): Promise<StorageResult<Preferences>> {
    const g = this.guard();
    if (!g.ok) return g;
    this.store.preferences = undefined;
    return ok({ ...DEFAULT_PREFERENCES });
  }
}
