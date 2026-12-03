import type { EasingName } from "../types.js";

/** Normalizes a progress value to [0, 1]; non-finite input becomes 0. */
export function clamp01(t: number): number {
  if (!Number.isFinite(t)) return 0;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

const curves: Record<EasingName, (t: number) => number> = {
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => 1 - (1 - t) * (1 - t),
  easeInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
};

export function isEasingName(value: unknown): value is EasingName {
  return typeof value === "string" && Object.hasOwn(curves, value);
}

/** Applies a named curve to `t` (normalized first). Unknown names throw. */
export function applyEasing(name: EasingName, t: number): number {
  if (!isEasingName(name)) throw new RangeError(`Unknown easing "${String(name)}".`);
  return curves[name](clamp01(t));
}
