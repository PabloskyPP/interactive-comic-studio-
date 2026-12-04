import { FakeClock, createEngine, type NarrativeEngine } from "@ics/runtime";
import { createAnimationController, type AnimationController } from "@ics/animation";
import { validateProject, type SaveGame } from "@ics/schema";
import projectData from "../../../../projects/storage-demo/project.json";
import { MemoryStorageAdapter } from "../adapters/memory-adapter.js";
import { SaveManager } from "../core/save-manager.js";
import type { StorageAdapter } from "../types.js";
import { createSemanticValidator } from "../integration/runtime-save-adapter.js";

export const project = (() => {
  const result = validateProject(projectData);
  if (!result.valid || !result.project) throw new Error("storage-demo project is invalid");
  return result.project;
})();

export type Rig = { clock: FakeClock; engine: NarrativeEngine; controller: AnimationController };

/** Real runtime + animation controller (installed before start), driven by a FakeClock. */
export function newRig(): Rig {
  const clock = new FakeClock(0);
  const engine = createEngine(project, { clock });
  const controller = createAnimationController(engine, project);
  return { clock, engine, controller };
}

export function submit(rig: Rig, interactionId: string, extra: { value?: unknown; code?: string } = {}) {
  const result = rig.engine.submitInteraction({ interactionId, ...extra });
  rig.controller.frame();
  return result;
}

export function advance(rig: Rig) {
  rig.engine.send({ type: "advance" });
  rig.controller.frame();
}

export type Stage = "ask-name" | "reflex" | "animate" | "checkpoint-one" | "checkpoint-two";

/** Plays the real story up to the requested stage. `checkpoint-*` stages emit checkpoint.created. */
export function playTo(rig: Rig, stage: Stage, name = "Ana"): void {
  if (rig.engine.getSnapshot().status === "idle") rig.engine.start();
  advance(rig);
  if (stage === "ask-name") return;
  submit(rig, "name-entry", { value: name });
  advance(rig);
  submit(rig, "path", { value: "forest" });
  if (stage === "reflex") return;
  rig.clock.advance(500);
  submit(rig, "react", { code: "Space" });
  if (stage === "animate") return;
  rig.clock.advance(1300);
  rig.controller.frame();
  if (stage === "checkpoint-one") return;
  advance(rig);
  submit(rig, "route", { value: "brave" });
}

export function newManager(adapter: StorageAdapter = new MemoryStorageAdapter(), extra: Partial<ConstructorParameters<typeof SaveManager>[0]> = {}) {
  let counter = 0;
  let time = Date.UTC(2026, 0, 1);
  const manager = new SaveManager({
    adapter,
    projectId: project.manifest.projectId,
    contentVersion: project.manifest.contentVersion,
    validateSave: createSemanticValidator(project),
    generateId: () => "save-" + ++counter,
    now: () => new Date((time += 1000)),
    ...extra,
  });
  return { manager, adapter };
}

/** A real, semantically valid SaveGame taken from the story. */
export function realSave(saveId = "fixture", name = "Ana"): SaveGame {
  const rig = newRig();
  const created: SaveGame[] = [];
  rig.engine.onCommand((command) => {
    if (command.type === "checkpoint.created") {
      created.push(rig.engine.createSaveGame(command.checkpoint, { saveId, createdAt: "2026-01-01T00:00:00.000Z" }));
    }
  });
  playTo(rig, "checkpoint-one", name);
  const save = created[0];
  if (!save) throw new Error("no checkpoint was created");
  return save;
}
