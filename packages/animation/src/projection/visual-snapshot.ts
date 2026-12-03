import type { EngineSnapshot } from "@ics/runtime";
import type { AnimatedValue } from "../types.js";
import { clampToDomain } from "../core/interpolation.js";
import { evaluateClip } from "../core/clip-evaluator.js";

/**
 * Temporal projection of a narrative snapshot. Returns a NEW snapshot with the interpolated values
 * applied; the input is never modified and non-animated fields are carried over untouched. Values
 * that target instances that are not in the snapshot are ignored. When nothing applies, the very
 * same snapshot reference is returned so that consumers can skip updates.
 *
 * The result is a visual artefact: it must never be passed to checkpoints or back to the engine.
 */
export function projectVisualSnapshot(narrative: EngineSnapshot, values: readonly AnimatedValue[]): EngineSnapshot {
  if (values.length === 0) return narrative;
  let instances = narrative.instances;
  let camera = narrative.camera;
  let overrides = narrative.layerOverrides;
  let changed = false;

  for (const { target, value: raw } of values) {
    const value = clampToDomain(target, raw);
    if (!Number.isFinite(value)) continue;
    if (target.kind === "panel") {
      const index = instances.findIndex((instance) => instance.id === target.instanceId);
      const current = instances[index];
      if (!current) continue;
      if (instances === narrative.instances) instances = [...instances];
      instances[index] = { ...current, transform: { ...current.transform, [target.property]: value } };
      changed = true;
    } else if (target.kind === "layer") {
      if (overrides === narrative.layerOverrides) overrides = [...overrides];
      const index = overrides.findIndex(
        (entry) => entry.instanceId === target.instanceId && entry.layerId === target.layerId,
      );
      const current = overrides[index];
      if (current) overrides[index] = { ...current, opacity: value };
      else overrides.push({ instanceId: target.instanceId, layerId: target.layerId, opacity: value });
      changed = true;
    } else {
      camera = { ...camera, [target.property]: value };
      changed = true;
    }
  }
  return changed ? { ...narrative, instances, camera, layerOverrides: overrides } : narrative;
}

/**
 * Editor-side preview: the narrative snapshot with `clip` evaluated at `timeMs`, entirely
 * independent from any running playback. Sends nothing and never touches the engine.
 */
export function previewClip(
  narrative: EngineSnapshot,
  clip: import("../types.js").AnimationClip,
  timeMs: number,
): EngineSnapshot {
  return projectVisualSnapshot(narrative, evaluateClip(clip, timeMs).values);
}
