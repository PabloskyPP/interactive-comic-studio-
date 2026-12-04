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

export const MAX_IMPORT_DEPTH = 64;
const FORBIDDEN_KEYS = ["__proto__", "constructor", "prototype"];

/**
 * Nesting depth check on the raw text (string-aware), done before JSON.parse so that a hostile file
 * cannot exhaust the parser's stack. Linear time, no allocation per level.
 */
export function exceedsDepth(text: string, max = MAX_IMPORT_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 92) i++; // backslash: skip the escaped character
      else if (c === 34) inString = false;
    } else if (c === 34) inString = true;
    else if (c === 123 || c === 91) {
      depth += 1;
      if (depth > max) return true;
    } else if (c === 125 || c === 93) depth -= 1;
  }
  return false;
}

/** True if any object in the parsed tree owns a key that could be abused for prototype pollution. */
function hasForbiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item));
  if (value !== null && typeof value === "object") {
    if (FORBIDDEN_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value, key))) return true;
    return Object.values(value).some((item) => hasForbiddenKey(item));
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
  if (exceedsDepth(text)) return fail("invalid", "The file is nested too deeply (limit " + MAX_IMPORT_DEPTH + ").");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fail("not-json", "The file is not valid JSON.");
  }
  if (hasForbiddenKey(json)) return fail("invalid", "The file contains forbidden keys.");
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
