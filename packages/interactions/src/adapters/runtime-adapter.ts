import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { Interaction, Project } from "@ics/schema";
import type { ActivationRef, EnabledInteraction, SubmitResult } from "../types.js";

/** Input is refused while the run is paused, ended, faulted or not started. */
export function isInputBlocked(snapshot: EngineSnapshot): boolean {
  return snapshot.status !== "running" || snapshot.paused;
}

export function activationKey(ref: ActivationRef): string {
  return `${ref.runId}:${ref.sceneGeneration}:${ref.interactionId}:${ref.activationToken}`;
}

/**
 * Interactions of the scene named by `snapshot.sceneId` that are enabled in this snapshot, in
 * scene declaration order. The activation identifiers are copied from this very snapshot.
 * Disabled, consumed and out-of-scene interactions are never returned. Pure; nothing is mutated.
 */
export function getEnabledInteractions(project: Project, snapshot: EngineSnapshot): EnabledInteraction[] {
  if (snapshot.status !== "running") return [];
  const scene = project.scenes.find(({ id }) => id === snapshot.sceneId);
  if (!scene) return [];
  const active = new Map(snapshot.enabledInteractions.map((entry) => [entry.interactionId, entry]));
  const consumed = new Set(snapshot.consumedInteractionIds);
  const result: EnabledInteraction[] = [];
  scene.interactions.forEach((interaction: Interaction, order: number) => {
    const entry = active.get(interaction.id);
    if (!entry || consumed.has(interaction.id)) return;
    result.push({
      interaction,
      order,
      activation: {
        runId: snapshot.runId,
        sceneGeneration: snapshot.sceneGeneration,
        interactionId: interaction.id,
        activationToken: entry.activationToken,
      },
      enabledAtMs: entry.enabledAtMs,
      deadlineMs: entry.deadlineMs,
    });
  });
  return result;
}

/** Finds the activation of one interaction in a snapshot (e.g. the one a prompt is rendered from). */
export function captureActivation(
  project: Project,
  snapshot: EngineSnapshot,
  interactionId: string,
): EnabledInteraction | undefined {
  return getEnabledInteractions(project, snapshot).find(({ interaction }) => interaction.id === interactionId);
}

/**
 * Sends one interaction to the engine using the identifiers captured when the UI was built.
 * Refuses locally (without calling the engine) when the run has changed or input is blocked.
 * The engine remains the only authority: `accepted`, `rejected`, `ignored` and `deferred` are
 * returned untouched. `deferred` means "queued", not "executed".
 */
export function submitActivation(
  engine: NarrativeEngine,
  activation: ActivationRef,
  extra: { code?: string; value?: string } = {},
): SubmitResult {
  const current = engine.getSnapshot();
  if (current.runId !== activation.runId) return { status: "ignored", reason: "stale-run" };
  if (isInputBlocked(current)) return { status: "ignored", reason: "blocked" };
  return engine.submitInteraction({
    interactionId: activation.interactionId,
    sceneGeneration: activation.sceneGeneration,
    activationToken: activation.activationToken,
    ...(extra.code !== undefined ? { code: extra.code } : {}),
    ...(extra.value !== undefined ? { value: extra.value } : {}),
  });
}

/** Sends an explicit `advance` for the generation of the snapshot the control was rendered from. */
export function sendAdvance(
  engine: NarrativeEngine,
  origin: { runId: string; sceneGeneration: number },
): SubmitResult {
  const current = engine.getSnapshot();
  if (current.runId !== origin.runId) return { status: "ignored", reason: "stale-run" };
  if (isInputBlocked(current)) return { status: "ignored", reason: "blocked" };
  return engine.send({ type: "advance", sceneGeneration: origin.sceneGeneration });
}

/** True when the scene still has an `advance` rule that has not been consumed (`once`). */
export function sceneAcceptsAdvance(project: Project, snapshot: EngineSnapshot): boolean {
  if (snapshot.status !== "running") return false;
  const scene = project.scenes.find(({ id }) => id === snapshot.sceneId);
  if (!scene) return false;
  const consumed = new Set(snapshot.consumedRuleIds);
  return scene.rules.some((rule) => rule.trigger.type === "advance" && !consumed.has(rule.id));
}

export type ResultFeedback = {
  /** Reader-facing explanation (Spanish); `undefined` when the engine accepted the input. */
  message: string | undefined;
  /** True when the same prompt may legitimately be submitted again. */
  retry: boolean;
};

const REJECTED: Record<string, string> = {
  "text-too-long": "La respuesta es demasiado larga.",
  "invalid-value": "La respuesta no es válida.",
  "invalid-option": "Esa opción ya no es válida.",
  "wrong-key": "Tecla incorrecta.",
};

/**
 * Classifies a submit result. `accepted` and `deferred` both keep the prompt locked (deferred means
 * "queued", never "executed", and the engine will resolve it); `rejected` lets the reader fix the
 * answer; `ignored` is final unless the cause is a pause.
 */
export function classifyResult(result: SubmitResult): ResultFeedback {
  switch (result.status) {
    case "accepted":
    case "deferred":
      return { message: undefined, retry: false };
    case "rejected":
      return { message: REJECTED[result.reason] ?? "No se pudo enviar la respuesta.", retry: true };
    case "ignored":
      if (result.reason === "paused" || result.reason === "blocked") {
        return { message: "El juego está en pausa.", retry: true };
      }
      if (result.reason === "not-running") return { message: "La historia ha terminado.", retry: false };
      if (result.reason === "already-submitted") return { message: undefined, retry: false };
      return { message: "Esta pregunta ya no está disponible.", retry: false };
  }
}
