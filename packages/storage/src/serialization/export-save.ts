import { fail, ok, type StorageResult } from "../errors.js";
import { EXPORT_EXTENSION, EXPORT_FORMAT_ID, EXPORT_FORMAT_VERSION, ExportEnvelopeSchema, type ExportEnvelope, type StoredSave } from "../schemas.js";

export type SerializedExport = { fileName: string; mimeType: "application/json"; content: string };

/** Safe cross-platform file name: no separators, reserved characters or dots-only names. */
export function safeFileName(displayName: string, saveId: string): string {
  const slug = displayName
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = saveId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
  return (slug || "save") + (suffix ? "-" + suffix : "") + EXPORT_EXTENSION;
}

/**
 * Pure serialisation (no DOM). Contains only the SaveGame and its display name: no assets,
 * no preferences, no other saves. The file may include the reader's name and answers.
 */
export function serializeSave(stored: StoredSave): StorageResult<SerializedExport> {
  const envelope: ExportEnvelope = {
    format: EXPORT_FORMAT_ID,
    exportVersion: EXPORT_FORMAT_VERSION,
    displayName: stored.metadata.displayName,
    save: stored.save,
  };
  const parsed = ExportEnvelopeSchema.safeParse(envelope);
  if (!parsed.success) return fail("invalid", "The save cannot be exported because it is invalid.");
  return ok({
    fileName: safeFileName(stored.metadata.displayName, stored.save.saveId),
    mimeType: "application/json",
    content: JSON.stringify(parsed.data, null, 2),
  });
}
