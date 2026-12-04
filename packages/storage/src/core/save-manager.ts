import type { Checkpoint, SaveGame } from "@ics/schema";
import type { NarrativeEngine } from "@ics/runtime";
import { fail, ok, StorageError, type StorageResult } from "../errors.js";
import type { SemanticValidator } from "../integration/runtime-save-adapter.js";
import { DisplayNameSchema, type SaveKind, type SaveMetadata, type StoredSave } from "../schemas.js";
import { serializeSave, type SerializedExport } from "../serialization/export-save.js";
import { parseImport } from "../serialization/import-save.js";
import type { StorageAdapter } from "../types.js";
import { checkCompatibility, type Compatibility } from "./save-validation.js";

export type SaveStatus = "idle" | "saving" | "saved" | "loading" | "unstable" | "conflict" | "incompatible" | "error";

export type SaveState = {
  status: SaveStatus;
  activeSaveId: string | undefined;
  activeDisplayName: string | undefined;
  /** True while the active slot has no stored SaveGame yet (no valid checkpoint so far). */
  draft: boolean;
  /** Last revision this manager knows to be stored for the active save. */
  revision: number | undefined;
  /** `updatedAt` of the last write confirmed by the storage transaction. */
  lastConfirmedAt: string | undefined;
  /** Writes captured from the runtime and not yet confirmed. */
  pendingWrites: number;
  /** Most recent failure, if any (code and message only; never save contents). */
  error: { code: string; message: string; recoverable: boolean } | undefined;
};

export type SaveListEntry = { metadata: SaveMetadata; compatibility: Compatibility };
export type ImportConflictPolicy = "copy" | "replace" | "cancel";
export type ImportOutcome = { stored: StoredSave; outcome: "created" | "copied" | "replaced" };

export type SaveManagerOptions = {
  adapter: StorageAdapter;
  projectId: string;
  contentVersion: string;
  /** Isolated semantic validation used for imports (see createSemanticValidator). */
  validateSave: SemanticValidator;
  generateId?: () => string;
  /** Metadata clock only. Never used for reactionMs or narrative time. */
  now?: () => Date;
  defaultName?: string;
};

type Slot = { saveId: string; displayName: string; runId: string | undefined };

type WriteJob = {
  engine: NarrativeEngine;
  saveId: string;
  displayName: string;
  checkpoint: Checkpoint;
  kind: SaveKind;
  capturedAt: string;
  overwrite: boolean;
};

export class SaveManager {
  private readonly adapter: StorageAdapter;
  private readonly projectId: string;
  private readonly contentVersion: string;
  private readonly validateSave: SemanticValidator;
  private readonly generateId: () => string;
  private readonly now: () => Date;
  private readonly defaultName: string;

  private state: SaveState = {
    status: "idle",
    activeSaveId: undefined,
    activeDisplayName: undefined,
    draft: false,
    revision: undefined,
    lastConfirmedAt: undefined,
    pendingWrites: 0,
    error: undefined,
  };
  private readonly listeners = new Set<() => void>();
  private slot: Slot | undefined;
  /** Stored revision and createdAt per save, advanced only by confirmed transactions. */
  private readonly known = new Map<string, { revision: number; createdAt: string }>();
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Saves deleted by this manager: late writes for them are dropped instead of recreating them. */
  private readonly deleted = new Set<string>();
  private readonly attached = new Map<NarrativeEngine, { count: number; off: () => void }>();
  private lastFailed: WriteJob | undefined;
  private slotCounter = 0;
  private disposed = false;

  constructor(options: SaveManagerOptions) {
    this.adapter = options.adapter;
    this.projectId = options.projectId;
    this.contentVersion = options.contentVersion;
    this.validateSave = options.validateSave;
    this.generateId = options.generateId ?? (() => crypto.randomUUID());
    this.now = options.now ?? (() => new Date());
    this.defaultName = options.defaultName ?? "Partida";
  }

  // ------------------------------------------------------------------ observable state

