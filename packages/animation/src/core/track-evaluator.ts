import type { AnimationTarget, AnimationTrack } from "../types.js";
import { isEasingName } from "./easing.js";
import { clampToDomain, interpolate } from "./interpolation.js";

/**
 * Identity of a track. A JSON tuple, so identifiers containing any separator character can never
 * collide ("a:b"+"c" vs "a"+"b:c"). The runtime keeps its own internal keys; adapters only exchange
 * full targets with it and compare them through this function.
 */
export function trackKey(target: AnimationTarget): string {
  switch (target.kind) {
    case "panel":
      return JSON.stringify(["panel", target.instanceId, target.property]);
    case "layer":
      return JSON.stringify(["layer", target.instanceId, target.layerId, target.property]);
    case "camera":
      return JSON.stringify(["camera", target.property]);
  }
}

/** Lists the reasons a track cannot be evaluated; an empty array means it is valid. */
export function validateTrack(track: AnimationTrack, durationMs?: number): string[] {
  const problems: string[] = [];
  const frames = track.keyframes;
  if (!Array.isArray(frames) || frames.length === 0) return ["The track has no keyframes."];
  if (frames[0]?.atMs !== 0) problems.push("The first keyframe must be at 0 ms.");
  for (const [index, frame] of frames.entries()) {
    if (!Number.isFinite(frame.atMs) || frame.atMs < 0) problems.push(`Keyframe ${index} has an invalid time.`);
    if (!Number.isFinite(frame.value)) problems.push(`Keyframe ${index} has a non-finite value.`);
    if (!isEasingName(frame.easing)) problems.push(`Keyframe ${index} has an unknown easing.`);
    if (index > 0 && !(frame.atMs > (frames[index - 1]?.atMs ?? Infinity))) {
      problems.push(`Keyframe ${index} is not strictly after the previous one.`);
    }
    if (durationMs !== undefined && frame.atMs > durationMs) problems.push(`Keyframe ${index} is beyond the clip duration.`);
  }
  return problems;
}

/**
 * Pure evaluation of one track at `timeMs`. Negative times behave as 0; times after the last
 * keyframe keep its value. Inside a segment the easing of the destination keyframe applies. The
 * exact keyframe value is returned at keyframe times. Throws `RangeError` for an invalid track.
 */
export function evaluateTrack(track: AnimationTrack, timeMs: number): number {
  const problems = validateTrack(track);
  if (problems.length > 0) throw new RangeError(problems.join(" "));
  const t = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;
  const frames = track.keyframes;
  const first = frames[0]!;
  const last = frames[frames.length - 1]!;
  if (t >= last.atMs) return clampToDomain(track.target, last.value);
  let next = 1;
  while (next < frames.length && frames[next]!.atMs <= t) next += 1;
  // `next` is the first keyframe strictly after t; the one before it starts the segment.
  const from = frames[next - 1] ?? first;
  if (t === from.atMs) return clampToDomain(track.target, from.value);
  const to = frames[next]!;
  const progress = (t - from.atMs) / (to.atMs - from.atMs);
  return clampToDomain(track.target, interpolate(from.value, to.value, progress, to.easing));
}
