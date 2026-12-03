import { useSyncExternalStore } from "react";
import type { AnimationController, AnimationView } from "../core/animation-controller.js";

/** Subscribes to the published view. The reference is stable until the view really changes. */
export function useAnimatedSnapshot(controller: AnimationController): AnimationView {
  return useSyncExternalStore(controller.subscribe, controller.getView, controller.getView);
}