  /** Stable between changes, so it works with useSyncExternalStore. */
  getState = (): SaveState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private setState(patch: Partial<SaveState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  private target() {
    return { projectId: this.projectId, contentVersion: this.contentVersion };
  }

  private statusFor(error: StorageError): SaveStatus {
    if (error.code === "conflict") return "conflict";
    if (error.code === "incompatible") return "incompatible";
    if (error.code === "unstable") return "unstable";
    return "error";
  }

  private reportError(error: StorageError): void {
    this.setState({
      status: this.statusFor(error),
      error: { code: error.code, message: error.message, recoverable: error.recoverable },
    });
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  // ------------------------------------------------------------------ queue

  /** Serialises work per save so an older write can never land after a newer one. */
  private enqueue<T>(saveId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(saveId) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(saveId, tail);
    void tail.then(() => {
      if (this.queues.get(saveId) === tail) this.queues.delete(saveId);
    });
    return run;
  }

  /** Resolves when every write captured so far has been confirmed or has failed. */
  async flush(): Promise<void> {
    await Promise.all([...this.queues.values()]);
  }

  // ------------------------------------------------------------------ slots

  /** Starts an in-memory draft. Nothing is stored until the first valid checkpoint. */
  createSlot(displayName?: string): StorageResult<{ saveId: string; displayName: string }> {
    this.slotCounter += 1;
    const name = DisplayNameSchema.safeParse(displayName ?? this.defaultName + " " + this.slotCounter);
    if (!name.success) return fail("invalid", "The display name is invalid.");
    const saveId = this.generateId();
    this.deleted.delete(saveId);
    this.slot = { saveId, displayName: name.data, runId: undefined };
    this.setState({ activeSaveId: saveId, activeDisplayName: name.data, draft: true, revision: undefined, status: "idle", error: undefined });
    return ok({ saveId, displayName: name.data });
  }

  /** The slot a run writes to: the active one if free or already bound to this run, else a new draft. */
  private bindSlot(runId: string): Slot {
    if (this.slot && (this.slot.runId === undefined || this.slot.runId === runId)) {
      this.slot.runId = runId;
      return this.slot;
    }
    this.createSlot();
    this.slot!.runId = runId;
    return this.slot!;
  }

  // ------------------------------------------------------------------ writing

  private captureJob(engine: NarrativeEngine, checkpoint: Checkpoint, kind: SaveKind, overwrite: boolean): WriteJob {
    const slot = this.bindSlot(engine.getSnapshot().runId);
    return {
      engine,
      saveId: slot.saveId,
      displayName: slot.displayName,
      checkpoint: structuredClone(checkpoint),
      kind,
      capturedAt: this.stamp(),
      overwrite,
    };
  }

  private submit(job: WriteJob): Promise<StorageResult<StoredSave>> {
    this.setState({ status: "saving", pendingWrites: this.state.pendingWrites + 1, error: undefined });
    return this.enqueue(job.saveId, () => this.write(job)).finally(() => {
      this.setState({ pendingWrites: this.state.pendingWrites - 1 });
    });
  }

  private async write(job: WriteJob): Promise<StorageResult<StoredSave>> {
    if (this.deleted.has(job.saveId)) return fail("cancelled", "The save was deleted; the pending write was dropped.");
    let result = await this.attempt(job);
    if (!result.ok && result.error.code === "conflict" && job.overwrite) {
      const current = await this.adapter.getSave(this.projectId, job.saveId);
      if (current.ok) {
        this.known.set(job.saveId, { revision: current.value.metadata.revision, createdAt: current.value.metadata.createdAt });
        result = await this.attempt(job);
      }
    }
    if (this.disposed && !result.ok) return result;
    if (result.ok) {
      this.lastFailed = this.lastFailed?.saveId === job.saveId ? undefined : this.lastFailed;
      const { metadata } = result.value;
      this.known.set(job.saveId, { revision: metadata.revision, createdAt: metadata.createdAt });
      if (this.slot?.saveId === job.saveId) {
        this.setState({ revision: metadata.revision, draft: false });
      }
      if (this.state.pendingWrites <= 1) this.setState({ status: "saved", error: undefined, lastConfirmedAt: metadata.updatedAt });
      else this.setState({ lastConfirmedAt: metadata.updatedAt });
    } else if (result.error.code !== "cancelled") {
      this.lastFailed = job;
      this.reportError(result.error);
    }
    return result;
  }

  private async attempt(job: WriteJob): Promise<StorageResult<StoredSave>> {
    const known = this.known.get(job.saveId);
    const save: SaveGame = job.engine.createSaveGame(job.checkpoint, {
      saveId: job.saveId,
      createdAt: known?.createdAt ?? job.capturedAt,
      updatedAt: job.capturedAt,
    });
    if (!known) {
      return this.adapter.createSave({ save, displayName: job.displayName, saveKind: job.kind, lastPlayedAt: job.capturedAt });
    }
    return this.adapter.updateSave(this.projectId, job.saveId, { expectedRevision: known.revision, save, saveKind: job.kind });
  }

  /**
   * Manual save. `createCheckpoint()` is the authority: when the runtime is not stable nothing is
   * written and the previous save stays as it was. Must not be called from a runtime listener.
   */
  async saveManual(engine: NarrativeEngine, options: { overwrite?: boolean } = {}): Promise<StorageResult<StoredSave>> {
    const created = engine.createCheckpoint();
    if (!created.ok) {
      const error = new StorageError("unstable", "Cannot save right now: " + created.reason);
      this.reportError(error);
      return { ok: false, error };
    }
    return this.submit(this.captureJob(engine, created.checkpoint, "manual", options.overwrite ?? false));
  }

  /** Subscribes to `checkpoint.created`. Install before `engine.start()`. Idempotent per engine (StrictMode safe). */
  attachEngine(engine: NarrativeEngine): () => void {
    let entry = this.attached.get(engine);
    if (entry) entry.count += 1;
    else {
      const off = engine.onCommand((command) => {
        if (command.type !== "checkpoint.created" || this.disposed) return;
        // Synchronous capture only; the write itself runs asynchronously and never re-enters the engine.
        void this.submit(this.captureJob(engine, command.checkpoint, "automatic", false));
      });
      entry = { count: 1, off };
      this.attached.set(engine, entry);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.attached.get(engine);
      if (!current) return;
      current.count -= 1;
      if (current.count <= 0) {
        current.off();
        this.attached.delete(engine);
      }
    };
  }

  /** Retries the last failed write when the failure was environmental (quota, unavailable...). */
  async retry(): Promise<StorageResult<StoredSave>> {
    const job = this.lastFailed;
    if (!job) return fail("not-found", "There is no failed write to retry.");
    if (this.state.error && !this.state.error.recoverable && this.state.error.code !== "conflict") {
      return fail("invalid", "The last failure cannot be retried.");
    }
    return this.submit(job);
  }

  // ------------------------------------------------------------------ loading

  /**
   * Restores a stored save into the given engine via `engine.restoreSaveGame`. A failed restore
   * leaves both the engine and the active slot untouched. Must not be called from a runtime listener.
   */
  async loadSave(engine: NarrativeEngine, saveId: string): Promise<StorageResult<StoredSave>> {
    this.setState({ status: "loading", error: undefined });
    await this.queues.get(saveId);
    const stored = await this.adapter.getSave(this.projectId, saveId);
    const failWith = (error: StorageError): StorageResult<StoredSave> => {
      this.reportError(error);
      return { ok: false, error };
    };
    if (!stored.ok) return failWith(stored.error);
    const compatibility = checkCompatibility(stored.value.save, this.target());
    if (!compatibility.compatible) return failWith(new StorageError("incompatible", compatibility.reason));
    const restored = engine.restoreSaveGame(stored.value.save);
    if (!restored.ok) {
      return failWith(new StorageError("restore-failed", "The save could not be restored: " + restored.reason, { details: restored.details }));
    }
    const { metadata } = stored.value;
    this.deleted.delete(saveId);
    this.known.set(saveId, { revision: metadata.revision, createdAt: metadata.createdAt });
    this.slot = { saveId, displayName: metadata.displayName, runId: engine.getSnapshot().runId };
    this.setState({
      status: "idle",
      activeSaveId: saveId,
      activeDisplayName: metadata.displayName,
      draft: false,
      revision: metadata.revision,
      lastConfirmedAt: metadata.updatedAt,
      error: undefined,
    });
    // Best effort and revision-neutral: a failure here never affects the loaded story.
    void this.enqueue(saveId, () => this.adapter.touchSave(this.projectId, saveId, this.stamp()));
    return stored;
  }

  async continueLatest(engine: NarrativeEngine): Promise<StorageResult<StoredSave>> {
    const listed = await this.listSaves();
    if (!listed.ok) return listed;
    const latest = listed.value.find((entry) => entry.compatibility.compatible);
    if (!latest) return fail("not-found", "There is no compatible save to continue.");
    return this.loadSave(engine, latest.metadata.saveId);
  }

  // ------------------------------------------------------------------ catalogue

  /** Saves of this project, most recent first. Incompatible ones are listed with their reason. */
  async listSaves(): Promise<StorageResult<SaveListEntry[]>> {
    const listing = await this.adapter.listSaves(this.projectId);
    if (!listing.ok) return listing;
    return ok(
      listing.value.saves.map((metadata) => ({ metadata, compatibility: checkCompatibility(metadata, this.target()) })),
    );
  }

  async renameSave(saveId: string, displayName: string): Promise<StorageResult<StoredSave>> {
    const result = await this.enqueue(saveId, () => this.adapter.renameSave(this.projectId, saveId, displayName));
    if (!result.ok) {
      this.reportError(result.error);
      return result;
    }
    const { metadata } = result.value;
    this.known.set(saveId, { revision: metadata.revision, createdAt: metadata.createdAt });
    if (this.slot?.saveId === saveId) {
      this.slot.displayName = metadata.displayName;
      this.setState({ activeDisplayName: metadata.displayName, revision: metadata.revision });
    }
    return result;
  }

  /** Deleting drops any write still pending for that save; it can never be recreated by a late write. */
  async deleteSave(saveId: string): Promise<StorageResult<boolean>> {
    this.deleted.add(saveId);
    const result = await this.enqueue(saveId, () => this.adapter.deleteSave(this.projectId, saveId));
    if (!result.ok) {
      this.deleted.delete(saveId);
      this.reportError(result.error);
      return result;
    }
    this.known.delete(saveId);
    if (this.slot?.saveId === saveId) {
      this.slot = undefined;
      this.setState({ activeSaveId: undefined, activeDisplayName: undefined, draft: false, revision: undefined, status: "idle" });
    }
    return result;
  }

  /** Creates an independent copy under a new identity. */
  async duplicateSave(saveId: string, displayName?: string): Promise<StorageResult<StoredSave>> {
    await this.queues.get(saveId);
    const source = await this.adapter.getSave(this.projectId, saveId);
    if (!source.ok) return source;
    const stamp = this.stamp();
    const newId = this.generateId();
    const name = (displayName ?? source.value.metadata.displayName.slice(0, 70) + " (copy)").trim();
    const created = await this.adapter.createSave({
      save: { ...structuredClone(source.value.save), saveId: newId, createdAt: stamp, updatedAt: stamp },
      displayName: name,
      saveKind: "manual",
    });
    if (!created.ok) this.reportError(created.error);
    return created;
  }

  // ------------------------------------------------------------------ export / import

  /** Incompatible saves can be exported too. */
  async exportSave(saveId: string): Promise<StorageResult<SerializedExport>> {
    await this.queues.get(saveId);
    const stored = await this.adapter.getSave(this.projectId, saveId);
    return stored.ok ? serializeSave(stored.value) : stored;
  }

  /** Validates a file and reports whether it would collide with an existing save. No writes. */
  async inspectImport(text: string): Promise<StorageResult<{ displayName: string; saveId: string; conflict: boolean; existingRevision?: number }>> {
    const checked = this.checkImport(text);
    if (!checked.ok) return checked;
    const { save, displayName } = checked.value;
    const existing = await this.adapter.getSave(this.projectId, save.saveId);
    if (existing.ok) return ok({ displayName, saveId: save.saveId, conflict: true, existingRevision: existing.value.metadata.revision });
    if (existing.error.code === "not-found") return ok({ displayName, saveId: save.saveId, conflict: false });
    return existing;
  }

  private checkImport(text: string): StorageResult<{ displayName: string; save: SaveGame }> {
    const parsed = parseImport(text);
    if (!parsed.ok) return parsed;
    const compatibility = checkCompatibility(parsed.value.save, this.target());
    if (!compatibility.compatible) return fail("incompatible", compatibility.reason);
    let semantic: ReturnType<SemanticValidator>;
    try {
      semantic = this.validateSave(parsed.value.save);
    } catch {
      return fail("invalid", "The save could not be validated against the project.");
    }
    if (!semantic.ok) return fail("invalid", "The save is not consistent with the project: " + semantic.reason, semantic.details);
    return parsed;
  }

  /**
   * Imports untrusted text. On an identity collision the default is to import as a copy; replacing
   * requires `onConflict: "replace"` plus the `expectedRevision` the reader confirmed. The existing
   * save is untouched if anything fails. The imported save is never bound to a running engine.
   */
  async importSave(
    text: string,
    options: { onConflict?: ImportConflictPolicy; expectedRevision?: number } = {},
  ): Promise<StorageResult<ImportOutcome>> {
    const checked = this.checkImport(text);
    if (!checked.ok) {
      this.reportError(checked.error);
      return checked;
    }
    const { save, displayName } = checked.value;
    const policy = options.onConflict ?? "copy";
    const existing = await this.adapter.getSave(this.projectId, save.saveId);
    if (!existing.ok && existing.error.code !== "not-found") return existing;

    if (!existing.ok) {
      this.deleted.delete(save.saveId);
      const created = await this.adapter.createSave({ save, displayName, saveKind: "manual" });
      return created.ok ? ok({ stored: created.value, outcome: "created" }) : created;
    }
    if (policy === "cancel") return fail("cancelled", "Import cancelled; a save with this identity already exists.");
    if (policy === "replace") {
      if (options.expectedRevision === undefined) return fail("invalid", "Replacing requires the confirmed revision.");
      this.deleted.delete(save.saveId);
      const replaced = await this.enqueue(save.saveId, async () => {
        const result = await this.adapter.updateSave(this.projectId, save.saveId, {
          expectedRevision: options.expectedRevision!,
          // createdAt is invariant for a save identity.
          save: { ...save, createdAt: existing.value.metadata.createdAt },
          saveKind: "manual",
        });
        if (result.ok) this.known.set(save.saveId, { revision: result.value.metadata.revision, createdAt: result.value.metadata.createdAt });
        return result;
      });
      return replaced.ok ? ok({ stored: replaced.value, outcome: "replaced" }) : replaced;
    }
    const copyName = displayName.slice(0, 70) + " (copy)";
    const copy = await this.adapter.createSave({ save: { ...save, saveId: this.generateId() }, displayName: copyName, saveKind: "manual" });
    return copy.ok ? ok({ stored: copy.value, outcome: "copied" }) : copy;
  }

  // ------------------------------------------------------------------ lifecycle

  /**
   * Stops listening to every engine. Writes already captured still complete (call {@link flush} to
   * wait for them); writes for deleted saves are dropped. Nothing relies on `beforeunload`.
   */
  dispose(): void {
    this.disposed = true;
    for (const entry of this.attached.values()) entry.off();
    this.attached.clear();
  }
}
