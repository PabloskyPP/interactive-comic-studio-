import { describe, expect, it } from "vitest";
import { MemoryStorageAdapter } from "../adapters/memory-adapter.js";
import { advance, newManager, newRig, playTo, realSave, submit } from "./fixtures.js";

async function opened() {
  const adapter = new MemoryStorageAdapter();
  await adapter.open();
  return newManager(adapter);
}

describe("narrative integration (real runtime + animation controller)", () => {
  it("autosaves checkpoints and restores the story with the same state", async () => {
    const { manager, adapter } = await opened();
    const rig = newRig();
    manager.createSlot("Partida");
    manager.attachEngine(rig.engine);
    playTo(rig, "checkpoint-one", "Ana");
    await manager.flush();
    const listing = await adapter.listSaves("storage-demo");
    expect(listing.ok && listing.value.saves).toHaveLength(1);
    expect(manager.getState().status).toBe("saved");
    const before = rig.engine.getSnapshot();

    const fresh = newRig();
    const loaded = await manager.loadSave(fresh.engine, manager.getState().activeSaveId!);
    expect(loaded.ok).toBe(true);
    const after = fresh.engine.getSnapshot();
    expect(after.sceneId).toBe(before.sceneId);
    expect(after.variables).toEqual(before.variables);
    expect(after.variables.name).toBe("Ana");
    fresh.controller.frame();
  });

  it("keeps the previous checkpoint when the story is unstable and records the later one", async () => {
    const { manager, adapter } = await opened();
    const rig = newRig();
    manager.createSlot("Partida");
    manager.attachEngine(rig.engine);
    playTo(rig, "checkpoint-one");
    await manager.flush();
    const first = await adapter.listSaves("storage-demo");
    const firstScene = first.ok ? first.value.saves[0]?.sceneId : undefined;
    expect(firstScene).toBe("checkpoint-one");
    advance(rig);
    submit(rig, "route", { value: "brave" });
    await manager.flush();
    const second = await adapter.listSaves("storage-demo");
    expect(second.ok && second.value.saves).toHaveLength(1);
    expect(second.ok && second.value.saves[0]?.revision).toBeGreaterThan(1);
  });

  it("a failed restore keeps the running story and the active save", async () => {
    const { manager, adapter } = await opened();
    const rig = newRig();
    manager.createSlot("Activa");
    manager.attachEngine(rig.engine);
    playTo(rig, "checkpoint-one");
    await manager.flush();
    const activeId = manager.getState().activeSaveId;
    const broken = structuredClone(realSave("broken"));
    broken.checkpoint.sceneId = "nowhere";
    // Written straight to the adapter, bypassing import validation, to exercise restore failure.
    await adapter.createSave({ save: broken, displayName: "Rota", saveKind: "manual" });
    const sceneBefore = rig.engine.getSnapshot().sceneId;
    const result = await manager.loadSave(rig.engine, "broken");
    expect(result.ok).toBe(false);
    expect(rig.engine.getSnapshot().sceneId).toBe(sceneBefore);
    expect(manager.getState().activeSaveId).toBe(activeId);
  });

  it("a restore does not replay scene.entered commands and starting again creates a new run", async () => {
    const { manager } = await opened();
    const source = await manager.importSave(JSON.stringify({ format: "ics-save", exportVersion: 1, displayName: "I", save: realSave("imp") }));
    expect(source.ok).toBe(true);
    const rig = newRig();
    let enters = 0;
    rig.engine.onCommand((c) => {
      if (c.type === "scene.entered") enters += 1;
    });
    const result = await manager.loadSave(rig.engine, "imp");
    expect(result.ok).toBe(true);
    expect(enters).toBe(0);
    const runId = rig.engine.getSnapshot().runId;
    rig.engine.start();
    expect(rig.engine.getSnapshot().runId).not.toBe(runId);
  });
});
