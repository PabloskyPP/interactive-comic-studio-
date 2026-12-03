import type { AnimationTarget } from "../types.js";
import { applyEasing, clamp01 } from "./easing.js";

/** Smallest value allowed for properties that must stay strictly positive. */
export const MIN_POSITIVE = 1e-6;

/** `start + (end - start) * easing(t)`. Rotations are plain numbers: no shortest-arc selection. */
export function interpolate(start: number, end: number, t: number, easing: Parameters<typeof applyEasing>[0]): number {
  return start + (end - start) * applyEasing(easing, clamp01(t));
}

/** Keeps a value inside the domain of its property (opacity in [0, 1]; size and zoom > 0). */
export function clampToDomain(target: AnimationTarget, value: number): number {
  if (!Number.isFinite(value)) return value;
  if (target.property === "opacity") return value < 0 ? 0 : value > 1 ? 1 : value;
  if (target.property === "width" || target.property === "height" || target.property === "zoom") {
    return value < MIN_POSITIVE ? MIN_POSITIVE : value;
  }
  return value;
}
