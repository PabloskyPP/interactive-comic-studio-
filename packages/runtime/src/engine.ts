import {
  SaveGameSchema,
  validateProject,
  type Action,
  type AnimationClip,
  type Camera,
  type Checkpoint,
  type Diagnostic,
  type Interaction,
  type PanelInstance,
  type Project,
  type SaveGame,
  type Scalar,
  type Scene,
  type Trigger,
} from "@ics/schema";
import { monotonicClock, type Clock } from "./clock.js";
import { evaluateCondition, resolveOperand, type EventFields } from "./condition.js";
import type {
  ActiveInteraction,
  CheckpointResult,
  EngineSnapshot,
  ExternalEvent,
  HistoryEntry,
  LayerOverride,
  RestoreResult,
  RuntimeCommand,
  RuntimeDiagnostic,
  RuntimeStatus,
  SendResult,
  SubmitInput,
} from "./types.js";

export type EngineOptions = {
  /** Monotonic clock; inject a FakeClock in tests. */
  clock?: Clock;
  /** Maximum scene.goto transitions executed within one processing chain. Default 32. */
  maxAutoTransitions?: number;
  /** Maximum timers/timeouts fired within one advance of time. Default 1000. */
  maxTimerFirings?: number;
};

export class ProjectValidationError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(`Project is invalid: ${diagnostics.filter((d) => d.severity === "error").length} error(s).`);
    this.name = "ProjectValidationError";
  }
}

type QueuedEvent = { generation: number } & (
  | { kind: "scene.enter" }
  | { kind: "advance" }
  | { kind: "interaction.result"; interactionId: string; fields: EventFields }
  | { kind: "timer.elapsed"; timerId: string }
  | { kind: "animation.finished"; clipId: string }
  | { kind: "audio.finished"; playbackId: string }
);

type EventBody = QueuedEvent extends infer E ? (E extends unknown ? Omit<E, "generation"> : never) : never;

type AnimationTarget = AnimationClip["tracks"][number]["target"];

type Completion =
  | { kind: "animation"; clipId: string; token: number }
  | { kind: "audio"; playbackId: string; token: number };

type Playback = { token: number; scope: "scene" | "story"; channel: string };

type Run = {
  runId: string;
  status: RuntimeStatus;
  sceneId: string | undefined;
  generation: number;
  seq: number;
  paused: boolean;
  accumulatedMs: number;
  resumedAt: number;
  variables: Record<string, Scalar>;
  instances: PanelInstance[];
  camera: Camera;
  layerOverrides: LayerOverride[];
  enabled: Map<string, ActiveInteraction>;
  consumedInteractions: Set<string>;
  consumedRules: Set<string>;
  history: HistoryEntry[];
  timers: Map<string, { deadlineMs: number; seq: number }>;
  animations: Map<string, { token: number; tracks: Map<string, AnimationTarget> }>;
  /** Valid completions received while paused, in arrival order. */
  deferred: Completion[];
  playback: Map<string, Playback>;
  diagnostics: RuntimeDiagnostic[];
  queue: QueuedEvent[];
  autoTransitions: number;
  pendingCheckpoint: boolean;
};

const ZERO_CAMERA: Camera = { x: 0, y: 0, zoom: 1, rotation: 0 };
const TRANSFORM_NUMERIC = ["x", "y", "width", "height", "rotation", "opacity"] as const;

const clone = <T>(value: T): T => structuredClone(value);

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/** JSON tuple: identifiers may contain any character, so separator-joined keys could collide. */
const targetKey = (target: AnimationTarget): string =>
  JSON.stringify(
    target.kind === "panel"
      ? ["panel", target.instanceId, target.property]
      : target.kind === "layer"
        ? ["layer", target.instanceId, target.layerId, target.property]
        : ["camera", target.property],
  );

function matches(trigger: Trigger, event: QueuedEvent): boolean {
  if (trigger.type !== event.kind) return false;
  switch (trigger.type) {
    case "interaction.result":
      return event.kind === "interaction.result" && event.interactionId === trigger.interactionId;
    case "timer.elapsed":
      return event.kind === "timer.elapsed" && event.timerId === trigger.timerId;
    case "animation.finished":
      return event.kind === "animation.finished" && event.clipId === trigger.clipId;
    case "audio.finished":
      return event.kind === "audio.finished" && event.playbackId === trigger.playbackId;
    default:
      return true;
  }
}

/** Validates the input and builds an engine over an immutable copy of the project. */
export function createEngine(input: unknown, options: EngineOptions = {}): NarrativeEngine {
  const result = validateProject(input);
  if (!result.valid || !result.project) throw new ProjectValidationError(result.diagnostics);
  return new NarrativeEngine(result.project, options);
}

let runCounter = 0;

