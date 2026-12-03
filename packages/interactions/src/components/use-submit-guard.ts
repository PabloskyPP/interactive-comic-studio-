import { useCallback, useRef, useState } from "react";
import { classifyResult } from "../adapters/runtime-adapter.js";
import type { SubmitResult } from "../types.js";

/**
 * Guarantees one resolution per prompt instance. The lock is a ref, so two submissions in the same
 * tick (double click, Enter plus button) cannot both reach the engine. A `rejected` answer or a
 * pause releases the lock so the reader can try again; `accepted`/`deferred` keep it locked until
 * the prompt is replaced (prompts are keyed by activation, so a new activation starts fresh).
 */
export function useSubmitGuard(): {
  submit: (send: () => SubmitResult) => SubmitResult;
  locked: boolean;
  error: string | undefined;
  setError: (message: string | undefined) => void;
} {
  const lockedRef = useRef(false);
  const [state, setState] = useState<{ locked: boolean; error: string | undefined }>({
    locked: false,
    error: undefined,
  });

  const submit = useCallback((send: () => SubmitResult): SubmitResult => {
    if (lockedRef.current) return { status: "ignored", reason: "already-submitted" };
    lockedRef.current = true;
    const result = send();
    const feedback = classifyResult(result);
    if (feedback.retry) lockedRef.current = false;
    setState({ locked: lockedRef.current, error: feedback.message });
    return result;
  }, []);

  const setError = useCallback((error: string | undefined) => {
    setState((previous) => ({ ...previous, error }));
  }, []);

  return { submit, locked: state.locked, error: state.error, setError };
}

/** Moves focus to `element` unless the reader is already typing somewhere. */
export function focusUnlessEditing(element: HTMLElement | null): void {
  if (!element) return;
  const active = document.activeElement as HTMLElement | null;
  const typing =
    !!active &&
    active !== document.body &&
    (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) || active.isContentEditable);
  if (!typing) element.focus({ preventScroll: true });
}
