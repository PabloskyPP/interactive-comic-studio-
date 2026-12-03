import { useEffect, useRef, useState } from "react";
import type { NarrativeEngine } from "@ics/runtime";
import { startFrameLoop, type FrameScheduler } from "../adapters/host-adapter.js";
import { activationKey, submitActivation } from "../adapters/runtime-adapter.js";
import type { ActivationRef, InteractionOutcome, KeyInteraction } from "../types.js";
import { focusUnlessEditing, useSubmitGuard } from "./use-submit-guard.js";

export type KeyPromptProps = {
  engine: NarrativeEngine;
  /** Identifiers captured from the snapshot the prompt was built from; never refreshed. */
  activation: ActivationRef;
  interaction: KeyInteraction;
  /** `deadlineMs` of the activation (active-play clock), straight from the snapshot. */
  deadlineMs?: number | undefined;
  /** Display the remaining time. Purely informational: it never resolves or times out anything. */
  showTimer?: boolean;
  /** Offer a button for readers who cannot press the key (touch). It submits the configured code. Default true. */
  showButton?: boolean;
  buttonLabel?: string;
  className?: string;
  buttonClassName?: string;
  scheduler?: FrameScheduler;
  onResult?: (outcome: InteractionOutcome) => void;
};

/**
 * Remaining active-play time of a deadline, for display only. It reads `activePlayMs` from the
 * engine's own snapshot (the runtime's logical clock, frozen while paused) and never uses
 * `Date.now`. Updates are quantised to 100 ms to limit re-renders.
 */
export function useRemainingMs(
  engine: NarrativeEngine,
  deadlineMs: number | undefined,
  scheduler?: FrameScheduler,
): number | undefined {
  const read = () =>
    deadlineMs === undefined
      ? undefined
      : Math.max(0, Math.ceil((deadlineMs - engine.getSnapshot().activePlayMs) / 100) * 100);
  const [remaining, setRemaining] = useState(read);
  useEffect(() => {
    if (deadlineMs === undefined) return;
    const update = () => setRemaining(read());
    update();
    return startFrameLoop(update, scheduler);
    // `read` closes over engine and deadlineMs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, deadlineMs, scheduler]);
  return remaining;
}

export function KeyPrompt(props: KeyPromptProps) {
  return <KeyPromptView key={activationKey(props.activation)} {...props} />;
}

function KeyPromptView({
  engine,
  activation,
  interaction,
  deadlineMs,
  showTimer = true,
  showButton = true,
  buttonLabel,
  className,
  buttonClassName,
  scheduler,
  onResult,
}: KeyPromptProps) {
  const root = useRef<HTMLDivElement>(null);
  const { submit, locked } = useSubmitGuard();
  const remaining = useRemainingMs(engine, showTimer ? deadlineMs : undefined, scheduler);

  useEffect(() => {
    // A focused button would consume Space/Enter itself; keep the reader's focus on neutral ground.
    focusUnlessEditing(root.current);
  }, []);

  const press = () => {
    const result = submit(() => submitActivation(engine, activation, { code: interaction.code }));
    onResult?.({ activation, result });
  };

  return (
    <div
      ref={root}
      tabIndex={-1}
      className={className}
      role="group"
      aria-label={interaction.label}
      data-interaction-id={interaction.id}
      data-prompt="key"
      data-key-code={interaction.code}
    >
      <p data-role="prompt">{interaction.label}</p>
      <p data-role="key">
        <kbd>{interaction.code}</kbd>
      </p>
      {remaining !== undefined && interaction.timeoutMs !== undefined ? (
        <progress
          data-role="timer"
          max={interaction.timeoutMs}
          value={Math.min(remaining, interaction.timeoutMs)}
          aria-label={`Tiempo restante: ${(remaining / 1000).toFixed(1)} s`}
        />
      ) : null}
      {showButton ? (
        <button type="button" className={buttonClassName} aria-disabled={locked || undefined} onClick={press}>
          {buttonLabel ?? "Pulsar"}
        </button>
      ) : null}
    </div>
  );
}
