import { useEffect } from "react";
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

/**
 * Pauses the engine while the document is hidden and resumes it afterwards, but only when this
 * watcher caused the pause: a manual pause is never undone by regaining visibility.
 */
export function watchDocumentVisibility(
  engine: NarrativeEngine,
  doc: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> = document,
): () => void {
  let pausedByHost = false;
  const apply = () => {
    if (doc.visibilityState === "hidden") {
      const current = engine.getSnapshot();
      if (current.status === "running" && !current.paused) {
        engine.pause();
        pausedByHost = engine.getSnapshot().paused;
      }
    } else if (pausedByHost) {
      pausedByHost = false;
      if (engine.getSnapshot().paused) engine.resume();
    }
  };
  doc.addEventListener("visibilitychange", apply);
  apply();
  return () => {
    doc.removeEventListener("visibilitychange", apply);
    if (pausedByHost) {
      pausedByHost = false;
      if (engine.getSnapshot().paused) engine.resume();
    }
  };
}

export type EngineHostOptions = {
  /** Drive `engine.tick()` from requestAnimationFrame. Default true. */
  tick?: boolean;
  /** Pause while `document.visibilityState` is hidden. Default true. */
  pauseWhenHidden?: boolean;
  scheduler?: FrameScheduler;
};

/** React host for the tick loop and visibility pause. Does not start or stop the narrative run. */
export function useEngineHost(engine: NarrativeEngine, options: EngineHostOptions = {}): void {
  const { tick = true, pauseWhenHidden = true, scheduler } = options;
  useEffect(() => (tick ? startTickLoop(engine, scheduler) : undefined), [engine, tick, scheduler]);
  useEffect(() => (pauseWhenHidden ? watchDocumentVisibility(engine) : undefined), [engine, pauseWhenHidden]);
}
