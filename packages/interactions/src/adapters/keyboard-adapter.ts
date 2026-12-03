import { useEffect, useRef } from "react";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { Project } from "@ics/schema";
import type { EnabledInteraction, InteractionOutcome, KeyInteraction } from "../types.js";
import { activationKey, getEnabledInteractions, isInputBlocked, submitActivation } from "./runtime-adapter.js";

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

const ACTIVATION_CODES = new Set(["Space", "Enter", "NumpadEnter"]);

/**
 * True when the browser itself would activate the target with Space/Enter (buttons, links,
 * summaries, ARIA buttons/links/checkboxes...). Such a press belongs to the focused control and
 * must never also resolve a narrative key interaction.
 */
export function isActivatableTarget(target: EventTarget | null): boolean {
  const element = target as Partial<HTMLElement> | null;
  if (!element || typeof element.tagName !== "string") return false;
  const tag = element.tagName.toUpperCase();
  if (tag === "BUTTON" || tag === "SUMMARY" || tag === "INPUT") return true;
  if (tag === "A" && element.hasAttribute?.("href")) return true;
  const role = element.getAttribute?.("role");
  return (
    role === "button" || role === "link" || role === "checkbox" || role === "radio" ||
    role === "switch" || role === "menuitem" || role === "option"
  );
}

/**
 * Whether a keydown may be considered at all: not an auto-repeat, not part of IME composition
 * (`isComposing` / legacy keyCode 229), not already handled, not a browser/OS shortcut
 * (Ctrl/Alt/Meta), not typed into an editable control, and (for Space/Enter) not pressed on a
 * focused control that the browser activates itself.
 */
export function shouldHandleKeyEvent(event: EventLike): boolean {
  if (event.repeat || event.isComposing || event.keyCode === 229) return false;
  if (event.defaultPrevented) return false;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  if (!event.code || event.code === "Unidentified") return false;
  if (isEditableTarget(event.target)) return false;
  return !(ACTIVATION_CODES.has(event.code) && isActivatableTarget(event.target));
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
  const sent = useRef(new Set<string>());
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
      const key = activationKey(match.activation);
      if (sent.current.has(key)) return;
      event.preventDefault();
      const result = submitActivation(engine, match.activation, { code: event.code });
      if (result.status === "accepted" || result.status === "deferred") sent.current.add(key);
      current.onResult?.({ activation: match.activation, result });
    });
  }, [engine, enabled, target]);
}
