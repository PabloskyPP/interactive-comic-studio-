import type { AnimationClip } from "@ics/schema";

export type { AnimationClip };
export type AnimationTrack = AnimationClip["tracks"][number];
export type AnimationTarget = AnimationTrack["target"];
export type Keyframe = AnimationTrack["keyframes"][number];
export type EasingName = Keyframe["easing"];

/** One evaluated property: `key` is the collision-free identity of `target` (see `trackKey`). */
export type AnimatedValue = {
  key: string;
  target: AnimationTarget;
  value: number;
};

export type AnimationDiagnostic = {
  code: "track.invalid" | "value.non-finite";
  message: string;
  key?: string;
};

export type ClipEvaluation = {
  /** The requested time clamped to `[0, durationMs]`. */
  timeMs: number;
  values: AnimatedValue[];
  diagnostics: AnimationDiagnostic[];
};