export class NarrativeEngine {
  private readonly project: Project;
  private readonly clock: Clock;
  private readonly maxAutoTransitions: number;
  private readonly scenes: Map<string, Scene>;
  private readonly clips: Map<string, AnimationClip>;
  private readonly variableTypes: Map<string, string>;
  private run: Run;
  private revision = 0;
  private notifiedRevision = 0;
  private snapshotCache: { revision: number; activeMs: number; snapshot: EngineSnapshot } | undefined;
  private lastCheckpoint: Checkpoint | undefined;
  private commands: RuntimeCommand[] = [];
  private readonly stateListeners = new Set<(snapshot: EngineSnapshot) => void>();
  private readonly commandListeners = new Set<(command: RuntimeCommand) => void>();
  private processing = false;
  private busy = false;
  /** Public calls made from listeners; replayed in order by the pump loop. */
  private inbox: (() => void)[] = [];
  private readonly maxTimerFirings: number;

  /** Prefer {@link createEngine}; the project must already be validated. */
  constructor(project: Project, options: EngineOptions = {}) {
    this.project = deepFreeze(clone(project));
    this.clock = options.clock ?? monotonicClock;
    this.maxAutoTransitions = options.maxAutoTransitions ?? 32;
    this.maxTimerFirings = options.maxTimerFirings ?? 1000;
    this.scenes = new Map(this.project.scenes.map((scene) => [scene.id, scene]));
    this.clips = new Map(this.project.animations.map((clip) => [clip.id, clip]));
    this.variableTypes = new Map(this.project.variables.map((v) => [v.id, v.type]));
    this.run = this.freshRun();
  }

  // ---------------------------------------------------------------- public API

  /** Starts a brand-new, independent run at the entry scene. */
  start(): EngineSnapshot {
    if (this.busy) throw new Error("start() cannot be called from a listener.");
    this.leavePause();
    this.releaseAll();
    this.run = this.freshRun();
    this.lastCheckpoint = undefined;
    const run = this.run;
    run.status = "running";
    run.resumedAt = this.clock.now();
    for (const variable of this.project.variables) run.variables[variable.id] = variable.initial;
    this.enterScene(this.project.manifest.entrySceneId);
    this.revision += 1;
    this.pump();
    return this.getSnapshot();
  }

  getSnapshot(): EngineSnapshot {
    const activeMs = this.activeMs();
    const cached = this.snapshotCache;
    if (cached && cached.revision === this.revision && cached.activeMs === activeMs) return cached.snapshot;
    const snapshot = deepFreeze(this.buildSnapshot());
    this.snapshotCache = { revision: this.revision, activeMs, snapshot };
    return snapshot;
  }

  /** Called after each batch of changes with an immutable snapshot. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Receives typed commands for external adapters, in emission order, after each batch. */
  onCommand(listener: (command: RuntimeCommand) => void): () => void {
    this.commandListeners.add(listener);
    return () => this.commandListeners.delete(listener);
  }

  /**
   * Submits the result of a user interaction (click, key, text, choice).
   * Adapters MUST provide `sceneGeneration` and `activationToken` (taken from the snapshot) and,
   * for keyboard input, the physical `code`. Calls made from a listener are queued, not run inline.
   */
  submitInteraction(input: SubmitInput): SendResult {
    if (this.busy) return this.defer(() => void this.submitNow(input));
    return this.submitNow(input);
  }

  /** Runs the submission and always flushes what advanceTime() changed, even when the input is rejected. */
  private submitNow(input: SubmitInput): SendResult {
    try {
      return this.submitInner(input);
    } finally {
      this.pump();
    }
  }

  private submitInner(input: SubmitInput): SendResult {
    if (this.run.status !== "running") return { status: "ignored", reason: "not-running" };
    if (this.run.paused) return { status: "ignored", reason: "paused" };
    // Due timers may change the scene, so every guard is evaluated after they are resolved.
    this.advanceTime();
    const run = this.run;
    if (run.status !== "running") return { status: "ignored", reason: "not-running" };
    if (input.sceneGeneration !== undefined && input.sceneGeneration !== run.generation) {
      return { status: "ignored", reason: "stale-scene" };
    }
    const scene = this.scenes.get(run.sceneId ?? "");
    const interaction = scene?.interactions.find(({ id }) => id === input.interactionId);
    if (!interaction) return { status: "ignored", reason: "not-in-active-scene" };
    const active = run.enabled.get(interaction.id);
    if (!active) return { status: "ignored", reason: "not-enabled" };
    if (input.activationToken !== undefined && input.activationToken !== active.activationToken) {
      return { status: "ignored", reason: "stale-activation" };
    }

    const fields: EventFields = { outcome: "success" };
    switch (interaction.type) {
      case "key":
        if (input.code !== undefined && input.code !== interaction.code) {
          return { status: "rejected", reason: "wrong-key" };
        }
        break;
      case "text":
        if (typeof input.value !== "string") return { status: "rejected", reason: "invalid-value" };
        if ([...input.value].length > interaction.maxLength) return { status: "rejected", reason: "text-too-long" };
        fields.value = input.value;
        break;
      case "choice":
        if (typeof input.value !== "string" || !interaction.options.some(({ id }) => id === input.value)) {
          return { status: "rejected", reason: "invalid-option" };
        }
        fields.value = input.value;
        break;
      default:
        break;
    }
    fields.reactionMs = Math.max(0, this.activeMs() - active.enabledAtMs);
    this.resolveInteraction(interaction.id, fields);
    this.pump();
    return { status: "accepted" };
  }

