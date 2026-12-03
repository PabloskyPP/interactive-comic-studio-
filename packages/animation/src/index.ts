export type {
  AnimatedValue,
  AnimationClip,
  AnimationDiagnostic,
  AnimationTarget,
  AnimationTrack,
  ClipEvaluation,
  EasingName,
  Keyframe,
} from "./types.js";
export { applyEasing, clamp01, isEasingName } from "./core/easing.js";
export { MIN_POSITIVE, clampToDomain, interpolate } from "./core/interpolation.js";
export { evaluateTrack, trackKey, validateTrack } from "./core/track-evaluator.js";
export { evaluateClip, type EvaluateClipOptions } from "./core/clip-evaluator.js";
export {
  createAnimationController,
  type AnimationController,
  type AnimationControllerOptions,
  type AnimationView,
  type PlaybackInfo,
} from "./core/animation-controller.js";
export { previewClip, projectVisualSnapshot } from "./projection/visual-snapshot.js";
export { useAnimationHost, type AnimationHostOptions } from "./adapters/frame-adapter.js";
export { useAnimatedSnapshot } from "./hooks/use-animated-snapshot.js";
