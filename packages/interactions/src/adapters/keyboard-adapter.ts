import { useEffect, useRef } from "react";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { Project } from "@ics/schema";
import type { EnabledInteraction, InteractionOutcome, KeyInteraction } from "../types.js";
import { getEnabledInteractions, isInputBlocked, submitActivation } from "./runtime-adapter.js";

type EventLike = Pick<
  KeyboardEvent,
  "code" | "repeat" | "isComposing" | "ctrlKey" | "altKey" | "metaKey" | "defaultPrevented"
> & { keyCode?: number; target: EventTarget | null };

/** True for inputs, textareas, selects and contenteditable elements (where typing must not trigger tests). */
export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as Partial<HTMLElement> | null;
  if (!element || typeof element.tagName !== "string") return false;
  const tag = element.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable === true) return true;
  const editable = element.closest?.("[contenteditable]");
  return !!editable && editable.getAttribute("contenteditable")?.toLowerCase() !== "false";
}

/**
 * Whether a keydown may be considered at all: not an auto-repeat, not part of IME composition
 * (`isComposing` / legacy keyCode 229), not already handled, not a browser/OS shortcut
 * (Ctrl/Alt/Meta), and not typed into an editable control.
 */
export function shouldHandleKeyEvent(event: EventLike): boolean {
  if (event.repeat || event.isComposing || event.keyCode === 229) return false;
  if (event.defaultPrevented) return false;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  if (!event.code || event.code === "Unidentified") return false;
  return !isEditableTarget(event.target);
}

/**
 * At most one key interaction per press: among enabled key interactions with the same physical
 * `code`, the one declared first in the scene wins.
 */
export function resolveKeyInteraction(
  enabled: readonly EnabledInteraction[],
  code: string,
): EnabledInteraction<KeyInteraction> | undefined {
  return enabled
    .filter((entry): entry is EnabledInteraction<KeyInteraction> =>
      entry.interaction.type === "key" && entry.interaction.code === code)
    .sort((a, b) => a.order - b.order)[0];
}

/** Adds a keydown listener and returns its cleanup. */
export function attachKeyboardAdapter(target: EventTarget, onKeyDown: (event: KeyboardEvent) => void): () => void {
  const listener = (event: Event) => onKeyDown(event as KeyboardEvent);
  target.addEventListener("keydown", listener);
  return () => target.removeEventListener("keydown", listener);
}

export type UseKeyInteractionsOptions = {
  engine: NarrativeEngine;
  project: Project;
  /** The snapshot the UI is currently showing; activation identifiers are captured from it. */
  snapshot: EngineSnapshot;
  enabled?: boolean;
  target?: EventTarget;
  onResult?: (outcome: InteractionOutcome) => void;
};

/** Routes physical key presses (`KeyboardEvent.code`) to the enabled key interactions. */
export function useKeyInteractions({
  engine,
  project,
  snapshot,
  enabled = true,
  target,
  onResult,
}: UseKeyInteractionsOptions): void {
  const latest = useRef({ project, snapshot, onResult });
  useEffect(() => {
    latest.current = { project, snapshot, onResult };
  });

  useEffect(() => {
    if (!enabled) return;
    const eventTarget = target ?? window;
    return attachKeyboardAdapter(eventTarget, (event) => {
      if (!shouldHandleKeyEvent(event)) return;
      const current = latest.current;
      if (isInputBlocked(current.snapshot)) return;
      const match = resolveKeyInteraction(getEnabledInteractions(current.project, current.snapshot), event.code);
      if (!match) return;
      event.preventDefault();
      const result = submitActivation(engine, match.activation, { code: event.code });
      current.onResult?.({ activation: match.activation, result });
    });
  }, [engine, enabled, target]);
}
