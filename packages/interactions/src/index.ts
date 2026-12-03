export type {
  ActivationRef,
  ChoiceInteraction,
  ClickInteraction,
  EnabledInteraction,
  InteractionOutcome,
  KeyInteraction,
  LocalIgnoreReason,
  Point,
  SubmitResult,
  TextInteraction,
} from "./types.js";

export {
  clipRectToBounds,
  hitTestClick,
  isInsideVirtualStage,
  isInstanceInteractive,
  pointInRect,
  toClickZones,
  zoneToViewportQuad,
  type ClickZoneCandidate,
} from "./geometry/hit-testing.js";

export {
  activationKey,
  captureActivation,
  classifyResult,
  getEnabledInteractions,
  isInputBlocked,
  sceneAcceptsAdvance,
  sendAdvance,
  submitActivation,
  type ResultFeedback,
} from "./adapters/runtime-adapter.js";

export {
  attachKeyboardAdapter,
  isActivatableTarget,
  isEditableTarget,
  resolveKeyInteraction,
  shouldHandleKeyEvent,
  useKeyInteractions,
  type UseKeyInteractionsOptions,
} from "./adapters/keyboard-adapter.js";

export { clientPoint, isPrimaryActivation } from "./adapters/pointer-adapter.js";

export {
  browserScheduler,
  createPauseController,
  startFrameLoop,
  startTickLoop,
  useEngineHost,
  type EngineHostHandle,
  type EngineHostOptions,
  type FrameScheduler,
  type PauseController,
  type PauseControllerOptions,
} from "./adapters/host-adapter.js";

export { AdvanceControl, type AdvanceControlProps } from "./components/AdvanceControl.js";
export { ChoicePrompt, type ChoicePromptProps } from "./components/ChoicePrompt.js";
export { InteractionLayer, type InteractionLayerProps } from "./components/InteractionLayer.js";
export { InteractionPrompts, type InteractionPromptsProps } from "./components/InteractionPrompts.js";
export { KeyPrompt, useRemainingMs, type KeyPromptProps } from "./components/KeyPrompt.js";
export { TextPrompt, countCodePoints, type TextPromptProps } from "./components/TextPrompt.js";
