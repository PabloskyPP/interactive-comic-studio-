import type { EngineSnapshot, NarrativeEngine, RuntimeCommand, SendResult } from "@ics/runtime";
import { browserScheduler, startFrameLoop, type FrameScheduler } from "@ics/interactions";
import type { AnimatedValue, AnimationClip, AnimationDiagnostic, AnimationTarget } from "../types.js";
import { projectVisualSnapshot } from "../projection/visual-snapshot.js";
import { evaluateClip } from "./clip-evaluator.js";
import { trackKey } from "./track-evaluator.js";

/** What the renderer and the interaction layer consume, published atomically. */
export type AnimationView = {
  /** Last published engine snapshot: immutable, the only source of narrative identity. */
  narrative: EngineSnapshot;
  /** `narrative` with the interpolated values applied. The same reference when nothing is animated. */
  visual: EngineSnapshot;
  values: readonly AnimatedValue[];
};

export type PlaybackInfo = {
  clipId: string;
  token: number;
  runId: string;
  sceneGeneration: number;
  startMs: number;
  durationMs: number;
  elapsedMs: number;
  ownedTracks: string[];
  /** `animation.finished` was sent and the runtime has not consolidated it yet. */
  finishing: boolean;
};

export type AnimationControllerOptions = {
  scheduler?: FrameScheduler;
};

export type AnimationController = {
  readonly engine: NarrativeEngine;
  getView(): AnimationView;
  subscribe(listener: () => void): () => void;
  getPlaybacks(): PlaybackInfo[];
  /** Playbacks that were already active when the adapter was attached: not projected, not finished. */
  getUnmanaged(): { clipId: string; token: number }[];
  getDiagnostics(): AnimationDiagnostic[];
  /** One coordinated frame: `engine.tick()` and then {@link AnimationController.update}. */
  frame(): void;
  /** Reconciles, notifies due completions, and publishes. Does not tick the engine. */
  update(): void;
  /** Starts the single frame loop of this run. Idempotent. */
  start(): void;
  stop(): void;
  /** Stops the loop and removes subscriptions. Never reports completions to the engine. */
  dispose(): void;
};

type Playback = {
  clip: AnimationClip;
  clipId: string;
  token: number;
  runId: string;
  generation: number;
  order: number;
  startMs: number;
  durationMs: number;
  owned: Map<string, AnimationTarget>;
  finishSent: boolean;
};

const playbackKey = (clipId: string, token: number): string => JSON.stringify([clipId, token]);

/**
 * Animation adapter of one engine. Reflects the runtime's `animation.*` commands (the runtime stays
 * the authority on track ownership), evaluates the clips against `activePlayMs` and reports
 * completions with `animation.finished`. Install it BEFORE `engine.start()`; see docs/09.
 *
 * Frame order (`frame()`): 1. `engine.tick()` (due timers/key deadlines; their commands register
 * playbacks); 2. read the snapshot and reconcile playbacks with it; 3. report due completions one
 * at a time, ordered by logical finish instant then start order, re-reading the snapshot before each;
 * 4. evaluate the remaining playbacks and publish the view.
 */