  /**
   * Sends an explicit advance or an externally produced completion event. Order of effects: due
   * timers first, then the event (whose guards are checked afterwards). While paused, valid
   * completions are deferred and processed on resume; `advance` is ignored.
   */
  send(event: ExternalEvent): SendResult {
    if (this.busy) return this.defer(() => void this.sendNow(event));
    return this.sendNow(event);
  }

  private sendNow(event: ExternalEvent): SendResult {
    try {
      return this.sendInner(event);
    } finally {
      this.pump();
    }
  }

  private sendInner(event: ExternalEvent): SendResult {
    if (this.run.status !== "running") return { status: "ignored", reason: "not-running" };
    this.advanceTime();
    const run = this.run;
    if (run.status !== "running") return { status: "ignored", reason: "not-running" };
    if (event.type === "advance") {
      if (run.paused) return { status: "ignored", reason: "paused" };
      if (event.sceneGeneration !== undefined && event.sceneGeneration !== run.generation) {
        return { status: "ignored", reason: "stale-scene" };
      }
      this.enqueue({ kind: "advance" });
    } else {
      const completion: Completion =
        event.type === "animation.finished"
          ? { kind: "animation", clipId: event.clipId, token: event.token }
          : { kind: "audio", playbackId: event.playbackId, token: event.token };
      if (!this.completionValid(completion)) {
        return { status: "ignored", reason: completion.kind === "animation" ? "unknown-animation" : "unknown-playback" };
      }
      if (run.paused) {
        const same = (c: Completion): boolean =>
          c.kind === completion.kind &&
          c.token === completion.token &&
          (c.kind === "animation" ? c.clipId : c.playbackId) ===
            (completion.kind === "animation" ? completion.clipId : completion.playbackId);
        if (run.deferred.some(same)) return { status: "ignored", reason: "duplicate-completion" };
        run.deferred.push(completion);
        return { status: "deferred", reason: "paused" };
      }
      this.applyCompletion(completion);
    }
    this.revision += 1;
    this.pump();
    return { status: "accepted" };
  }

  private completionValid(completion: Completion): boolean {
    const run = this.run;
    return completion.kind === "animation"
      ? run.animations.get(completion.clipId)?.token === completion.token
      : run.playback.get(completion.playbackId)?.token === completion.token;
  }

  /** Consumes a validated completion and queues its event. */
  private applyCompletion(completion: Completion): void {
    const run = this.run;
    if (completion.kind === "animation") {
      this.applyFinalValues(completion.clipId);
      run.animations.delete(completion.clipId);
      this.enqueue({ kind: "animation.finished", clipId: completion.clipId });
    } else {
      run.playback.delete(completion.playbackId);
      this.enqueue({ kind: "audio.finished", playbackId: completion.playbackId });
    }
  }

  /** Resolves due timers and key timeouts against the logical clock. Call from the host loop. */
  tick(): void {
    if (this.busy) {
      this.defer(() => this.tickNow());
      return;
    }
    this.tickNow();
  }

  private tickNow(): void {
    this.advanceTime();
    this.pump();
  }

  /** Freezes the logical clock and all narrative mutation; adapters receive `runtime.paused`. */
  pause(): void {
    if (this.busy) {
      this.defer(() => this.pauseNow());
      return;
    }
    this.pauseNow();
  }

  private pauseNow(): void {
    const run = this.run;
    if (run.status !== "running" || run.paused) return;
    this.advanceTime();
    if (this.run.status !== "running") {
      this.pump();
      return;
    }
    run.accumulatedMs = this.activeMs();
    run.paused = true;
    this.emit({ type: "runtime.paused" });
    this.revision += 1;
    this.pump();
  }

  /** Resumes the clock, then processes deferred completions in arrival order, re-validating tokens. */
  resume(): void {
    if (this.busy) {
      this.defer(() => this.resumeNow());
      return;
    }
    this.resumeNow();
  }

  private resumeNow(): void {
    const run = this.run;
    if (run.status !== "running" || !run.paused) return;
    run.resumedAt = this.clock.now();
    run.paused = false;
    this.emit({ type: "runtime.resumed" });
    const deferred = run.deferred.splice(0);
    for (const completion of deferred) {
      if (this.run !== run || run.status !== "running") break;
      if (!this.completionValid(completion)) continue;
      this.applyCompletion(completion);
      this.drain();
    }
    this.revision += 1;
    this.pump();
  }

  private defer(op: () => void): SendResult {
    this.inbox.push(op);
    return { status: "deferred", reason: "reentrant" };
  }

  private leavePause(): void {
    if (this.run.paused) this.emit({ type: "runtime.resumed" });
  }

  /** Creates a checkpoint, or explains why the state is not stable. */
  createCheckpoint(): CheckpointResult {
    if (this.busy) return { ok: false, reason: "unstable: called from a listener" };
    this.tick();
    return this.buildCheckpoint();
  }

  getLastCheckpoint(): Checkpoint | undefined {
    return this.lastCheckpoint ? clone(this.lastCheckpoint) : undefined;
  }

