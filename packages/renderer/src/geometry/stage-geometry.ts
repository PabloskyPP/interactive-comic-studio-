import type { Camera, PanelDefinition, PanelInstance } from "@ics/schema";
import type { VirtualViewport } from "../types.js";
import { containViewport } from "./viewport.js";

/**
 * The effective geometry used to draw a stage. The renderer computes it once per render and
 * hands the very same value to overlays (e.g. the interaction layer), so that drawing and
 * hit-testing can never disagree about container size, margins, letterboxing or camera.
 */
export type StageGeometry = {
  container: { width: number; height: number };
  viewport: VirtualViewport;
  stageWidth: number;
  stageHeight: number;
  camera: Camera;
  /** Instances exactly as rendered (declaration order; use `stableInstanceOrder` for stacking). */
  instances: readonly PanelInstance[];
  /** Local sizes of the panel definitions referenced by the instances. */
  panelSizes: ReadonlyMap<string, { width: number; height: number }>;
};

export type StageGeometryInput = {
  container: { width: number; height: number };
  stage: { width: number; height: number };
  camera: Camera;
  instances: readonly PanelInstance[];
  panels: readonly PanelDefinition[];
  margin?: number;
};

export function computeStageGeometry(input: StageGeometryInput): StageGeometry {
  return {
    container: input.container,
    viewport: containViewport(
      input.container.width,
      input.container.height,
      input.stage.width,
      input.stage.height,
      input.margin ?? 0,
    ),
    stageWidth: input.stage.width,
    stageHeight: input.stage.height,
    camera: input.camera,
    instances: input.instances,
    panelSizes: new Map(input.panels.map((panel) => [panel.id, { width: panel.width, height: panel.height }])),
  };
}