export function createAnimationController(
  engine: NarrativeEngine,
  project: { animations: AnimationClip[] },
  options: AnimationControllerOptions = {},
): AnimationController {
  const clips = new Map(project.animations.map((clip) => [clip.id, clip]));
  const playbacks = new Map<string, Playback>();
  const listeners = new Set<() => void>();
  const diagnostics: AnimationDiagnostic[] = [];
  const initial = engine.getSnapshot();
  let runId = initial.runId;
  let unmanaged = initial.activeAnimations.map(({ clipId, token }) => ({ clipId, token }));
  let order = 0;
  let disposed = false;
  let stateVersion = 1;
  let publishedVersion = 0;
  let stopLoop: (() => void) | undefined;
  let view: AnimationView = { narrative: initial, visual: initial, values: [] };

  const isActive = (snapshot: EngineSnapshot, playback: Playback): boolean =>
    snapshot.activeAnimations.some((a) => a.clipId === playback.clipId && a.token === playback.token);

  const reportDiagnostic = (diagnostic: AnimationDiagnostic): void => {
    if (!diagnostics.some((d) => d.code === diagnostic.code && d.key === diagnostic.key && d.message === diagnostic.message)) {
      diagnostics.push(diagnostic);
    }
  };

  const ensureRun = (snapshot: EngineSnapshot): void => {
    if (snapshot.runId === runId) return;
    runId = snapshot.runId;
    playbacks.clear();
    unmanaged = [];
  };

  const reconcile = (snapshot: EngineSnapshot): void => {
    ensureRun(snapshot);
    if (snapshot.status !== "running") {
      playbacks.clear();
      unmanaged = [];
      return;
    }
    for (const [key, playback] of playbacks) {
      if (playback.generation !== snapshot.sceneGeneration || !isActive(snapshot, playback)) playbacks.delete(key);
    }
    unmanaged = unmanaged.filter((u) => snapshot.activeAnimations.some((a) => a.clipId === u.clipId && a.token === u.token));
  };

  const onCommand = (command: RuntimeCommand): void => {
    if (disposed) return;
    const snapshot = engine.getSnapshot();
    ensureRun(snapshot);
    switch (command.type) {
      case "scene.entered":
      case "scene.restored":
      case "story.ended":
        playbacks.clear();
        unmanaged = [];
        return;
      case "animation.play": {
        if (command.generation !== snapshot.sceneGeneration) return;
        if (!snapshot.activeAnimations.some((a) => a.clipId === command.clipId && a.token === command.token)) return;
        const clip = clips.get(command.clipId);
        if (!clip || clip.sceneId !== snapshot.sceneId) return;
        for (const [key, playback] of playbacks) if (playback.clipId === clip.id) playbacks.delete(key);
        order += 1;
        playbacks.set(playbackKey(clip.id, command.token), {
          clip,
          clipId: clip.id,
          token: command.token,
          runId: snapshot.runId,
          generation: command.generation,
          order,
          startMs: command.atMs,
          durationMs: clip.durationMs,
          owned: new Map(clip.tracks.map(({ target }) => [trackKey(target), target] as const)),
          finishSent: false,
        });
        return;
      }
      case "animation.cancel":
        playbacks.delete(playbackKey(command.clipId, command.token));
        return;
      case "animation.cancelTracks": {
        const key = playbackKey(command.clipId, command.token);
        const playback = playbacks.get(key);
        if (!playback) return;
        for (const target of command.targets) playback.owned.delete(trackKey(target));
        if (playback.owned.size === 0) playbacks.delete(key);
        return;
      }
      default:
        return;
    }
  };

  const logicalNow = (snapshot: EngineSnapshot): number => snapshot.activePlayMs;

  /** Returns false when the frame must stop notifying completions (retry on the next frame). */
  const settle = (playback: Playback, result: SendResult): boolean => {
    const key = playbackKey(playback.clipId, playback.token);
    switch (result.status) {
      case "accepted":
        playbacks.delete(key);
        return true;
      case "deferred":
        // Both reasons mean the runtime keeps the completion (the pause queue or the reentrant inbox),
        // so it is never sent again. The playback keeps its final projection until `reconcile` sees the
        // runtime consolidate it (accepted) or drop it (scene change, restart, cancellation).
        playback.finishSent = true;
        return result.reason === "paused";
      case "ignored":
        if (isActive(engine.getSnapshot(), playback) && result.reason === "duplicate-completion") playback.finishSent = true;
        else playbacks.delete(key);
        return true;
      case "rejected":
        playback.finishSent = true;
        reportDiagnostic({ code: "track.invalid", message: `animation.finished rejected for "${playback.clipId}": ${result.reason}` });
        return true;
    }
  };

  const notifyDue = (snapshot: EngineSnapshot): void => {
    if (snapshot.status !== "running" || snapshot.paused) return;
    const now = logicalNow(snapshot);
    for (let guard = 0; guard < 10_000; guard += 1) {
      const due = [...playbacks.values()]
        .filter((p) => !p.finishSent && p.startMs + p.durationMs <= now)
        .sort((a, b) => a.startMs + a.durationMs - (b.startMs + b.durationMs) || a.order - b.order)[0];
      if (!due) return;
      const current = engine.getSnapshot();
      if (current.status !== "running" || current.paused) return;
      reconcile(current);
      if (!playbacks.has(playbackKey(due.clipId, due.token))) continue;
      const result = engine.send({ type: "animation.finished", clipId: due.clipId, token: due.token });
      if (!settle(due, result)) return;
      reconcile(engine.getSnapshot());
    }
  };

  const sameValues = (a: readonly AnimatedValue[], b: readonly AnimatedValue[]): boolean =>
    a.length === b.length && a.every((v, i) => v.key === b[i]!.key && v.value === b[i]!.value);

  const publish = (): void => {
    const snapshot = engine.getSnapshot();
    const refreshed = stateVersion !== publishedVersion;
    const narrative = refreshed ? snapshot : view.narrative;
    publishedVersion = stateVersion;
    const time = logicalNow(snapshot);
    const merged = new Map<string, AnimatedValue>();
    for (const playback of [...playbacks.values()].sort((a, b) => a.order - b.order)) {
      const elapsed = playback.finishSent ? playback.durationMs : Math.min(Math.max(0, time - playback.startMs), playback.durationMs);
      const evaluation = evaluateClip(playback.clip, elapsed, { only: new Set(playback.owned.keys()) });
      for (const d of evaluation.diagnostics) reportDiagnostic(d);
      for (const value of evaluation.values) merged.set(value.key, value);
    }
    const values = [...merged.values()];
    if (narrative === view.narrative && sameValues(values, view.values)) return;
    view = { narrative, visual: projectVisualSnapshot(narrative, values), values };
    for (const listener of [...listeners]) listener();
  };

  const update = (): void => {
    if (disposed) return;
    const snapshot = engine.getSnapshot();
    reconcile(snapshot);
    notifyDue(snapshot);
    publish();
  };

  const unsubscribeState = engine.subscribe(() => {
    stateVersion += 1;
  });
  const unsubscribeCommands = engine.onCommand(onCommand);

  const controller: AnimationController = {
    engine,
    getView: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getPlaybacks() {
      const time = logicalNow(engine.getSnapshot());
      return [...playbacks.values()]
        .sort((a, b) => a.order - b.order)
        .map((p) => ({
          clipId: p.clipId,
          token: p.token,
          runId: p.runId,
          sceneGeneration: p.generation,
          startMs: p.startMs,
          durationMs: p.durationMs,
          elapsedMs: p.finishSent ? p.durationMs : Math.min(Math.max(0, time - p.startMs), p.durationMs),
          ownedTracks: [...p.owned.keys()],
          finishing: p.finishSent,
        }));
    },
    getUnmanaged: () => unmanaged.map((u) => ({ ...u })),
    getDiagnostics: () => [...diagnostics],
    frame() {
      if (disposed) return;
      engine.tick();
      update();
    },
    update,
    start() {
      if (disposed || stopLoop) return;
      stopLoop = startFrameLoop(() => controller.frame(), options.scheduler ?? browserScheduler);
      update();
    },
    stop() {
      stopLoop?.();
      stopLoop = undefined;
    },
    dispose() {
      if (disposed) return;
      controller.stop();
      disposed = true;
      unsubscribeState();
      unsubscribeCommands();
      playbacks.clear();
      listeners.clear();
    },
  };
  return controller;
}
