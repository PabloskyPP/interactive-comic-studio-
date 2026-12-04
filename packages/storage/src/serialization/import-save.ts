import type { SaveGame } from "@ics/schema";
import { fail, ok, type StorageResult } from "../errors.js";
import { ExportEnvelopeSchema, MAX_IMPORT_BYTES } from "../schemas.js";

export type ParsedImport = { displayName: string; save: SaveGame };

/** Rejects (before reading) anything over the limit. Works with `File`/`Blob` sizes. */
export function checkImportSize(bytes: number, limit = MAX_IMPORT_BYTES): StorageResult<void> {
  return bytes > limit ? fail("too-large", "The file is larger than " + Math.round(limit / 1024 / 1024) + " MiB.") : ok(undefined);
}

/** Reads a user-selected file as text only after checking its size. */
export async function readImportFile(file: { size: number; text(): Promise<string> }, limit = MAX_IMPORT_BYTES): Promise<StorageResult<string>> {
  const size = checkImportSize(file.size, limit);
  if (!size.ok) return size;
  try {
    return ok(await file.text());
  } catch {
    return fail("not-json", "The file could not be read.");
  }
}

/** True if any object in the parsed tree owns a `__proto__` key (only JSON.parse can create one). */
function hasProtoKey(value: unknown, depth = 0): boolean {
  if (depth > 64) return true;
  if (Array.isArray(value)) return value.some((item) => hasProtoKey(item, depth + 1));
  if (value !== null && typeof value === "object") {
    if (Object.prototype.hasOwnProperty.call(value, "__proto__")) return true;
    return Object.values(value).some((item) => hasProtoKey(item, depth + 1));
  }
  return false;
}

/**
 * Parses untrusted text. Structural only: compatibility and semantic checks follow in the manager.
 * Nothing in the file is evaluated, rendered as HTML or fetched.
 */
export function parseImport(text: string, limit = MAX_IMPORT_BYTES): StorageResult<ParsedImport> {
  const size = checkImportSize(new TextEncoder().encode(text).byteLength, limit);
  if (!size.ok) return size;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail("not-json", "The file is not valid JSON.");
  }
  if (hasProtoKey(json)) return fail("invalid", "The file contains forbidden keys.");
  const parsed = ExportEnvelopeSchema.safeParse(json);
  if (!parsed.success) {
    return fail(
      "invalid",
      "The file is not a valid ICS save.",
      parsed.error.issues.slice(0, 10).map((issue) => issue.path.join(".") + ": " + issue.message),
    );
  }
  return ok({ displayName: parsed.data.displayName, save: parsed.data.save });
}
