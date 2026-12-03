import { useRef } from "react";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { Project } from "@ics/schema";
import { sceneAcceptsAdvance, sendAdvance } from "../adapters/runtime-adapter.js";
import type { SubmitResult } from "../types.js";

export type AdvanceControlProps = {
  engine: NarrativeEngine;
  /** The snapshot the control is rendered from; `runId` and `sceneGeneration` are taken from it. */
  snapshot: EngineSnapshot;
  /** When given, nothing is rendered unless the scene still has an unconsumed `advance` rule. */
  project?: Project;
  label?: string;
  className?: string;
  onResult?: (result: SubmitResult) => void;
};

/**
 * Explicit "continue" button: sends `advance` with the generation of the snapshot it was rendered
 * from. It is a separate element, so clicking an illustration or answering another prompt never
 * advances. Until a newer snapshot arrives, further clicks are ignored (no double advance).
 */
export function AdvanceControl({ engine, snapshot, project, label = "Continuar", className, onResult }: AdvanceControlProps) {
  const spentFor = useRef<EngineSnapshot | undefined>(undefined);
  if (project && !sceneAcceptsAdvance(project, snapshot)) return null;
  const unavailable = snapshot.status !== "running" || snapshot.paused;

  return (
    <button
      type="button"
      className={className}
      data-control="advance"
      aria-disabled={unavailable || undefined}
      onClick={() => {
        if (unavailable || spentFor.current === snapshot) return;
        const result = sendAdvance(engine, { runId: snapshot.runId, sceneGeneration: snapshot.sceneGeneration });
        if (result.status === "accepted" || result.status === "deferred") spentFor.current = snapshot;
        onResult?.(result);
      }}
    >
      {label}
    </button>
  );
}
