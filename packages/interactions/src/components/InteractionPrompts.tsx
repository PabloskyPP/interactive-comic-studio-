import { useMemo } from "react";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { Project } from "@ics/schema";
import { getEnabledInteractions } from "../adapters/runtime-adapter.js";
import type { InteractionOutcome } from "../types.js";
import { ChoicePrompt } from "./ChoicePrompt.js";
import { KeyPrompt } from "./KeyPrompt.js";
import { TextPrompt } from "./TextPrompt.js";

export type InteractionPromptsProps = {
  engine: NarrativeEngine;
  project: Project;
  snapshot: EngineSnapshot;
  className?: string;
  onResult?: (outcome: InteractionOutcome) => void;
};

/** Renders the text, choice and key prompts enabled in `snapshot`, in scene declaration order. */
export function InteractionPrompts({ engine, project, snapshot, className, onResult }: InteractionPromptsProps) {
  const enabled = useMemo(() => getEnabledInteractions(project, snapshot), [project, snapshot]);
  const common = onResult ? { onResult } : {};
  return (
    <div className={className} data-role="prompts">
      {enabled.map((entry) => {
        const { interaction, activation } = entry;
        if (interaction.type === "text")
          return <TextPrompt key={interaction.id} engine={engine} activation={activation} interaction={interaction} {...common} />;
        if (interaction.type === "choice")
          return <ChoicePrompt key={interaction.id} engine={engine} activation={activation} interaction={interaction} {...common} />;
        if (interaction.type === "key")
          return (
            <KeyPrompt
              key={interaction.id}
              engine={engine}
              activation={activation}
              interaction={interaction}
              deadlineMs={entry.deadlineMs}
              {...common}
            />
          );
        return null;
      })}
    </div>
  );
}
