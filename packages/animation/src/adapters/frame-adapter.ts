import { useEffect, useMemo, useRef } from "react";
import { createPauseController, type EngineHostHandle, type PauseController } from "@ics/interactions";
import type { AnimationController } from "../core/animation-controller.js";

export type AnimationHostOptions = {
  /** Pause while `document.visibilityState` is hidden. Default true. */
  pauseWhenHidden?: boolean;
};

/**
 * React host for the single coordinator loop. It replaces `useEngineHost`'s tick loop (do not use
 * both with `tick: true`) and reuses the ICS-004 `PauseController` for the pause reasons. Start and
 * stop are idempotent, so React StrictMode's double effects never duplicate loops or restart clips.
 * The frame scheduler belongs to the controller (`createAnimationController(..., { scheduler })`),
 * not to this hook. It never starts the engine and never disposes the controller.
 */
export function useAnimationHost(controller: AnimationController, options: AnimationHostOptions = {}): EngineHostHandle {
  const { pauseWhenHidden = true } = options;
  const pause = useRef<PauseController | undefined>(undefined);
  useEffect(() => {
    controller.start();
    return () => controller.stop();
  }, [controller]);
  useEffect(() => {
    const created = createPauseController(controller.engine, { pauseWhenHidden });
    pause.current = created;
    return () => {
      created.dispose();
      if (pause.current === created) pause.current = undefined;
    };
  }, [controller, pauseWhenHidden]);
  return useMemo(() => ({ pause: () => pause.current?.pause(), resume: () => pause.current?.resume() }), []);
}
