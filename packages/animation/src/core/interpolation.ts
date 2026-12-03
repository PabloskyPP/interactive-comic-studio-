import type { AnimationTarget } from "../types.js";
import { applyEasing, clamp01 } from "./easing.js";

/**
 * Convex combination `start * (1 - e) + end * e` with `e` in [0, 1]. Unlike `start + (end - start) * e`
 * it cannot overflow to Infinity for finite extremes, and the result is clamped to the segment's own
 * range so rounding never overshoots (a positive segment stays positive). Rotations are plain
 * numbers: no shortest-arc selection.
 */
export function interpolate(start: number, end: number, t: number, easing: Parameters<typeof applyEasing>[0]): number {
  const e = applyEasing(easing, clamp01(t));
  if (e <= 0) return start;
  if (e >= 1) return end;
  const value = start * (1 - e) + end * e;
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  return value < low ? low : value > high ? high : value;
}

/**
 * Keeps a value inside the domain of its property: opacity in [0, 1]. Sizes and zoom are strictly
 * positive in the schema, so valid keyframes (any positive value, however small) pass through
 * untouched and match the runtime's consolidated values exactly; only a non-positive value, which
 * the schema rejects, is replaced by the smallest positive number.
 */
export function clampToDomain(target: AnimationTarget, value: number): number {
  if (!Number.isFinite(value)) return value;
  if (target.property === "opacity") return value < 0 ? 0 : value > 1 ? 1 : value;
  if (target.property === "width" || target.property === "height" || target.property === "zoom") {
    return value > 0 ? value : Number.MIN_VALUE;
  }
  return value;
}
