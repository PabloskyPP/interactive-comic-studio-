import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { NarrativeEngine } from "@ics/runtime";
import { activationKey, submitActivation } from "../adapters/runtime-adapter.js";
import type { ActivationRef, InteractionOutcome, TextInteraction } from "../types.js";
import { focusUnlessEditing, useSubmitGuard } from "./use-submit-guard.js";
import { useEffect } from "react";

export type TextPromptProps = {
  engine: NarrativeEngine;
  /** Identifiers captured from the snapshot the prompt was built from; never refreshed. */
  activation: ActivationRef;
  interaction: TextInteraction;
  className?: string;
  inputClassName?: string;
  buttonClassName?: string;
  errorClassName?: string;
  submitLabel?: string;
  /** Accept an empty (or whitespace-only) answer. Default false. */
  allowEmpty?: boolean;
  /** Focus the field when the prompt appears (unless the reader is typing elsewhere). Default true. */
  autoFocus?: boolean;
  onResult?: (outcome: InteractionOutcome) => void;
};

/** Number of Unicode code points, the same count the runtime applies to `maxLength`. */
export function countCodePoints(value: string): number {
  return [...value].length;
}

/**
 * Free-text question. Local state is bound to one activation: the component is keyed by
 * `runId:sceneGeneration:interactionId:activationToken`, so a new activation, scene or run
 * starts with an empty form. The answer is only ever rendered as text.
 */
export function TextPrompt(props: TextPromptProps) {
  return <TextPromptForm key={activationKey(props.activation)} {...props} />;
}

function TextPromptForm({
  engine,
  activation,
  interaction,
  className,
  inputClassName,
  buttonClassName,
  errorClassName,
  submitLabel = "Enviar",
  allowEmpty = false,
  autoFocus = true,
  onResult,
}: TextPromptProps) {
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const composing = useRef(false);
  const imeEnter = useRef(false);
  const { submit, locked, error, setError } = useSubmitGuard();
  const length = countCodePoints(value);
  const tooLong = length > interaction.maxLength;

  useEffect(() => {
    if (autoFocus) focusUnlessEditing(inputRef.current);
  }, [autoFocus]);

  const send = (event?: FormEvent) => {
    event?.preventDefault();
    if (composing.current || imeEnter.current || locked) return;
    if (tooLong) {
      setError(`Máximo ${interaction.maxLength} caracteres.`);
      return;
    }
    if (!allowEmpty && value.trim() === "") {
      setError("Escribe una respuesta.");
      return;
    }
    const result = submit(() => submitActivation(engine, activation, { value }));
    onResult?.({ activation, result });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      imeEnter.current = true;
    }
  };
  const onKeyUp = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") imeEnter.current = false;
  };

  const shownError = error ?? (tooLong ? `Máximo ${interaction.maxLength} caracteres.` : undefined);

  return (
    <form
      className={className}
      data-interaction-id={interaction.id}
      data-prompt="text"
      noValidate
      onSubmit={send}
    >
      <label htmlFor={inputId}>{interaction.prompt}</label>
      <input
        ref={inputRef}
        id={inputId}
        className={inputClassName}
        type="text"
        autoComplete="off"
        autoCapitalize="words"
        spellCheck={false}
        value={value}
        readOnly={locked}
        aria-invalid={shownError ? true : undefined}
        aria-describedby={shownError ? errorId : undefined}
        onChange={(event) => {
          setValue(event.target.value);
          if (error) setError(undefined);
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
      />
      <span data-role="counter">
        {length}/{interaction.maxLength}
      </span>
      <button className={buttonClassName} type="submit" aria-disabled={locked || undefined}>
        {submitLabel}
      </button>
      {shownError ? (
        <p id={errorId} role="alert" className={errorClassName} data-role="error">
          {shownError}
        </p>
      ) : null}
    </form>
  );
}
