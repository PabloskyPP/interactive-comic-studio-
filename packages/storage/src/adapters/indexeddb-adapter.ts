import Dexie, { type Table } from "dexie";
import { fail, ok, toStorageError, type StorageResult } from "../errors.js";
import { DEFAULT_PREFERENCES, type Preferences, type PreferencesPatch, type SaveRecord, type StoredSave } from "../schemas.js";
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

export const DEFAULT_DB_NAME = "ics-storage";

export type IndexedDBAdapterOptions = {
  /** Database name. Tests use unique names so they never touch real data. */
  name?: string;
  /** Inject a factory (e.g. fake-indexeddb). Defaults to the browser's. */
  indexedDB?: IDBFactory;
  IDBKeyRange?: typeof IDBKeyRange;
};

type PreferencesRow = { id: "reader"; value: unknown };

const PREFERENCES_KEY = "reader";

/**
 * Dexie-backed adapter. Identity is the compound primary key [projectId+saveId], so a save of one
 * project can never overwrite another's. Every write is a single read-check-write `rw` transaction
 * (which IndexedDB serialises across connections), so revision checks are atomic; nothing is
 * ever deleted-and-reinserted to update. Errors never delete the database or fall back to localStorage.
 */
export class IndexedDBStorageAdapter implements StorageAdapter {
  private db: Dexie | undefined;
  private saves!: Table<unknown, [string, string]>;
  private preferences!: Table<PreferencesRow, string>;
  private opening: Promise<StorageResult<void>> | undefined;

  constructor(private readonly options: IndexedDBAdapterOptions = {}) {}

  open(): Promise<StorageResult<void>> {
    if (this.db?.isOpen()) return Promise.resolve(ok(undefined));
    this.opening ??= this.doOpen().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async doOpen(): Promise<StorageResult<void>> {
    try {
      const db = new Dexie(this.options.name ?? DEFAULT_DB_NAME, {
        ...(this.options.indexedDB ? { indexedDB: this.options.indexedDB } : {}),
        ...(this.options.IDBKeyRange ? { IDBKeyRange: this.options.IDBKeyRange } : {}),
      });
      db.version(1).stores({
        saves: "[projectId+saveId], projectId, updatedAt, lastPlayedAt",
        preferences: "id",
      });
      // Another tab upgrading the structure: release our connection instead of blocking it.
      db.on("versionchange", () => {
        db.close();
        return false;
      });
      await db.open();
      this.db = db;
      this.saves = db.table("saves");
      this.preferences = db.table("preferences");
      return ok(undefined);
    } catch (error) {
      return { ok: false, error: toStorageError(error) };
    }
  }

  async close(): Promise<StorageResult<void>> {
    this.db?.close();
    this.db = undefined;
    return ok(undefined);
  }

  private async run<T>(work: () => Promise<StorageResult<T>>): Promise<StorageResult<T>> {
    if (!this.db?.isOpen()) return fail("closed", "The database is not open.");
    try {
      return await work();
    } catch (error) {
      return { ok: false, error: toStorageError(error) };
    }
  }

  private tx<T>(work: () => Promise<StorageResult<T>>): Promise<StorageResult<T>> {
    return this.run(() =>
      this.db!.transaction("rw", this.saves, this.preferences, async () => {
        const result = await work();
        // Throwing aborts the transaction, so a failed step can never leave partial changes.
        if (!result.ok) throw result.error;
        return result;
      }),
    );
  }

  async listSaves(projectId: string): Promise<StorageResult<SaveListing>> {
    return this.run(async () => {
      const rows = await this.saves.where("projectId").equals(projectId).toArray();
      const listing: SaveListing = { saves: [], corrupt: [] };
      for (const raw of rows) {
        const record = readRecord(raw);
        if (!record.ok) {
          listing.corrupt.push({ projectId, saveId: String((raw as { saveId?: unknown }).saveId), reason: record.error.message });
        } else {
          const { save: _save, ...metadata } = record.value;
          listing.saves.push(metadata);
        }
      }
      sortByRecency(listing.saves);
      return ok(listing);
    });
  }

  async getSave(projectId: string, saveId: string): Promise<StorageResult<StoredSave>> {
    return this.run(async () => {
      const raw = await this.saves.get([projectId, saveId]);
      if (raw === undefined) return fail("not-found", "Save not found.");
      const record = readRecord(raw);
      return record.ok ? ok(toStored(record.value)) : record;
    });
  }

  async createSave(input: CreateSaveInput): Promise<StorageResult<StoredSave>> {
    const record = buildCreate(input);
    if (!record.ok) return record;
    return this.tx(async () => {
      const key: [string, string] = [record.value.projectId, record.value.saveId];
      if ((await this.saves.get(key)) !== undefined) return fail("already-exists", "A save with this identity already exists.");
      await this.saves.add(record.value);
      return ok(toStored(record.value));
    });
  }

  private mutate(projectId: string, saveId: string, change: (record: SaveRecord) => StorageResult<SaveRecord>) {
    return this.tx(async () => {
      const raw = await this.saves.get([projectId, saveId]);
      if (raw === undefined) return fail("not-found", "Save not found.");
      const current = readRecord(raw);
      if (!current.ok) return current;
      const next = change(current.value);
      if (!next.ok) return next;
      await this.saves.put(next.value);
      return ok(toStored(next.value));
    });
  }

  updateSave(projectId: string, saveId: string, input: UpdateSaveInput) {
    return this.mutate(projectId, saveId, (record) => buildUpdate(record, input));
  }
  renameSave(projectId: string, saveId: string, displayName: string, expectedRevision?: number) {
    return this.mutate(projectId, saveId, (record) => buildRename(record, displayName, expectedRevision));
  }
  touchSave(projectId: string, saveId: string, lastPlayedAt: string) {
    return this.mutate(projectId, saveId, (record) => buildTouch(record, lastPlayedAt));
  }

  async deleteSave(projectId: string, saveId: string, expectedRevision?: number): Promise<StorageResult<boolean>> {
    return this.tx(async () => {
      const raw = await this.saves.get([projectId, saveId]);
      const existed = raw !== undefined;
      if (existed && expectedRevision !== undefined && (raw as { revision?: unknown }).revision !== expectedRevision) {
        return fail("conflict", "The save changed since it was last seen; it was not deleted.");
      }
      if (existed) await this.saves.delete([projectId, saveId]);
      return ok(existed);
    });
  }

  async getPreferences(): Promise<StorageResult<Preferences>> {
    return this.run(async () => readPreferences((await this.preferences.get(PREFERENCES_KEY))?.value));
  }

  async updatePreferences(patch: PreferencesPatch): Promise<StorageResult<Preferences>> {
    return this.tx(async () => {
      const current = readPreferences((await this.preferences.get(PREFERENCES_KEY))?.value);
      if (!current.ok) return current;
      const next = buildPreferences(current.value, patch);
      if (!next.ok) return next;
      await this.preferences.put({ id: PREFERENCES_KEY, value: next.value });
      return next;
    });
  }

  async resetPreferences(): Promise<StorageResult<Preferences>> {
    return this.tx(async () => {
      await this.preferences.delete(PREFERENCES_KEY);
      return ok({ ...DEFAULT_PREFERENCES });
    });
  }
}

