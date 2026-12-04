import { SaveGameSchema, type SaveGame } from "@ics/schema";
import { SUPPORTED_SAVE_SCHEMA_VERSIONS } from "../schemas.js";
import { fail, ok, type StorageResult } from "../errors.js";

export type Compatibility = { compatible: true } | { compatible: false; reason: string };

export type CompatibilityTarget = {
  projectId: string;
  contentVersion: string;
  supportedSaveSchemaVersions?: readonly string[];
};

/**
 * Strict policy: same projectId, same contentVersion, supported save format.
 * Future explicit migrations plug in here; nothing is migrated or rewritten automatically.
 */
export function checkCompatibility(
  save: Pick<SaveGame, "projectId" | "contentVersion"> & { saveSchemaVersion: string },
  target: CompatibilityTarget,
): Compatibility {
  const supported = target.supportedSaveSchemaVersions ?? SUPPORTED_SAVE_SCHEMA_VERSIONS;
  if (!supported.includes(save.saveSchemaVersion)) {
    return { compatible: false, reason: `Save format ${save.saveSchemaVersion} is not supported.` };
  }
  if (save.projectId !== target.projectId) {
    return { compatible: false, reason: `Save belongs to project "${save.projectId}", not "${target.projectId}".` };
  }
  if (save.contentVersion !== target.contentVersion) {
    return {
      compatible: false,
      reason: `Save is for content ${save.contentVersion}; this project is ${target.contentVersion}.`,
    };
  }
  return { compatible: true };
}

/** Structural validation; returns an independent, parsed copy. */
export function validateSaveGame(input: unknown): StorageResult<SaveGame> {
  const parsed = SaveGameSchema.safeParse(input);
  if (!parsed.success) {
    return fail("invalid", "The save game is structurally invalid.", parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
  }
  return ok(parsed.data);
}
