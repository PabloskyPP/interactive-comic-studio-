import { createEngine } from "@ics/runtime";
import type { SaveGame } from "@ics/schema";

export type SemanticValidator = (save: SaveGame) => { ok: true } | { ok: false; reason: string; details: string[] };

/**
 * Validates a save against the project in a throw-away engine (never started, no adapters, never
 * the active one). The runtime stays the authority on checkpoint semantics.
 */
export function createSemanticValidator(project: unknown): SemanticValidator {
  return (save) => {
    const engine = createEngine(project);
    const result = engine.restoreSaveGame(save);
    return result.ok ? { ok: true } : { ok: false, reason: result.reason, details: result.details };
  };
}
