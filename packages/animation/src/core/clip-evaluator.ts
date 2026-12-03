import type { AnimationClip, ClipEvaluation } from "../types.js";
import { evaluateTrack, trackKey, validateTrack } from "./track-evaluator.js";

export type EvaluateClipOptions = {
  /** Evaluate only the tracks whose key is in this set (the ones a playback still owns). */
  only?: ReadonlySet<string>;
};

/**
 * Evaluates every track of a clip at an arbitrary position without playing it. Pure: it never
 * sends commands, reads clocks or mutates its inputs, so an editor can call it for any cursor.
 * Invalid tracks are skipped and reported in `diagnostics`.
 */
export function evaluateClip(clip: AnimationClip, timeMs: number, options: EvaluateClipOptions = {}): ClipEvaluation {
  const time = Number.isFinite(timeMs) ? Math.min(Math.max(0, timeMs), clip.durationMs) : 0;
  const values: ClipEvaluation["values"] = [];
  const diagnostics: ClipEvaluation["diagnostics"] = [];
  const seen = new Set<string>();
  for (const track of clip.tracks) {
    const key = trackKey(track.target);
    if (options.only && !options.only.has(key)) continue;
    if (seen.has(key)) {
      diagnostics.push({ code: "track.invalid", key, message: "Duplicate track for the same property." });
      continue;
    }
    seen.add(key);
    const problems = validateTrack(track, clip.durationMs);
    if (problems.length > 0) {
      diagnostics.push({ code: "track.invalid", key, message: problems.join(" ") });
      continue;
    }
    values.push({ key, target: track.target, value: evaluateTrack(track, time) });
  }
  return { timeMs: time, values, diagnostics };
}
