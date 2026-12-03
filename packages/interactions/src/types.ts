import type { SendResult } from "@ics/runtime";
import type { Interaction } from "@ics/schema";

/**
 * Identifies one activation of one interaction, captured from the snapshot that produced the
 * UI the reader acted on. It is never refreshed from a later snapshot.
 */
export type ActivationRef = {
  runId: string;
  sceneGeneration: number;
  interactionId: string;
  activationToken: number;
};

/** An interaction that is enabled in a given snapshot. */
export type EnabledInteraction<T extends Interaction = Interaction> = {
  interaction: T;
  /** Position inside `scene.interactions`; the documented tie-breaker. */
  order: number;
  activation: ActivationRef;
  enabledAtMs: number;
  deadlineMs: number | undefined;
};

/** Local refusals produced before reaching the engine (the engine is never called). */
export type LocalIgnoreReason = "stale-run" | "blocked" | "already-submitted";

export type SubmitResult = SendResult | { status: "ignored"; reason: LocalIgnoreReason };

export type InteractionOutcome = {
  activation: ActivationRef;
  result: SubmitResult;
};

export type Point = { x: number; y: number };

export type ClickInteraction = Extract<Interaction, { type: "click" }>;
export type KeyInteraction = Extract<Interaction, { type: "key" }>;
export type TextInteraction = Extract<Interaction, { type: "text" }>;
export type ChoiceInteraction = Extract<Interaction, { type: "choice" }>;
