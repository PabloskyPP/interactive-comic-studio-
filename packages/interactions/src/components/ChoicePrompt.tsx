import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import type { NarrativeEngine } from "@ics/runtime";
import { activationKey, submitActivation } from "../adapters/runtime-adapter.js";
import type { ActivationRef, ChoiceInteraction, InteractionOutcome } from "../types.js";
import { focusUnlessEditing, useSubmitGuard } from "./use-submit-guard.js";

export type ChoicePromptProps = {
  engine: NarrativeEngine;
  /** Identifiers captured from the snapshot the prompt was built from; never refreshed. */
  activation: ActivationRef;
  interaction: ChoiceInteraction;
  className?: string;
  optionClassName?: string;
  errorClassName?: string;
  /**
   * Move focus to the prompt when it appears (unless the reader is typing elsewhere). Focus lands on
   * the group, not on an option, so a Space/Enter still held from the previous scene cannot pick an
   * answer; arrow keys then move into the options. Default true.
   */
  autoFocus?: boolean;
  onResult?: (outcome: InteractionOutcome) => void;
};

/**
 * Multiple-choice question. Sends the option `id`, never the displayed label. One resolution per
 * activation; arrow keys move focus between options; labels are rendered as plain text.
 */
export function ChoicePrompt(props: ChoicePromptProps) {
  return <ChoiceGroup key={activationKey(props.activation)} {...props} />;
}

function ChoiceGroup({
  engine,
  activation,
  interaction,
  className,
  optionClassName,
  errorClassName,
  autoFocus = true,
  onResult,
}: ChoicePromptProps) {
  const legendId = useId();
  const group = useRef<HTMLDivElement>(null);
  const { submit, locked, error } = useSubmitGuard();

  useEffect(() => {
    if (autoFocus) focusUnlessEditing(group.current);
  }, [autoFocus]);

  const choose = (optionId: string) => {
    const result = submit(() => submitActivation(engine, activation, { value: optionId }));
    onResult?.({ activation, result });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };
    const step = keys[event.key];
    const buttons = [...(group.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (step === undefined && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const last = buttons.length - 1;
    const next =
      event.key === "Home" || (index < 0 && step === 1)
        ? 0
        : event.key === "End" || (index < 0 && step === -1)
          ? last
          : (index + (step ?? 0) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return (
    <div
      ref={group}
      className={className}
      role="group"
      tabIndex={-1}
      aria-labelledby={legendId}
      data-interaction-id={interaction.id}
      data-prompt="choice"
      onKeyDown={onKeyDown}
    >
      <p id={legendId} data-role="prompt">
        {interaction.prompt}
      </p>
      {interaction.options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={optionClassName}
          data-option-id={option.id}
          aria-disabled={locked || undefined}
          onClick={() => choose(option.id)}
        >
          {option.label}
        </button>
      ))}
      {error ? (
        <p role="alert" className={errorClassName} data-role="error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
