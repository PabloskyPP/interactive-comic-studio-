import { FakeClock, createEngine, type EngineOptions, type NarrativeEngine, type RuntimeCommand } from "@ics/runtime";
import type { Project } from "@ics/schema";
import demo from "../../../../projects/runtime-demo/project.json";
import type { FrameScheduler } from "@ics/interactions";

export const baseManifest = (demo as unknown as Project).manifest;

export const instance = (id: string, overrides: object = {}) => ({
  id,
  panelId: "panel",
  transform: { x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, zIndex: 0, visible: true, ...overrides },
});

export const scene = (id: string, parts: { rules?: unknown[]; instances?: unknown[]; interactions?: unknown[] } = {}) => ({
  id,
  instances: parts.instances ?? [instance(`${id}-box`)],
  camera: { x: 0, y: 0, zoom: 1, rotation: 0 },
  interactions: parts.interactions ?? [],
  rules: parts.rules ?? [],
});

export const onEnter = (id: string, actions: unknown[]) => ({ id, trigger: { type: "scene.enter" }, actions });
export const onAdvance = (id: string, actions: unknown[]) => ({ id, trigger: { type: "advance" }, actions });
export const onFinished = (id: string, clipId: string, actions: unknown[]) => ({
  id,
  trigger: { type: "animation.finished", clipId },
  actions,
});
export const play = (clipId: string) => ({ type: "animation.play", clipId });

export const track = (target: object, from: number, to: number, durationMs = 100) => ({
  target,
  keyframes: [
    { atMs: 0, value: from, easing: "linear" },
    { atMs: durationMs, value: to, easing: "linear" },
  ],
});
export const clipOf = (id: string, tracks: unknown[], durationMs = 100, sceneId = "a") => ({ id, sceneId, durationMs, tracks });
export const boxX = (sceneId = "a") => ({ kind: "panel", instanceId: `${sceneId}-box`, property: "x" });
export const boxOpacity = (sceneId = "a") => ({ kind: "panel", instanceId: `${sceneId}-box`, property: "opacity" });
export const layerOpacity = (sceneId = "a") => ({ kind: "layer", instanceId: `${sceneId}-box`, layerId: "layer", property: "opacity" });

export const makeProject = (scenes: unknown[], animations: unknown[] = [], extraPanels: unknown[] = []): Project =>
  ({
    manifest: { ...structuredClone(baseManifest), projectId: "unit", entrySceneId: (scenes[0] as { id: string }).id },
    assets: [{ id: "img", kind: "image", path: "img.png", mime: "image/png" }],
    variables: [{ id: "n", type: "number", initial: 0 }],
    chapters: [],
    panels: [
      {
        id: "panel",
        width: 100,
        height: 100,
        layers: [{ id: "layer", assetId: "img", rect: { x: 0, y: 0, width: 100, height: 100 }, opacity: 1, visible: true, zIndex: 0 }],
        bubbles: [],
      },
      ...extraPanels,
    ],
    scenes,
    animations,
  }) as unknown as Project;

/** Manual frame scheduler: `step()` runs the pending callback once. */
export class ManualScheduler implements FrameScheduler {
  pending = new Map<number, () => void>();
  private next = 1;
  requested = 0;
  cancelled = 0;
  request(callback: () => void): number {
    const handle = this.next++;
    this.requested += 1;
    this.pending.set(handle, callback);
    return handle;
  }
  cancel(handle: unknown): void {
    this.cancelled += 1;
    this.pending.delete(handle as number);
  }
  step(): void {
    const entries = [...this.pending];
    this.pending.clear();
    for (const [, callback] of entries) callback();
  }
}

export type Harness = { engine: NarrativeEngine; clock: FakeClock; commands: RuntimeCommand[] };
/** Creates the engine WITHOUT starting it, so that an adapter can be installed first. */
export const create = (project: Project, options: EngineOptions = {}): Harness => {
  const clock = new FakeClock();
  const engine = createEngine(project, { clock, ...options });
  const commands: RuntimeCommand[] = [];
  engine.onCommand((command) => commands.push(command));
  return { engine, clock, commands };
};
