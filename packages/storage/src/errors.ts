export type StorageErrorCode =
  | "unavailable"
  | "blocked"
  | "version"
  | "closed"
  | "quota"
  | "write-failed"
  | "not-found"
  | "conflict"
  | "already-exists"
  | "corrupt"
  | "invalid"
  | "incompatible"
  | "unstable"
  | "restore-failed"
  | "too-large"
  | "not-json"
  | "cancelled";

/** Codes that a reader can reasonably retry (the data is fine; the environment failed). */
const RECOVERABLE: ReadonlySet<StorageErrorCode> = new Set(["unavailable", "blocked", "closed", "quota", "write-failed", "unstable"]);

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly details: string[];
  constructor(code: StorageErrorCode, message: string, options: { details?: string[]; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "StorageError";
    this.code = code;
    this.details = options.details ?? [];
  }
  get recoverable(): boolean {
    return RECOVERABLE.has(this.code);
  }
}

export type StorageResult<T> = { ok: true; value: T } | { ok: false; error: StorageError };

export const ok = <T>(value: T): StorageResult<T> => ({ ok: true, value });
export const fail = (code: StorageErrorCode, message: string, details?: string[]): { ok: false; error: StorageError } => ({
  ok: false,
  error: new StorageError(code, message, details ? { details } : {}),
});

/** Maps anything thrown by IndexedDB/Dexie to a typed error. Never leaks record contents. */
export function toStorageError(error: unknown): StorageError {
  if (error instanceof StorageError) return error;
  const name = error instanceof Error ? error.name : "";
  const text = name === "" ? "unknown error" : name;
  if (/QuotaExceeded/i.test(name)) return new StorageError("quota", "Storage quota exceeded.", { cause: error });
  if (/VersionError/i.test(name)) return new StorageError("version", "The stored database has a newer structure version.", { cause: error });
  if (/Blocked/i.test(name)) return new StorageError("blocked", "The database is blocked by another connection.", { cause: error });
  if (/DatabaseClosed/i.test(name)) return new StorageError("closed", "The database connection is closed.", { cause: error });
  if (/MissingAPI|OpenFailed|Security|NotFound|InvalidState|UnknownError/i.test(name)) {
    return new StorageError("unavailable", `Browser storage is unavailable (${text}).`, { cause: error });
  }
  return new StorageError("write-failed", `Storage operation failed (${text}).`, { cause: error });
}
