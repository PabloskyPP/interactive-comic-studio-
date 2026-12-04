import type { SaveGame } from "@ics/schema";
import { fail, ok, type StorageResult } from "../errors.js";
import {
  DisplayNameSchema,
  PreferencesPatchSchema,
  PreferencesSchema,
  SaveRecordSchema,
  DEFAULT_PREFERENCES,
  type Preferences,
  type PreferencesPatch,
  type SaveKind,
  type SaveRecord,
  type StoredSave,
} from "../schemas.js";
import { validateSaveGame } from "../core/save-validation.js";
import type { CreateSaveInput, UpdateSaveInput } from "../types.js";

/**
 * Pure record transitions shared by every adapter, so behaviour is identical everywhere.
 * Metadata is always derived from the SaveGame here, never taken from the caller.
 */
export function deriveRecord(
  save: SaveGame,
  extra: { displayName: string; saveKind: SaveKind; revision: number; lastPlayedAt?: string | undefined },
): SaveRecord {
  return {
    saveId: save.saveId,
    projectId: save.projectId,
    displayName: extra.displayName,
    contentVersion: save.contentVersion,
    saveSchemaVersion: save.saveSchemaVersion,
    createdAt: save.createdAt,
    updatedAt: save.updatedAt,
    sceneId: save.checkpoint.sceneId,
    activePlayMs: save.checkpoint.activePlayMs,
    ...(extra.lastPlayedAt === undefined ? {} : { lastPlayedAt: extra.lastPlayedAt }),
    saveKind: extra.saveKind,
    revision: extra.revision,
    save,
  };
}

export function buildCreate(input: CreateSaveInput): StorageResult<SaveRecord> {
  const save = validateSaveGame(input.save);
  if (!save.ok) return save;
  const name = DisplayNameSchema.safeParse(input.displayName);
  if (!name.success) return fail("invalid", "The display name is invalid.");
  return ok(deriveRecord(save.value, { displayName: name.data, saveKind: input.saveKind, revision: 1, lastPlayedAt: input.lastPlayedAt }));
}

function conflict(expected: number, actual: number) {
  return fail("conflict", `Revision conflict: expected ${expected}, stored ${actual}. The stored save was kept.`);
}

export function buildUpdate(existing: SaveRecord, input: UpdateSaveInput): StorageResult<SaveRecord> {
  if (existing.revision !== input.expectedRevision) return conflict(input.expectedRevision, existing.revision);
  const save = validateSaveGame(input.save);
  if (!save.ok) return save;
  const next = save.value;
  if (next.saveId !== existing.saveId || next.projectId !== existing.projectId) {
    return fail("invalid", "A save cannot change its identity.");
  }
  if (next.createdAt !== existing.createdAt) return fail("invalid", "createdAt must not change.");
  return ok(
    deriveRecord(next, {
      displayName: existing.displayName,
      saveKind: input.saveKind ?? existing.saveKind,
      revision: existing.revision + 1,
      lastPlayedAt: existing.lastPlayedAt,
    }),
  );
}

export function buildRename(existing: SaveRecord, displayName: string, expectedRevision?: number): StorageResult<SaveRecord> {
  if (expectedRevision !== undefined && existing.revision !== expectedRevision) return conflict(expectedRevision, existing.revision);
  const name = DisplayNameSchema.safeParse(displayName);
  if (!name.success) return fail("invalid", "The display name is invalid.");
  return ok({ ...existing, displayName: name.data, revision: existing.revision + 1 });
}

export function buildTouch(existing: SaveRecord, lastPlayedAt: string): StorageResult<SaveRecord> {
  return ok({ ...existing, lastPlayedAt });
}

/** Validates a stored record and checks that its metadata still agrees with its SaveGame. */
export function readRecord(raw: unknown): StorageResult<SaveRecord> {
  const parsed = SaveRecordSchema.safeParse(raw);
  if (!parsed.success) return fail("corrupt", "A stored save record is unreadable.");
  const record = parsed.data;
  const expected = deriveRecord(record.save, record);
  const { save: _a, ...left } = record;
  const { save: _b, ...right } = expected;
  if (JSON.stringify(sortKeys(left)) !== JSON.stringify(sortKeys(right))) {
    return fail("corrupt", "A stored save record has metadata that contradicts its content.");
  }
  return ok(record);
}

function sortKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function toStored(record: SaveRecord): StoredSave {
  const { save, ...metadata } = record;
  return structuredClone({ metadata, save });
}

export function recency(metadata: { lastPlayedAt?: string | undefined; updatedAt: string }): string {
  return metadata.lastPlayedAt && metadata.lastPlayedAt > metadata.updatedAt ? metadata.lastPlayedAt : metadata.updatedAt;
}

export function sortByRecency<T extends { lastPlayedAt?: string | undefined; updatedAt: string; saveId: string }>(items: T[]): T[] {
  return items.sort((a, b) => (recency(a) === recency(b) ? (a.saveId < b.saveId ? -1 : 1) : recency(a) < recency(b) ? 1 : -1));
}

export function readPreferences(raw: unknown): StorageResult<Preferences> {
  if (raw === undefined) return ok({ ...DEFAULT_PREFERENCES });
  const parsed = PreferencesSchema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : fail("corrupt", "Stored preferences are unreadable.");
}

export function buildPreferences(current: Preferences, patch: PreferencesPatch): StorageResult<Preferences> {
  const parsedPatch = PreferencesPatchSchema.safeParse(patch);
  if (!parsedPatch.success) return fail("invalid", "Invalid preferences.", parsedPatch.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  const next = PreferencesSchema.safeParse({ ...current, ...parsedPatch.data });
  return next.success ? ok(next.data) : fail("invalid", "Invalid preferences.");
}
