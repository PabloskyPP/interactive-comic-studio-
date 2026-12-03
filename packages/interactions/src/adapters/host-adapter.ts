import { useEffect, useMemo, useRef } from "react";
import type { NarrativeEngine } from "@ics/runtime";

export type FrameScheduler = {
  request(callback: () => void): unknown;
  cancel(handle: unknown): void;
};

export const browserScheduler: FrameScheduler = {
  request: (callback) =>
    typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : setTimeout(callback, 16),
  cancel: (handle) =>
    typeof cancelAnimationFrame === "function" && typeof handle === "number"
      ? cancelAnimationFrame(handle)
      : clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Calls `callback` every frame until the returned cleanup runs. Exactly one pending request at a time. */
export function startFrameLoop(callback: () => void, scheduler: FrameScheduler = browserScheduler): () => void {
  let active = true;
  let handle: unknown;
  const frame = () => {
    if (!active) return;
    callback();
    if (active) handle = scheduler.request(frame);
  };
  handle = scheduler.request(frame);
  return () => {
    active = false;
    scheduler.cancel(handle);
  };
}

/**
 * The documented host loop: the runtime has no timers of its own, so the host must call
 * `engine.tick()` regularly for key deadlines and timers to fire. Never calls `start()`.
 */
export function startTickLoop(engine: NarrativeEngine, scheduler?: FrameScheduler): () => void {
  return startFrameLoop(() => engine.tick(), scheduler);
}

type VisibilityDocument = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

export type PauseController = {
  /** Manual pause (a reader pressing "Pause"). Survives tab visibility changes. */
  pause(): void;
  /** Ends the manual pause. The engine stays paused while the document is still hidden. */
  resume(): void;
  /** Removes listeners and releases an automatic pause this controller still owns. */
  dispose(): void;
};

export type PauseControllerOptions = {
  /** Pause automatically while `document.visibilityState` is "hidden". Default true. */
  pauseWhenHidden?: boolean;
  document?: VisibilityDocument;
};

/**
 * Owns the pause reasons of one engine, independently:
 *  - `manual`: requested through {@link PauseController.pause};
 *  - `hidden`: the document is not visible.
 * The engine is paused while either reason holds and resumed only when neither does, so regaining
 * visibility never cancels a manual pause. The controller only resumes pauses it caused itself;
 * a pause made directly on the engine by somebody else is left alone. A new run (`engine.start()`)
 * begins unpaused, so the manual reason is dropped, while a hidden document pauses it again.
 */
export function createPauseController(engine: NarrativeEngine, options: PauseControllerOptions = {}): PauseController {
  const doc = options.document ?? (typeof document === "undefined" ? undefined : document);
  const watchVisibility = (options.pauseWhenHidden ?? true) && doc !== undefined;
  let manual = false;
  let hidden = watchVisibility && doc!.visibilityState === "hidden";
  let owned = false;
  let runId = engine.getSnapshot().runId;
  let disposed = false;

  const sync = (): void => {
    if (disposed) return;
    const snapshot = engine.getSnapshot();
    if (snapshot.runId !== runId) {
      runId = snapshot.runId;
      manual = false;
      owned = false;
    }
    if (snapshot.status !== "running") {
      owned = false;
      return;
    }
    if (manual || hidden) {
      if (!snapshot.paused) {
        engine.pause();
        owned = true;
      }
    } else if (snapshot.paused && owned) {
      owned = false;
      engine.resume();
    } else {
      owned = false;
    }
  };

  const onVisibility = (): void => {
    hidden = doc!.visibilityState === "hidden";
    sync();
  };
  const unsubscribe = engine.subscribe(sync);
  if (watchVisibility) doc!.addEventListener("visibilitychange", onVisibility);
  sync();

  return {
    pause() {
      manual = true;
      sync();
    },
    resume() {
      manual = false;
      sync();
    },
    dispose() {
      if (disposed) return;
      unsubscribe();
      if (watchVisibility) doc!.removeEventListener("visibilitychange", onVisibility);
      const release = owned && !manual;
      disposed = true;
      owned = false;
      if (release && engine.getSnapshot().paused) engine.resume();
    },
  };
}

export type EngineHostOptions = {
  /** Drive `engine.tick()` from requestAnimationFrame. Default true. */
  tick?: boolean;
  /** Pause while `document.visibilityState` is hidden. Default true. */
  pauseWhenHidden?: boolean;
  scheduler?: FrameScheduler;
};

export type EngineHostHandle = {
  /** Manual pause/resume, independent from tab visibility. */
  pause(): void;
  resume(): void;
};

/**
 * React host for the tick loop and the pause reasons. Does not start or stop the narrative run.
 * Pause/resume the engine through the returned handle (not `engine.pause()` directly) so that a
 * manual pause is never undone by the tab becoming visible again.
 */
export function useEngineHost(engine: NarrativeEngine, options: EngineHostOptions = {}): EngineHostHandle {
  const { tick = true, pauseWhenHidden = true, scheduler } = options;
  const controller = useRef<PauseController | undefined>(undefined);
  useEffect(() => (tick ? startTickLoop(engine, scheduler) : undefined), [engine, tick, scheduler]);
  useEffect(() => {
    const created = createPauseController(engine, { pauseWhenHidden });
    controller.current = created;
    return () => {
      created.dispose();
      if (controller.current === created) controller.current = undefined;
    };
  }, [engine, pauseWhenHidden]);
  return useMemo(
    () => ({ pause: () => controller.current?.pause(), resume: () => controller.current?.resume() }),
    [],
  );
}
