import { SaveGameSchema, type SaveGame } from "@ics/schema";
import { z } from "zod";

/** Narrative save formats this build understands. Extension point for explicit future migrations. */
export const SUPPORTED_SAVE_SCHEMA_VERSIONS: readonly string[] = ["0.1.0"];
/** Version of the exported file envelope (independent of the narrative save format). */
export const EXPORT_FORMAT_VERSION = 1;
export const EXPORT_FORMAT_ID = "ics-save";
/** Structure version of the IndexedDB database (independent of narrative and export versions). */
export const DB_STRUCTURE_VERSION = 1;
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const EXPORT_EXTENSION = ".ics-save.json";

const iso = z.string().datetime();

/** Reader-visible name: trimmed, 1–80 characters, without control characters. */
export const DisplayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  // eslint-disable-next-line no-control-regex
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Control characters are not allowed.");

export const SaveKindSchema = z.enum(["manual", "automatic"]);

/** Storage metadata. Everything derivable from the SaveGame is re-derived, never trusted. */
export const SaveMetadataSchema = z
  .object({
    saveId: z.string().min(1),
    projectId: z.string().min(1),
    displayName: DisplayNameSchema,
    contentVersion: z.string().min(1),
    saveSchemaVersion: z.string().min(1),
    createdAt: iso,
    updatedAt: iso,
    sceneId: z.string().min(1),
    activePlayMs: z.number().finite().nonnegative(),
    lastPlayedAt: iso.optional(),
    saveKind: SaveKindSchema,
    revision: z.number().int().positive(),
  })
  .strict();

export const SaveRecordSchema = z.object({ ...SaveMetadataSchema.shape, save: SaveGameSchema }).strict();

export const ExportEnvelopeSchema = z
  .object({
    format: z.literal(EXPORT_FORMAT_ID),
    exportVersion: z.literal(EXPORT_FORMAT_VERSION),
    displayName: DisplayNameSchema,
    save: SaveGameSchema,
  })
  .strict();

export const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const volume = z.number().finite().min(0).max(1);

export const PreferencesSchema = z
  .object({
    preferencesVersion: z.literal(1),
    language: z.string().regex(LANGUAGE_PATTERN),
    masterVolume: volume,
    musicVolume: volume,
    ambienceVolume: volume,
    effectsVolume: volume,
    voiceVolume: volume,
    muted: z.boolean(),
    fullscreen: z.boolean(),
  })
  .strict();

export const PreferencesPatchSchema = PreferencesSchema.omit({ preferencesVersion: true }).partial().strict();

export type SaveKind = z.infer<typeof SaveKindSchema>;
export type SaveMetadata = z.infer<typeof SaveMetadataSchema>;
export type SaveRecord = z.infer<typeof SaveRecordSchema>;
export type ExportEnvelope = z.infer<typeof ExportEnvelopeSchema>;
export type Preferences = z.infer<typeof PreferencesSchema>;
export type PreferencesPatch = z.infer<typeof PreferencesPatchSchema>;
export type StoredSave = { metadata: SaveMetadata; save: SaveGame };

export const DEFAULT_PREFERENCES: Readonly<Preferences> = Object.freeze({
  preferencesVersion: 1,
  language: "es",
  masterVolume: 1,
  musicVolume: 0.8,
  ambienceVolume: 0.8,
  effectsVolume: 1,
  voiceVolume: 1,
  muted: false,
  fullscreen: false,
});
