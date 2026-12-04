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
  /** Revision found in storage when a write hit a conflict; confirm it via `saveManual({ overwriteRevision })`. */
  remoteRevision: number | undefined;
  /** Most recent failure, if any (code and message only; never save contents). */
  error: { code: string; message: string; recoverable: boolean } | undefined;
};

/** A stored record that cannot be read. It is listed, never restored and never deleted automatically. */
export type CorruptEntry = { saveId: string; reason: string };
export type SaveInventory = { saves: SaveListEntry[]; corrupt: CorruptEntry[] };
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
  /** Explicitly confirmed remote revision that this write may replace after a conflict. */
  overwriteRevision: number | undefined;
  /** Monotonic per save: a job older than a confirmed one is never applied. */
  seq: number;
  /** Delete generation of the save when captured; a delete invalidates earlier jobs. */
  generation: number;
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
    remoteRevision: undefined,
    error: undefined,
  };
  private readonly listeners = new Set<() => void>();
  private slot: Slot | undefined;
  /** Stored revision and createdAt per save, advanced only by confirmed transactions. */
  private readonly known = new Map<string, { revision: number; createdAt: string }>();
  private readonly queues = new Map<string, Promise<unknown>>();
  /** Saves being deleted or deleted by this manager: late writes for them are dropped instead of recreating them. */
  private readonly deleted = new Set<string>();
  private readonly generations = new Map<string, number>();
  private readonly latestSeq = new Map<string, number>();
  private readonly confirmedSeq = new Map<string, number>();
  private readonly pending = new Map<string, number>();
  private readonly failed = new Map<string, { job: WriteJob; error: StorageError }>();
  /** Identifies the most recent load/slot selection; older loads resolve as cancelled. */
  private contextToken = 0;
  private activeEngine: NarrativeEngine | undefined;
  private readonly attached = new Map<NarrativeEngine, { count: number; off: () => void }>();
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

  /** After dispose the manager is inert: late completions never touch observable state. */
  private setState(patch: Partial<SaveState>): void {
    if (this.disposed) return;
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

  private isActive(saveId: string): boolean {
    return this.slot?.saveId === saveId;
  }

  private reportError(error: StorageError, remoteRevision?: number): void {
    this.setState({
      status: this.statusFor(error),
      remoteRevision,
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
    this.contextToken += 1;
    this.slot = { saveId, displayName: name.data, runId: undefined };
    this.setState({
      activeSaveId: saveId,
      activeDisplayName: name.data,
      draft: true,
      revision: undefined,
      status: "idle",
      pendingWrites: 0,
      remoteRevision: undefined,
      error: undefined,
    });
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

  private captureJob(engine: NarrativeEngine, checkpoint: Checkpoint, kind: SaveKind, overwriteRevision: number | undefined): WriteJob {
    const slot = this.bindSlot(engine.getSnapshot().runId);
    const seq = (this.latestSeq.get(slot.saveId) ?? 0) + 1;
    this.latestSeq.set(slot.saveId, seq);
    return {
      engine,
      saveId: slot.saveId,
      displayName: slot.displayName,
      checkpoint: structuredClone(checkpoint),
      kind,
      capturedAt: this.stamp(),
      overwriteRevision,
      seq,
      generation: this.generations.get(slot.saveId) ?? 0,
    };
  }

  private adjustPending(saveId: string, delta: number): void {
    const next = Math.max(0, (this.pending.get(saveId) ?? 0) + delta);
    if (next === 0) this.pending.delete(saveId);
    else this.pending.set(saveId, next);
    if (!this.isActive(saveId)) return;
    this.setState(delta > 0 ? { pendingWrites: next, status: "saving", error: undefined, remoteRevision: undefined } : { pendingWrites: next });
  }

  private submit(job: WriteJob): Promise<StorageResult<StoredSave>> {
    this.adjustPending(job.saveId, 1);
    return this.enqueue(job.saveId, () => this.write(job)).finally(() => this.adjustPending(job.saveId, -1));
  }

  /** A job is obsolete if its save was deleted since capture or a newer write is already confirmed. */
  private obsolete(job: WriteJob): StorageError | undefined {
    if (this.deleted.has(job.saveId) || (this.generations.get(job.saveId) ?? 0) !== job.generation) {
      return new StorageError("cancelled", "The save was deleted; the pending write was dropped.");
    }
    if (job.seq <= (this.confirmedSeq.get(job.saveId) ?? 0)) {
      return new StorageError("cancelled", "A newer write for this save is already confirmed; the stale write was dropped.");
    }
    return undefined;
  }

  private async write(job: WriteJob): Promise<StorageResult<StoredSave>> {
    const early = this.obsolete(job);
    if (early) return { ok: false, error: early };
    let result = await this.attempt(job);
    let remoteRevision: number | undefined;
    if (!result.ok && result.error.code === "conflict") {
      const current = await this.adapter.getSave(this.projectId, job.saveId);
      if (current.ok) {
        remoteRevision = current.value.metadata.revision;
        // Replacing someone else's progress needs the reader to have confirmed exactly this revision.
        if (job.overwriteRevision === remoteRevision) {
          this.known.set(job.saveId, { revision: remoteRevision, createdAt: current.value.metadata.createdAt });
          result = await this.attempt(job);
        }
      }
    }
    if (result.ok) {
      const { metadata } = result.value;
      this.known.set(job.saveId, { revision: metadata.revision, createdAt: metadata.createdAt });
      this.confirmedSeq.set(job.saveId, Math.max(job.seq, this.confirmedSeq.get(job.saveId) ?? 0));
      const failed = this.failed.get(job.saveId);
      if (failed && failed.job.seq <= job.seq) this.failed.delete(job.saveId);
      if (this.isActive(job.saveId)) {
        this.setState({ revision: metadata.revision, draft: false, lastConfirmedAt: metadata.updatedAt, remoteRevision: undefined });
        if ((this.pending.get(job.saveId) ?? 0) <= 1) this.setState({ status: "saved", error: undefined });
      }
    } else if (result.error.code !== "cancelled") {
      const previous = this.failed.get(job.saveId);
      if (!previous || previous.job.seq <= job.seq) this.failed.set(job.saveId, { job, error: result.error });
      // Only the selected save's observable state reflects its own failures.
      if (this.isActive(job.saveId)) this.reportError(result.error, remoteRevision);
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
   * After a `conflict`, `state.remoteRevision` holds the stored revision; replacing it requires
   * calling again with `overwriteRevision` set to that exact value.
   */
  async saveManual(engine: NarrativeEngine, options: { overwriteRevision?: number } = {}): Promise<StorageResult<StoredSave>> {
    const created = engine.createCheckpoint();
    if (!created.ok) {
      const error = new StorageError("unstable", "Cannot save right now: " + created.reason);
      this.reportError(error);
      return { ok: false, error };
    }
    return this.submit(this.captureJob(engine, created.checkpoint, "manual", options.overwriteRevision));
  }

  /** Subscribes to `checkpoint.created`. Install before `engine.start()`. Idempotent per engine (StrictMode safe). */
  attachEngine(engine: NarrativeEngine): () => void {
    let entry = this.attached.get(engine);
    this.activeEngine = engine;
    if (entry) entry.count += 1;
    else {
      const off = engine.onCommand((command) => {
        if (command.type !== "checkpoint.created" || this.disposed) return;
        // A superseded engine (replaced by loadSave/attachEngine on another one) must not hijack the active slot.
        if (this.activeEngine !== undefined && this.activeEngine !== engine) return;
        // Synchronous capture only; the write itself runs asynchronously and never re-enters the engine.
        void this.submit(this.captureJob(engine, command.checkpoint, "automatic", undefined));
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
        if (this.activeEngine === engine) this.activeEngine = undefined;
      }
    };
  }

  /** Saves whose last write failed and has not been superseded or confirmed since. */
  getFailedSaveIds(): string[] {
    return [...this.failed.keys()];
  }

  /**
   * Retries the last failed write of a save (default: the active one) when the failure was
   * environmental. A retry is invalidated once a newer checkpoint exists for that save, and it is
   * always checked against the stored revision like any other write.
   */
  async retry(saveId: string | undefined = this.slot?.saveId): Promise<StorageResult<StoredSave>> {
    const entry = saveId === undefined ? undefined : this.failed.get(saveId);
    if (!entry || saveId === undefined) return fail("not-found", "There is no failed write to retry.");
    if (!entry.error.recoverable && entry.error.code !== "conflict") return fail("invalid", "The last failure cannot be retried.");
    if (entry.job.seq !== this.latestSeq.get(saveId)) {
      this.failed.delete(saveId);
      return fail("cancelled", "A newer checkpoint exists for this save; the stale retry was invalidated.");
    }
    return this.submit(entry.job);
  }

  // ------------------------------------------------------------------ loading

  /**
   * Restores a stored save into the given engine via `engine.restoreSaveGame`. A failed restore
   * leaves both the engine and the active slot untouched. A load that was superseded (another load,
   * a new slot, a restart of the engine, a delete or dispose while it was pending) resolves as
   * `cancelled` and changes nothing. Must not be called from a runtime listener.
   */
  async loadSave(engine: NarrativeEngine, saveId: string): Promise<StorageResult<StoredSave>> {
    this.contextToken += 1;
    const token = this.contextToken;
    const runId = engine.getSnapshot().runId;
    const generation = this.generations.get(saveId) ?? 0;
    const cancelled = (): StorageResult<StoredSave> => {
      // Only the newest operation owns the observable status.
      if (token === this.contextToken && this.state.status === "loading") this.setState({ status: "idle" });
      return fail("cancelled", "The load was superseded by a more recent operation.");
    };
    const superseded = () =>
      this.disposed ||
      token !== this.contextToken ||
      engine.getSnapshot().runId !== runId ||
      (this.generations.get(saveId) ?? 0) !== generation ||
      this.deleted.has(saveId);
    this.setState({ status: "loading", error: undefined, remoteRevision: undefined });
    await this.queues.get(saveId);
    if (superseded()) return cancelled();
    const stored = await this.adapter.getSave(this.projectId, saveId);
    if (superseded()) return cancelled();
    const failWith = (error: StorageError): StorageResult<StoredSave> => {
      this.reportError(error);
      return { ok: false, error };
    };
    if (!stored.ok) return failWith(stored.error);
    const compatibility = checkCompatibility(stored.value.save, this.target());
    if (!compatibility.compatible) return failWith(new StorageError("incompatible", compatibility.reason));
    // No await between the last check and the restore: nothing can interleave.
    const restored = engine.restoreSaveGame(stored.value.save);
    if (!restored.ok) {
      return failWith(new StorageError("restore-failed", "The save could not be restored: " + restored.reason, { details: restored.details }));
    }
    const { metadata } = stored.value;
    this.known.set(saveId, { revision: metadata.revision, createdAt: metadata.createdAt });
    this.activeEngine = engine;
    this.slot = { saveId, displayName: metadata.displayName, runId: engine.getSnapshot().runId };
    this.setState({
      status: "idle",
      activeSaveId: saveId,
      activeDisplayName: metadata.displayName,
      draft: false,
      revision: metadata.revision,
      lastConfirmedAt: metadata.updatedAt,
      pendingWrites: this.pending.get(saveId) ?? 0,
      remoteRevision: undefined,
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
    const inventory = await this.inspectSaves();
    return inventory.ok ? ok(inventory.value.saves) : inventory;
  }

  /** Like `listSaves` but also exposes the unreadable records so the reader can decide about them. */
  async inspectSaves(): Promise<StorageResult<SaveInventory>> {
    const listing = await this.adapter.listSaves(this.projectId);
    if (!listing.ok) return listing;
    return ok({
      saves: listing.value.saves.map((metadata) => ({ metadata, compatibility: checkCompatibility(metadata, this.target()) })),
      corrupt: listing.value.corrupt.map(({ saveId, reason }) => ({ saveId, reason })),
    });
  }

  /**
   * Deletes an unreadable record, and only after an explicit `confirmed: true`. It refuses healthy
   * saves (those go through `deleteSave` with its revision check), so it cannot be used to bypass it.
   * Corrupt data is never repaired, restored or deleted without this call.
   */
  async deleteCorrupt(saveId: string, options: { confirmed: boolean }): Promise<StorageResult<boolean>> {
    if (options.confirmed !== true) return fail("cancelled", "Deleting a corrupt record requires confirmation.");
    return this.enqueue(saveId, async () => {
      const current = await this.adapter.getSave(this.projectId, saveId);
      if (current.ok) return fail("invalid", "The record is readable; use deleteSave instead.");
      if (current.error.code !== "corrupt") return current;
      return this.adapter.deleteSave(this.projectId, saveId);
    });
  }

  /**
   * Renames with a revision check. The revision used is `options.expectedRevision` (what the reader
   * saw in the list) or else the one this manager loaded/saved. The new revision is adopted as the
   * known one only when it follows exactly the revision this manager already knew; otherwise a
   * metadata change never hides progress written elsewhere. A draft slot is renamed locally and
   * reports `not-found` because nothing is stored yet.
   */
  async renameSave(saveId: string, displayName: string, options: { expectedRevision?: number } = {}): Promise<StorageResult<StoredSave>> {
    const name = DisplayNameSchema.safeParse(displayName);
    if (!name.success) return fail("invalid", "The display name is invalid.");
    if (this.slot?.saveId === saveId && this.state.draft && !this.known.has(saveId)) {
      this.slot.displayName = name.data;
      this.setState({ activeDisplayName: name.data });
      return fail("not-found", "The slot has no stored save yet; the draft name was updated.");
    }
    const result = await this.enqueue(saveId, async () => {
      const known = this.known.get(saveId);
      let expected = options.expectedRevision ?? known?.revision;
      if (expected === undefined) {
        const current = await this.adapter.getSave(this.projectId, saveId);
        if (!current.ok) return current;
        expected = current.value.metadata.revision;
      }
      const renamed = await this.adapter.renameSave(this.projectId, saveId, name.data, expected);
      if (renamed.ok && known && known.revision === expected) {
        this.known.set(saveId, { revision: renamed.value.metadata.revision, createdAt: renamed.value.metadata.createdAt });
      }
      return renamed;
    });
    if (!result.ok) {
      this.reportError(result.error);
      return result;
    }
    if (this.isActive(saveId)) {
      this.slot!.displayName = result.value.metadata.displayName;
      const known = this.known.get(saveId);
      this.setState({ activeDisplayName: result.value.metadata.displayName, ...(known ? { revision: known.revision } : {}) });
    }
    return result;
  }

  /**
   * Deleting drops any write still pending for that save; it can never be recreated by a late write.
   * The delete is checked against `options.expectedRevision` (what the reader saw), else the known
   * revision, else the current one, so progress saved elsewhere after that is never destroyed silently.
   */
  async deleteSave(saveId: string, options: { expectedRevision?: number } = {}): Promise<StorageResult<boolean>> {
    this.deleted.add(saveId);
    this.generations.set(saveId, (this.generations.get(saveId) ?? 0) + 1);
    const result = await this.enqueue(saveId, async () => {
      let expected = options.expectedRevision ?? this.known.get(saveId)?.revision;
      if (expected === undefined) {
        const current = await this.adapter.getSave(this.projectId, saveId);
        if (!current.ok) return current.error.code === "not-found" ? ok(false) : current;
        expected = current.value.metadata.revision;
      }
      return this.adapter.deleteSave(this.projectId, saveId, expected);
    });
    if (!result.ok) {
      this.deleted.delete(saveId);
      this.reportError(result.error);
      return result;
    }
    this.known.delete(saveId);
    this.failed.delete(saveId);
    if (this.isActive(saveId)) {
      this.slot = undefined;
      this.setState({ activeSaveId: undefined, activeDisplayName: undefined, draft: false, revision: undefined, status: "idle", pendingWrites: 0, remoteRevision: undefined });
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
   * requires `onConflict: "replace"` plus the `expectedRevision` the reader confirmed, and is refused
   * for the active save or any save with writes pending (its running story and pending writes would
   * otherwise be invalidated silently). Import never touches the observable state, the active slot
   * or the revisions this manager knows, and the imported save is never bound to a running engine.
   */
  async importSave(
    text: string,
    options: { onConflict?: ImportConflictPolicy; expectedRevision?: number } = {},
  ): Promise<StorageResult<ImportOutcome>> {
    const checked = this.checkImport(text);
    if (!checked.ok) return checked;
    const { save, displayName } = checked.value;
    const policy = options.onConflict ?? "copy";
    const existing = await this.adapter.getSave(this.projectId, save.saveId);
    if (!existing.ok && existing.error.code !== "not-found") return existing;

    if (!existing.ok) {
      // Never resurrect a save this manager is deleting or has deleted.
      if (this.deleted.has(save.saveId)) return fail("conflict", "A save with this identity is being deleted; try again later.");
      const created = await this.adapter.createSave({ save, displayName, saveKind: "manual" });
      return created.ok ? ok({ stored: created.value, outcome: "created" }) : created;
    }
    if (policy === "cancel") return fail("cancelled", "Import cancelled; a save with this identity already exists.");
    if (policy === "replace") {
      if (options.expectedRevision === undefined) return fail("invalid", "Replacing requires the confirmed revision.");
      const busy = () => this.isActive(save.saveId) || (this.pending.get(save.saveId) ?? 0) > 0;
      const refusal = () => fail("conflict", "The save is active or has pending writes and cannot be replaced by an import.");
      if (busy()) return refusal();
      const replaced = await this.enqueue(save.saveId, async () => {
        if (busy()) return refusal();
        return this.adapter.updateSave(this.projectId, save.saveId, {
          expectedRevision: options.expectedRevision!,
          // createdAt is invariant for a save identity.
          save: { ...save, createdAt: existing.value.metadata.createdAt },
          saveKind: "manual",
        });
      });
      if (!replaced.ok) return replaced;
      // The replaced revision is deliberately not adopted: a later load re-reads it.
      this.known.delete(save.saveId);
      return ok({ stored: replaced.value, outcome: "replaced" as const });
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
    this.contextToken += 1;
    this.activeEngine = undefined;
    for (const entry of this.attached.values()) entry.off();
    this.attached.clear();
  }
}