  /** Wraps a checkpoint in a SaveGame. Timestamps and IDs are supplied by the caller (no hidden clock). */
  createSaveGame(checkpoint: Checkpoint, meta: { saveId: string; createdAt: string; updatedAt?: string }): SaveGame {
    return {
      saveSchemaVersion: "0.1.0",
      saveId: meta.saveId,
      projectId: this.project.manifest.projectId,
      contentVersion: this.project.manifest.contentVersion,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt ?? meta.createdAt,
      checkpoint: clone(checkpoint),
    };
  }

  /** Restores a save without re-running scene.enter or any other effect. */
  restoreSaveGame(input: unknown): RestoreResult {
    if (this.busy) return { ok: false, reason: "reentrant", details: ["restoreSaveGame() cannot be called from a listener."] };
    const parsed = SaveGameSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, reason: "invalid-save", details: parsed.error.issues.map((i) => i.message) };
    }
    const save = parsed.data;
    const manifest = this.project.manifest;
    if (save.projectId !== manifest.projectId) {
      return { ok: false, reason: "incompatible-project", details: [`Save belongs to "${save.projectId}".`] };
    }
    if (save.contentVersion !== manifest.contentVersion) {
      return {
        ok: false,
        reason: "incompatible-version",
        details: [`Save is for content ${save.contentVersion}; project is ${manifest.contentVersion}.`],
      };
    }
    const problems = this.checkpointProblems(save.checkpoint);
    if (problems.length > 0) return { ok: false, reason: "invalid-checkpoint", details: problems };
    this.applyCheckpoint(save.checkpoint);
    return { ok: true };
  }

  // ---------------------------------------------------------------- run state

  private freshRun(): Run {
    runCounter += 1;
    return {
      runId: `run-${runCounter}`,
      status: "idle",
      sceneId: undefined,
      generation: this.run?.generation ?? 0,
      seq: this.run?.seq ?? 0,
      paused: false,
      accumulatedMs: 0,
      resumedAt: 0,
      variables: {},
      instances: [],
      camera: { ...ZERO_CAMERA },
      layerOverrides: [],
      enabled: new Map(),
      consumedInteractions: new Set(),
      consumedRules: new Set(),
      history: [],
      timers: new Map(),
      animations: new Map(),
      deferred: [],
      playback: new Map(),
      diagnostics: [],
      queue: [],
      autoTransitions: 0,
      pendingCheckpoint: false,
    };
  }

  private activeMs(): number {
    const run = this.run;
    if (run.status !== "running" || run.paused) return run.accumulatedMs;
    return run.accumulatedMs + Math.max(0, this.clock.now() - run.resumedAt);
  }

  private nextSeq(): number {
    this.run.seq += 1;
    return this.run.seq;
  }

  private diag(severity: "error" | "warning", code: string, message: string, ruleId?: string): void {
    const run = this.run;
    run.diagnostics.push({
      severity,
      code,
      message,
      ...(run.sceneId ? { sceneId: run.sceneId } : {}),
      ...(ruleId ? { ruleId } : {}),
    });
  }

  private emit(command: RuntimeCommand): void {
    this.commands.push(deepFreeze(command));
  }

  private enqueue(event: EventBody): void {
    this.run.queue.push({ ...event, generation: this.run.generation } as QueuedEvent);
  }

  // ---------------------------------------------------------------- scenes

  private enterScene(sceneId: string): void {
    const run = this.run;
    const scene = this.scenes.get(sceneId);
    if (!scene) {
      this.fault("scene.missing", `Scene "${sceneId}" does not exist.`);
      return;
    }
    run.generation += 1;
    run.sceneId = sceneId;
    run.instances = clone(scene.instances);
    run.camera = { ...scene.camera };
    run.layerOverrides = [];
    run.enabled.clear();
    run.consumedInteractions.clear();
    run.consumedRules.clear();
    for (const interaction of scene.interactions) if (interaction.initiallyEnabled) this.activate(interaction);
    this.enqueue({ kind: "scene.enter" });
    this.emit({ type: "scene.entered", sceneId, generation: run.generation });
  }

  /** Cancels everything owned by the current scene generation (or by the whole story). */
  private releaseScene(includeStory: boolean): void {
    const run = this.run;
    run.timers.clear();
    for (const [clipId, { token }] of run.animations) this.emit({ type: "animation.cancel", clipId, token });
    run.animations.clear();
    run.deferred.length = 0;
    for (const [playbackId, playback] of run.playback) {
      if (includeStory || playback.scope === "scene") {
        this.emit({ type: "audio.stop", playbackId, token: playback.token });
        run.playback.delete(playbackId);
      }
    }
    run.enabled.clear();
    run.queue.length = 0;
    run.pendingCheckpoint = false;
  }

  private releaseAll(): void {
    this.releaseScene(true);
  }

  private fault(code: string, message: string): void {
    this.diag("error", code, message);
    this.releaseAll();
    this.finish("faulted");
  }

  /** Terminal states freeze the active clock. */
  private finish(status: "ended" | "faulted"): void {
    const run = this.run;
    run.accumulatedMs = this.activeMs();
    run.status = status;
  }

  // ---------------------------------------------------------------- interactions

  private activate(interaction: Interaction): void {
    const run = this.run;
    if (run.enabled.has(interaction.id)) return;
    run.consumedInteractions.delete(interaction.id);
    const now = this.activeMs();
    run.enabled.set(interaction.id, {
      interactionId: interaction.id,
      activationToken: this.nextSeq(),
      enabledAtMs: now,
      ...(interaction.type === "key" && interaction.timeoutMs !== undefined
        ? { deadlineMs: now + interaction.timeoutMs }
        : {}),
    });
  }

  /** Consumes the activation, records history and queues the result event. */
  private resolveInteraction(interactionId: string, fields: EventFields): void {
    const run = this.run;
    run.enabled.delete(interactionId);
    run.consumedInteractions.add(interactionId);
    run.history.push({
      sceneId: run.sceneId ?? "",
      interactionId,
      outcome: fields.outcome === "timeout" ? "timeout" : "success",
      ...(fields.value !== undefined ? { value: fields.value } : {}),
      ...(fields.reactionMs !== undefined ? { reactionMs: fields.reactionMs } : {}),
    });
    this.enqueue({ kind: "interaction.result", interactionId, fields });
    this.revision += 1;
  }

  /**
   * Fires timers (deadline reached) and key timeouts (deadline strictly exceeded) in deadline
   * order, fully processing each before looking at the next so that cancellations are honoured.
   * A press exactly at the deadline is therefore still accepted.
   */
  private advanceTime(): void {
    let firings = 0;
    for (;;) {
      const run = this.run;
      if (run.status !== "running" || run.paused) return;
      const now = this.activeMs();
      const due: { deadline: number; seq: number; fire: () => void }[] = [];
      const consider = (deadline: number, seq: number, fire: () => void): void => {
        due.push({ deadline, seq, fire });
      };
      for (const [timerId, timer] of run.timers) {
        if (timer.deadlineMs <= now) {
          consider(timer.deadlineMs, timer.seq, () => {
            run.timers.delete(timerId);
            this.enqueue({ kind: "timer.elapsed", timerId });
          });
        }
      }
      for (const active of run.enabled.values()) {
        if (active.deadlineMs !== undefined && active.deadlineMs < now) {
          consider(active.deadlineMs, active.activationToken, () =>
            this.resolveInteraction(active.interactionId, { outcome: "timeout" }),
          );
        }
      }
      due.sort((a, b) => a.deadline - b.deadline || a.seq - b.seq);
      const first = due[0];
      if (!first) return;
      firings += 1;
      if (firings > this.maxTimerFirings) {
        this.fault("timer.limit", `More than ${this.maxTimerFirings} timer firings in one advance of time.`);
        return;
      }
      first.fire();
      this.revision += 1;
      this.drain();
    }
  }

  // ---------------------------------------------------------------- event processing

  private pump(): void {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        this.drain();
        const commands = this.commands.splice(0);
        const changed = this.revision !== this.notifiedRevision;
        if (commands.length === 0 && !changed && this.run.queue.length === 0 && this.inbox.length === 0) break;
        this.notifiedRevision = this.revision;
        if (changed) {
          const snapshot = this.getSnapshot();
          for (const listener of [...this.stateListeners]) this.safely(() => listener(snapshot));
        }
        for (const command of commands) {
          for (const listener of [...this.commandListeners]) this.safely(() => listener(command));
        }
        const op = this.inbox.shift();
        if (op) op();
      }
    } finally {
      this.busy = false;
    }
  }

  private safely(fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.diag("warning", "listener.error", `A listener threw: ${String(error)}`);
    }
  }

  private drain(): void {
    if (this.processing) return;
    this.processing = true;
    const run = this.run;
    run.autoTransitions = 0;
    try {
      while (run.queue.length > 0 && run.status === "running") {
        const event = run.queue.shift()!;
        if (event.generation !== run.generation) continue;
        this.processEvent(event);
        this.revision += 1;
      }
    } finally {
      this.processing = false;
    }
    if (run.status !== "running") run.queue.length = 0;
    this.confirmCheckpoint();
  }

  private processEvent(event: QueuedEvent): void {
    const run = this.run;
    const scene = this.scenes.get(run.sceneId ?? "");
    if (!scene) return;
    const fields: EventFields = event.kind === "interaction.result" ? event.fields : {};
    for (const rule of scene.rules) {
      if (!matches(rule.trigger, event)) continue;
      if (rule.once && run.consumedRules.has(rule.id)) continue;
      let branch: Action[];
      if (!rule.when) {
        branch = rule.actions;
      } else {
        const evaluation = evaluateCondition(rule.when, run.variables, fields);
        if (evaluation.ok) {
          branch = evaluation.value ? rule.actions : (rule.otherwise ?? []);
        } else if (evaluation.code === "condition.missing-event-field") {
          this.diag("warning", evaluation.code, evaluation.message, rule.id);
          branch = rule.otherwise ?? [];
        } else {
          this.diag("error", evaluation.code, evaluation.message, rule.id);
          continue;
        }
      }
      if (branch.length === 0) continue;
      if (rule.once) run.consumedRules.add(rule.id);
      const generation = run.generation;
      for (const action of branch) {
        const terminal = this.execute(action, fields, rule.id);
        if (terminal) break;
      }
      if (run.generation !== generation || run.status !== "running") return;
    }
  }

  /** Returns true when the action was terminal (remaining actions and rules are discarded). */
  private execute(action: Action, fields: EventFields, ruleId: string): boolean {
    const run = this.run;
    switch (action.type) {
      case "variable.set": {
        const resolved = resolveOperand(action.value, run.variables, fields);
        if (!resolved.ok) {
          this.diag("error", `runtime.${resolved.code}`, resolved.message, ruleId);
        } else if (typeof resolved.value !== this.variableTypes.get(action.variableId)) {
          this.diag("error", "runtime.type-mismatch", `Cannot assign ${typeof resolved.value} to "${action.variableId}".`, ruleId);
        } else {
          run.variables[action.variableId] = resolved.value;
        }
        return false;
      }
      case "variable.add": {
        const current = run.variables[action.variableId];
        if (typeof current !== "number") {
          this.diag("error", "runtime.type-mismatch", `variable.add requires number variable "${action.variableId}".`, ruleId);
        } else {
          run.variables[action.variableId] = current + action.amount;
        }
        return false;
      }
      case "panel.patch": {
        const instance = run.instances.find(({ id }) => id === action.instanceId);
        if (!instance) return false;
        const transform = instance.transform as Record<string, unknown>;
        for (const [key, value] of Object.entries(action.patch)) {
          if (value === undefined) continue;
          transform[key] = value;
          if ((TRANSFORM_NUMERIC as readonly string[]).includes(key)) {
            this.cancelTracks([targetKey({ kind: "panel", instanceId: action.instanceId, property: key as "x" })]);
          }
        }
        return false;
      }
      case "layer.patch": {
        const override = this.overrideFor(action.instanceId, action.layerId);
        if (action.patch.opacity !== undefined) {
          override.opacity = action.patch.opacity;
          this.cancelTracks([targetKey({ kind: "layer", instanceId: action.instanceId, layerId: action.layerId, property: "opacity" })]);
        }
        if (action.patch.visible !== undefined) override.visible = action.patch.visible;
        return false;
      }
      case "camera.set":
        run.camera = { ...action.camera };
        this.cancelTracks((["x", "y", "zoom", "rotation"] as const).map((property) => targetKey({ kind: "camera", property })));
        return false;
      case "animation.play": {
        const clip = this.clips.get(action.clipId);
        if (!clip) return false;
        const tracks = new Map(clip.tracks.map(({ target }) => [targetKey(target), target] as const));
        this.cancelTracks([...tracks.keys()]);
        const previous = run.animations.get(clip.id);
        if (previous) this.emit({ type: "animation.cancel", clipId: clip.id, token: previous.token });
        const token = this.nextSeq();
        run.animations.set(clip.id, { token, tracks });
        this.emit({ type: "animation.play", clipId: clip.id, token, generation: run.generation, atMs: this.activeMs() });
        return false;
      }
      case "audio.play": {
        const previous = run.playback.get(action.playbackId);
        if (previous) this.emit({ type: "audio.stop", playbackId: action.playbackId, token: previous.token });
        const token = this.nextSeq();
        run.playback.set(action.playbackId, { token, scope: action.scope, channel: action.channel });
        this.emit({
          type: "audio.play",
          assetId: action.assetId,
          playbackId: action.playbackId,
          token,
          channel: action.channel,
          loop: action.loop,
          scope: action.scope,
          volume: action.volume,
        });
        return false;
      }
      case "audio.stop": {
        const playback = run.playback.get(action.playbackId);
        if (playback) {
          run.playback.delete(action.playbackId);
          this.emit({ type: "audio.stop", playbackId: action.playbackId, token: playback.token });
        }
        return false;
      }
      case "interaction.enable": {
        const interaction = this.scenes.get(run.sceneId ?? "")?.interactions.find(({ id }) => id === action.interactionId);
        if (interaction) this.activate(interaction);
        return false;
      }
      case "interaction.disable":
        run.enabled.delete(action.interactionId);
        return false;
      case "timer.start":
        run.timers.set(action.timerId, { deadlineMs: this.activeMs() + action.durationMs, seq: this.nextSeq() });
        return false;
      case "timer.cancel":
        run.timers.delete(action.timerId);
        return false;
      case "scene.goto":
        run.autoTransitions += 1;
        if (run.autoTransitions > this.maxAutoTransitions) {
          this.fault("transition.limit", `More than ${this.maxAutoTransitions} automatic transitions in one chain.`);
          return true;
        }
        this.releaseScene(false);
        this.enterScene(action.sceneId);
        return true;
      case "story.end":
        this.releaseAll();
        this.finish("ended");
        this.emit({ type: "story.ended" });
        return true;
      case "checkpoint.save":
        run.pendingCheckpoint = true;
        return false;
    }
  }

  private overrideFor(instanceId: string, layerId: string): LayerOverride {
    const run = this.run;
    let override = run.layerOverrides.find((o) => o.instanceId === instanceId && o.layerId === layerId);
    if (!override) {
      override = { instanceId, layerId };
      run.layerOverrides.push(override);
    }
    return override;
  }

  /**
   * A direct write (or a newer clip) takes over properties. A clip losing only some tracks gets an
   * `animation.cancelTracks` command; a clip losing all of them is cancelled with `animation.cancel`.
   */
  private cancelTracks(keys: string[]): void {
    for (const [clipId, animation] of this.run.animations) {
      const removed: AnimationTarget[] = [];
      for (const key of keys) {
        const target = animation.tracks.get(key);
        if (target) {
          animation.tracks.delete(key);
          removed.push(target);
        }
      }
      if (removed.length === 0) continue;
      if (animation.tracks.size === 0) {
        this.run.animations.delete(clipId);
        this.emit({ type: "animation.cancel", clipId, token: animation.token });
      } else {
        this.emit({ type: "animation.cancelTracks", clipId, token: animation.token, targets: removed });
      }
    }
  }

  /** Applies final values only to the tracks the playback still owns. */
  private applyFinalValues(clipId: string): void {
    const run = this.run;
    const clip = this.clips.get(clipId);
    const owned = run.animations.get(clipId);
    if (!clip || !owned) return;
    for (const track of clip.tracks) {
      if (!owned.tracks.has(targetKey(track.target))) continue;
      const last = track.keyframes.at(-1);
      if (!last) continue;
      const { target } = track;
      if (target.kind === "panel") {
        const instance = run.instances.find(({ id }) => id === target.instanceId);
        if (instance) instance.transform[target.property] = last.value;
      } else if (target.kind === "layer") {
        this.overrideFor(target.instanceId, target.layerId).opacity = last.value;
      } else {
        run.camera[target.property] = last.value;
      }
    }
  }

  // ---------------------------------------------------------------- checkpoints

  private instability(): string | undefined {
    const run = this.run;
    if (run.status !== "running") return `engine is ${run.status}`;
    if (this.processing || run.queue.length > 0) return "events are pending";
    if (run.deferred.length > 0) return "deferred completions are pending";
    if (run.timers.size > 0) return "timers are pending";
    if (run.animations.size > 0) return "animations are pending";
    for (const active of run.enabled.values()) {
      if (active.deadlineMs !== undefined) return `interaction "${active.interactionId}" has a pending deadline`;
    }
    for (const playback of run.playback.values()) if (playback.channel === "voice") return "voice playback is pending";
    return undefined;
  }

  private buildCheckpoint(): CheckpointResult {
    const reason = this.instability();
    if (reason) return { ok: false, reason: `unstable: ${reason}` };
    const run = this.run;
    return {
      ok: true,
      checkpoint: {
        sceneId: run.sceneId ?? "",
        variables: { ...run.variables },
        instances: clone(run.instances),
        camera: { ...run.camera },
        layerOverrides: clone(run.layerOverrides),
        consumedRuleIds: [...run.consumedRules],
        enabledInteractionIds: [...run.enabled.keys()],
        history: clone(run.history),
        activePlayMs: this.activeMs(),
      },
    };
  }

  /** Commits a checkpoint.save requested during the last processing transaction. */
  private confirmCheckpoint(): void {
    const run = this.run;
    if (!run.pendingCheckpoint) return;
    run.pendingCheckpoint = false;
    if (run.status !== "running") return;
    const result = this.buildCheckpoint();
    if (result.ok) {
      this.lastCheckpoint = result.checkpoint;
      this.emit({ type: "checkpoint.created", checkpoint: clone(result.checkpoint) });
    } else {
      this.diag("warning", "checkpoint.unstable", `checkpoint.save skipped, ${result.reason}.`);
    }
    this.revision += 1;
  }

  private checkpointProblems(checkpoint: Checkpoint): string[] {
    const problems: string[] = [];
    const scene = this.scenes.get(checkpoint.sceneId);
    if (!scene) return [`Scene "${checkpoint.sceneId}" does not exist.`];
    for (const [id, type] of this.variableTypes) {
      const value = checkpoint.variables[id];
      if (value === undefined) problems.push(`Variable "${id}" is missing.`);
      else if (typeof value !== type) problems.push(`Variable "${id}" must be ${type}.`);
    }
    for (const id of Object.keys(checkpoint.variables)) {
      if (!this.variableTypes.has(id)) problems.push(`Unknown variable "${id}".`);
    }

    // Instances must match the scene definition one to one (state may differ, identity may not).
    const defined = new Map(scene.instances.map((instance) => [instance.id, instance]));
    const seenInstances = new Set<string>();
    for (const instance of checkpoint.instances) {
      if (seenInstances.has(instance.id)) {
        problems.push(`Instance "${instance.id}" is duplicated.`);
        continue;
      }
      seenInstances.add(instance.id);
      const definition = defined.get(instance.id);
      if (!definition) problems.push(`Instance "${instance.id}" is not in scene "${scene.id}".`);
      else if (definition.panelId !== instance.panelId) {
        problems.push(`Instance "${instance.id}" must use panel "${definition.panelId}", not "${instance.panelId}".`);
      }
    }
    for (const id of defined.keys()) if (!seenInstances.has(id)) problems.push(`Instance "${id}" is missing.`);

    const seenOverrides = new Set<string>();
    for (const override of checkpoint.layerOverrides) {
      const key = `${override.instanceId}\u0000${override.layerId}`;
      if (seenOverrides.has(key)) problems.push(`Layer override "${override.instanceId}/${override.layerId}" is duplicated.`);
      seenOverrides.add(key);
      const definition = defined.get(override.instanceId);
      if (!definition) {
        problems.push(`Layer override targets unknown instance "${override.instanceId}".`);
        continue;
      }
      const panel = this.project.panels.find(({ id }) => id === definition.panelId);
      if (!panel?.layers.some(({ id }) => id === override.layerId)) {
        problems.push(`Layer "${override.layerId}" does not exist in panel "${definition.panelId}".`);
      }
    }

    const seenEnabled = new Set<string>();
    for (const id of checkpoint.enabledInteractionIds) {
      if (seenEnabled.has(id)) problems.push(`Interaction "${id}" is enabled twice.`);
      seenEnabled.add(id);
      const interaction = scene.interactions.find((i) => i.id === id);
      if (!interaction) problems.push(`Interaction "${id}" is not in scene "${scene.id}".`);
      else if (interaction.type === "key" && interaction.timeoutMs !== undefined) {
        problems.push(`Timed interaction "${id}" cannot be enabled in a stable checkpoint.`);
      }
    }

    const seenRules = new Set<string>();
    for (const id of checkpoint.consumedRuleIds) {
      if (seenRules.has(id)) problems.push(`Rule "${id}" is consumed twice.`);
      seenRules.add(id);
      const rule = scene.rules.find((r) => r.id === id);
      if (!rule) problems.push(`Rule "${id}" is not in scene "${scene.id}".`);
      else if (!rule.once) problems.push(`Rule "${id}" is not a once rule and cannot be consumed.`);
    }

    checkpoint.history.forEach((entry, index) => {
      const label = `History entry ${index} ("${entry.sceneId}/${entry.interactionId}")`;
      const interaction = this.scenes.get(entry.sceneId)?.interactions.find(({ id }) => id === entry.interactionId);
      if (!this.scenes.has(entry.sceneId)) return void problems.push(`${label} refers to an unknown scene.`);
      if (!interaction) return void problems.push(`${label} refers to an unknown interaction.`);
      if (entry.outcome === "timeout") {
        if (interaction.type !== "key" || interaction.timeoutMs === undefined) problems.push(`${label} cannot time out.`);
        if (entry.value !== undefined || entry.reactionMs !== undefined) problems.push(`${label} carries data on a timeout.`);
        return;
      }
      switch (interaction.type) {
        case "text":
          if (typeof entry.value !== "string" || [...entry.value].length > interaction.maxLength) {
            problems.push(`${label} needs a text value within the limit.`);
          }
          break;
        case "choice":
          if (typeof entry.value !== "string" || !interaction.options.some(({ id }) => id === entry.value)) {
            problems.push(`${label} needs a valid option.`);
          }
          break;
        default:
          if (entry.value !== undefined) problems.push(`${label} must not carry a value.`);
      }
    });
    return problems;
  }

  private applyCheckpoint(checkpoint: Checkpoint): void {
    this.leavePause();
    this.releaseAll();
    const old = this.run;
    const run = this.freshRun();
    this.run = run;
    run.runId = old.runId;
    run.generation = old.generation + 1;
    run.seq = old.seq;
    run.status = "running";
    run.sceneId = checkpoint.sceneId;
    run.accumulatedMs = checkpoint.activePlayMs;
    run.resumedAt = this.clock.now();
    run.variables = { ...checkpoint.variables };
    run.instances = clone(checkpoint.instances);
    run.camera = { ...checkpoint.camera };
    run.layerOverrides = clone(checkpoint.layerOverrides);
    run.consumedRules = new Set(checkpoint.consumedRuleIds);
    run.history = clone(checkpoint.history);
    const scene = this.scenes.get(checkpoint.sceneId);
    for (const id of checkpoint.enabledInteractionIds) {
      const interaction = scene?.interactions.find((i) => i.id === id);
      if (interaction) this.activate(interaction);
    }
    this.lastCheckpoint = clone(checkpoint);
    this.emit({ type: "scene.restored", sceneId: checkpoint.sceneId, generation: run.generation });
    this.revision += 1;
    this.pump();
  }

  // ---------------------------------------------------------------- snapshot

  private buildSnapshot(): EngineSnapshot {
    const run = this.run;
    return {
      runId: run.runId,
      status: run.status,
      sceneId: run.sceneId,
      sceneGeneration: run.generation,
      paused: run.paused,
      activePlayMs: this.activeMs(),
      variables: { ...run.variables },
      instances: clone(run.instances),
      camera: { ...run.camera },
      layerOverrides: clone(run.layerOverrides),
      enabledInteractions: [...run.enabled.values()].map((a) => ({ ...a })),
      consumedInteractionIds: [...run.consumedInteractions],
      consumedRuleIds: [...run.consumedRules],
      history: clone(run.history),
      pendingTimers: [...run.timers].map(([timerId, t]) => ({ timerId, deadlineMs: t.deadlineMs })),
      activeAnimations: [...run.animations].map(([clipId, a]) => ({ clipId, token: a.token })),
      activePlayback: [...run.playback].map(([playbackId, p]) => ({ playbackId, ...p })),
      diagnostics: clone(run.diagnostics),
      stable: this.instability() === undefined,
    };
  }
}
