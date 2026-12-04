import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "vitest";
import { IndexedDBStorageAdapter } from "../adapters/indexeddb-adapter.js";
import { MemoryStorageAdapter } from "../adapters/memory-adapter.js";
import { StorageError } from "../errors.js";
import type { StorageAdapter } from "../types.js";
import { advance, newManager, newRig, playTo, realSave, submit, type Rig } from "./fixtures.js";

type Gate = { release: () => void; fail?: StorageError };

/** Wraps an adapter so individual calls can be delayed and/or failed deterministically. */
function gated(inner: StorageAdapter) {
  const queues = new Map<string, { promise: Promise<void>; resolve: () => void; fail?: StorageError }[]>();
  const adapter = new Proxy(inner, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== "function" || typeof prop !== "string") return value;
      return async (...args: unknown[]) => {
        const gate = queues.get(prop)?.shift();
        if (gate) {
          await gate.promise;
          if (gate.fail) return { ok: false, error: gate.fail };
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as StorageAdapter;
  /** The next call of `method` waits until released, then optionally fails. */
  function hold(method: string, fail?: StorageError): Gate {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    const entry = { promise, resolve, ...(fail ? { fail } : {}) };
    queues.set(method, [...(queues.get(method) ?? []), entry]);
    return { release: resolve, ...(fail ? { fail } : {}) };
  }
  return { adapter, hold };
}

const quota = () => new StorageError("quota", "Quota exceeded.");
const tick = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function toSecondCheckpoint(rig: Rig) {
  advance(rig);
  submit(rig, "route", { value: "brave" });
}

const open: StorageAdapter[] = [];
afterEach(async () => {
  for (const a of open.splice(0)) await a.close();
});
async function memory() {
  const inner = new MemoryStorageAdapter();
  await inner.open();
  return inner;
}

describe("write ordering and retries", () => {
  it("applies delayed writes in capture order and ends on the newest checkpoint", async () => {
    const { adapter, hold } = gated(await memory());
    const { manager } = newManager(adapter);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    manager.createSlot("Ranura");
    const g = hold("createSave");
    playTo(rig, "checkpoint-one");
    toSecondCheckpoint(rig);
    expect(manager.getState().pendingWrites).toBe(2);
    g.release();
    await manager.flush();
    const stored = await adapter.getSave("storage-demo", "save-1");
    expect(stored.ok && stored.value.metadata).toMatchObject({ revision: 2, sceneId: "checkpoint-two" });
    expect(manager.getState()).toMatchObject({ status: "saved", pendingWrites: 0, revision: 2, draft: false });
  });

  it("invalidates a stale retry once a newer checkpoint exists", async () => {
    const { adapter, hold } = gated(await memory());
    const { manager } = newManager(adapter);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    hold("createSave", quota()).release();
    playTo(rig, "checkpoint-one");
    await manager.flush();
    expect(manager.getState()).toMatchObject({ status: "error", error: { code: "quota", recoverable: true } });
    expect(manager.getFailedSaveIds()).toEqual(["save-1"]);

    const g = hold("createSave");
    toSecondCheckpoint(rig);
    const stale = await manager.retry();
    expect(!stale.ok && stale.error.code).toBe("cancelled");
    g.release();
    await manager.flush();
    expect(manager.getFailedSaveIds()).toEqual([]);
    const stored = await adapter.getSave("storage-demo", "save-1");
    expect(stored.ok && stored.value.metadata.sceneId).toBe("checkpoint-two");
  });

  it("a successful retry of the newest checkpoint is applied once", async () => {
    const { adapter, hold } = gated(await memory());
    const { manager } = newManager(adapter);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    hold("createSave", quota()).release();
    playTo(rig, "checkpoint-one");
    await manager.flush();
    const retried = await manager.retry();
    expect(retried.ok && retried.value.metadata.revision).toBe(1);
    expect(manager.getState()).toMatchObject({ status: "saved", error: undefined });
    const again = await manager.retry();
    expect(!again.ok && again.error.code).toBe("not-found");
  });

  it("a retry respects revisions: it does not overwrite progress stored by someone else", async () => {
    const inner = await memory();
    const { adapter, hold } = gated(inner);
    const a = newManager(adapter, { generateId: () => "shared" }).manager;
    const b = newManager(inner).manager;
    const rigA = newRig();
    a.attachEngine(rigA.engine);
    playTo(rigA, "checkpoint-one");
    await a.flush();
    // Another tab loads and advances the same save.
    const rigB = newRig();
    await b.loadSave(rigB.engine, "shared");
    b.attachEngine(rigB.engine);
    toSecondCheckpoint(rigB);
    await b.flush();
    // This tab's next write fails transiently, then is retried against a changed revision.
    hold("updateSave", quota()).release();
    toSecondCheckpoint(rigA);
    await a.flush();
    const retried = await a.retry();
    expect(!retried.ok && retried.error.code).toBe("conflict");
    expect(a.getState()).toMatchObject({ status: "conflict", remoteRevision: 2 });
    const stored = await inner.getSave("storage-demo", "shared");
    expect(stored.ok && stored.value.metadata.revision).toBe(2);
  });

  it("a failed write of one save does not affect the state of the selected one", async () => {
    const { adapter, hold } = gated(await memory());
    const { manager } = newManager(adapter);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    const first = manager.createSlot("Primera");
    expect(first.ok).toBe(true);
    const g = hold("createSave", quota());
    playTo(rig, "checkpoint-one");
    const second = manager.createSlot("Segunda");
    g.release();
    await manager.flush();
    const state = manager.getState();
    expect(state).toMatchObject({ activeSaveId: second.ok && second.value.saveId, status: "idle", error: undefined, pendingWrites: 0, draft: true });
    expect(manager.getFailedSaveIds()).toEqual([first.ok ? first.value.saveId : ""]);
  });

  it("a pending checkpoint never recreates a deleted save", async () => {
    const { adapter, hold } = gated(await memory());
    const { manager } = newManager(adapter);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    manager.createSlot("Ranura");
    const g = hold("createSave");
    playTo(rig, "checkpoint-one");
    const deleting = manager.deleteSave("save-1");
    toSecondCheckpoint(rig); // captured while the delete is pending
    g.release();
    expect((await deleting).ok).toBe(true);
    await manager.flush();
    const stored = await adapter.getSave("storage-demo", "save-1");
    expect(!stored.ok && stored.error.code).toBe("not-found");
    expect(manager.getState()).toMatchObject({ pendingWrites: 0 });
  });
});

describe("two managers and independent IndexedDB connections", () => {
  async function twoTabs() {
    const factory = new IDBFactory();
    const make = async () => {
      const a = new IndexedDBStorageAdapter({ name: "tabs", indexedDB: factory, IDBKeyRange });
      open.push(a);
      expect((await a.open()).ok).toBe(true);
      return a;
    };
    const dbA = await make();
    const dbB = await make();
    const a = newManager(dbA, { generateId: () => "shared" }).manager;
    const b = newManager(dbB).manager;
    const rigA = newRig();
    const rigB = newRig();
    a.attachEngine(rigA.engine);
    playTo(rigA, "checkpoint-one");
    await a.flush();
    expect((await b.loadSave(rigB.engine, "shared")).ok).toBe(true);
    b.attachEngine(rigB.engine);
    return { a, b, rigA, rigB, dbA, dbB };
  }

  it("a rename with a stale revision cannot hide another tab's progress", async () => {
    const { a, b, rigB, dbA } = await twoTabs();
    toSecondCheckpoint(rigB);
    await b.flush();
    const renamed = await a.renameSave("shared", "Nombre tardío");
    expect(!renamed.ok && renamed.error.code).toBe("conflict");
    const stored = await dbA.getSave("storage-demo", "shared");
    expect(stored.ok && stored.value.metadata).toMatchObject({ revision: 2, sceneId: "checkpoint-two" });
    expect(stored.ok && stored.value.metadata.displayName).not.toBe("Nombre tardío");
  });

  it("a rename confirmed against the listed revision does not adopt it as narrative state", async () => {
    const { a, b, rigA, rigB } = await twoTabs();
    toSecondCheckpoint(rigB);
    await b.flush(); // revision 2, unknown to tab A
    const listed = await a.listSaves();
    const revision = listed.ok ? listed.value[0]!.metadata.revision : -1;
    expect(revision).toBe(2);
    const renamed = await a.renameSave("shared", "Confirmada", { expectedRevision: revision });
    expect(renamed.ok && renamed.value.metadata.revision).toBe(3);
    // Tab A still holds revision 1 as its narrative state, so its own progress cannot overwrite silently.
    const manual = await a.saveManual(rigA.engine);
    expect(!manual.ok && manual.error.code).toBe("conflict");
    expect(a.getState().remoteRevision).toBe(3);
  });

  it("an explicit replacement needs the confirmed remote revision", async () => {
    const { a, b, rigA, rigB, dbA } = await twoTabs();
    toSecondCheckpoint(rigB);
    await b.flush();
    const first = await a.saveManual(rigA.engine);
    expect(!first.ok && first.error.code).toBe("conflict");
    const wrong = await a.saveManual(rigA.engine, { overwriteRevision: 99 });
    expect(!wrong.ok && wrong.error.code).toBe("conflict");
    const confirmed = await a.saveManual(rigA.engine, { overwriteRevision: a.getState().remoteRevision! });
    expect(confirmed.ok && confirmed.value.metadata.revision).toBe(3);
    const stored = await dbA.getSave("storage-demo", "shared");
    expect(stored.ok && stored.value.metadata.revision).toBe(3);
  });

  it("a concurrent delete cannot destroy progress saved after the reader saw it", async () => {
    const { a, b, rigB, dbA } = await twoTabs();
    toSecondCheckpoint(rigB);
    await b.flush();
    const deleted = await a.deleteSave("shared");
    expect(!deleted.ok && deleted.error.code).toBe("conflict");
    const stored = await dbA.getSave("storage-demo", "shared");
    expect(stored.ok && stored.value.metadata.revision).toBe(2);
    // With the revision the reader actually confirmed, the delete goes through.
    expect((await a.deleteSave("shared", { expectedRevision: 2 })).ok).toBe(true);
    const gone = await dbA.getSave("storage-demo", "shared");
    expect(!gone.ok && gone.error.code).toBe("not-found");
  });

  it("a delete in one tab turns the other tab's autosave into an error, never a recreation", async () => {
    const { a, b, rigB, dbB } = await twoTabs();
    expect((await a.deleteSave("shared")).ok).toBe(true);
    toSecondCheckpoint(rigB);
    await b.flush();
    expect(b.getState()).toMatchObject({ status: "error", error: { code: "not-found" } });
    const stored = await dbB.getSave("storage-demo", "shared");
    expect(!stored.ok && stored.error.code).toBe("not-found");
  });
});

describe("asynchronous operations and context switches", () => {
  async function twoSaves() {
    const inner = await memory();
    await inner.createSave({ save: realSave("a", "Ana"), displayName: "A", saveKind: "manual" });
    await inner.createSave({ save: realSave("b", "Beto"), displayName: "B", saveKind: "manual" });
    return inner;
  }
  const name = (rig: Rig) => rig.engine.getSnapshot().variables["name"];

  it("loading two saves with different latencies keeps the one selected last", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rig = newRig();
    rig.engine.start();
    const slow = hold("getSave");
    const first = manager.loadSave(rig.engine, "a");
    await tick();
    const second = manager.loadSave(rig.engine, "b");
    expect((await second).ok).toBe(true);
    slow.release();
    const stale = await first;
    expect(!stale.ok && stale.error.code).toBe("cancelled");
    expect(name(rig)).toBe("Beto");
    expect(manager.getState()).toMatchObject({ activeSaveId: "b", status: "idle", error: undefined });
  });

  it("a load that fails after a newer one does not override the selection", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rig = newRig();
    rig.engine.start();
    const slow = hold("getSave", new StorageError("unavailable", "Down."));
    const first = manager.loadSave(rig.engine, "a");
    await tick();
    expect((await manager.loadSave(rig.engine, "b")).ok).toBe(true);
    slow.release();
    expect((await first).ok).toBe(false);
    expect(manager.getState()).toMatchObject({ activeSaveId: "b", status: "idle", error: undefined });
  });

  it("creating a slot while a load is pending cancels the load", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rig = newRig();
    rig.engine.start();
    const slow = hold("getSave");
    const pending = manager.loadSave(rig.engine, "a");
    await tick();
    const slot = manager.createSlot("Nueva");
    slow.release();
    const result = await pending;
    expect(!result.ok && result.error.code).toBe("cancelled");
    expect(name(rig)).toBe("");
    expect(manager.getState()).toMatchObject({ activeSaveId: slot.ok && slot.value.saveId, draft: true, status: "idle" });
  });

  it("restarting the engine while a load is pending cancels the load", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rig = newRig();
    rig.engine.start();
    const slow = hold("getSave");
    const pending = manager.loadSave(rig.engine, "a");
    await tick();
    rig.engine.start();
    slow.release();
    const result = await pending;
    expect(!result.ok && result.error.code).toBe("cancelled");
    expect(name(rig)).toBe("");
    expect(manager.getState()).toMatchObject({ activeSaveId: undefined, status: "idle" });
  });

  it("disposing the manager while a load is pending leaves engine and state untouched", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rig = newRig();
    rig.engine.start();
    const slow = hold("getSave");
    const pending = manager.loadSave(rig.engine, "a");
    await tick();
    manager.dispose();
    slow.release();
    const result = await pending;
    expect(!result.ok && result.error.code).toBe("cancelled");
    expect(name(rig)).toBe("");
    expect(manager.getState().activeSaveId).toBeUndefined();
  });

  it("deleting a save while it is being loaded cancels the load", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rig = newRig();
    rig.engine.start();
    const slow = hold("getSave");
    const pending = manager.loadSave(rig.engine, "a");
    await tick();
    const deleting = manager.deleteSave("a");
    slow.release();
    expect((await deleting).ok).toBe(true);
    const result = await pending;
    expect(!result.ok && result.error.code).toBe("cancelled");
    expect(name(rig)).toBe("");
  });

  it("a write confirmed after switching saves does not touch the selected save's state", async () => {
    const { adapter, hold } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const rigA = newRig();
    manager.attachEngine(rigA.engine);
    manager.createSlot("Borrador");
    const g = hold("createSave");
    playTo(rigA, "checkpoint-one");
    expect((await manager.loadSave(rigA.engine, "b")).ok).toBe(true);
    const before = manager.getState();
    g.release();
    await manager.flush();
    expect(manager.getState()).toMatchObject({
      activeSaveId: "b",
      revision: before.revision,
      lastConfirmedAt: before.lastConfirmedAt,
      status: "idle",
      pendingWrites: 0,
    });
  });

  it("checkpoints from a replaced engine do not hijack the active slot", async () => {
    const { adapter } = gated(await twoSaves());
    const { manager } = newManager(adapter);
    const oldRig = newRig();
    const newRigInstance = newRig();
    manager.attachEngine(oldRig.engine);
    manager.attachEngine(newRigInstance.engine);
    const slot = manager.createSlot("Actual");
    playTo(oldRig, "checkpoint-one");
    await manager.flush();
    expect(manager.getState()).toMatchObject({ activeSaveId: slot.ok && slot.value.saveId, draft: true });
    playTo(newRigInstance, "checkpoint-one");
    await manager.flush();
    expect(manager.getState()).toMatchObject({ draft: false, status: "saved" });
  });

  it("a destroyed manager neither updates state nor throws when late writes complete", async () => {
    const { adapter, hold } = gated(await memory());
    const { manager } = newManager(adapter);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    const g = hold("createSave");
    playTo(rig, "checkpoint-one");
    const snapshot = manager.getState();
    manager.dispose();
    g.release();
    await manager.flush();
    expect(manager.getState()).toBe(snapshot);
  });
});

describe("import never disturbs the active run", () => {
  it("refuses to replace the active save and leaves state and revisions alone", async () => {
    const inner = await memory();
    const { manager } = newManager(inner);
    const rig = newRig();
    manager.attachEngine(rig.engine);
    playTo(rig, "checkpoint-one");
    await manager.flush();
    const exported = await manager.exportSave("save-1");
    if (!exported.ok) throw new Error("export failed");
    const before = manager.getState();
    const replaced = await manager.importSave(exported.value.content, { onConflict: "replace", expectedRevision: 1 });
    expect(!replaced.ok && replaced.error.code).toBe("conflict");
    expect(manager.getState()).toBe(before);
    const copied = await manager.importSave(exported.value.content);
    expect(copied.ok && copied.value.outcome).toBe("copied");
    expect(manager.getState()).toBe(before);
    // The active run keeps saving normally afterwards.
    toSecondCheckpoint(rig);
    await manager.flush();
    expect(manager.getState()).toMatchObject({ status: "saved", revision: 2 });
  });

  it("replaces an inactive save only with the confirmed revision", async () => {
    const inner = await memory();
    const { manager } = newManager(inner);
    await inner.createSave({ save: realSave("other", "Ana"), displayName: "Otra", saveKind: "manual" });
    const exported = await manager.exportSave("other");
    if (!exported.ok) throw new Error("export failed");
    const stale = await manager.importSave(exported.value.content, { onConflict: "replace", expectedRevision: 7 });
    expect(!stale.ok && stale.error.code).toBe("conflict");
    const done = await manager.importSave(exported.value.content, { onConflict: "replace", expectedRevision: 1 });
    expect(done.ok && done.value.outcome).toBe("replaced");
    expect(manager.getState().activeSaveId).toBeUndefined();
  });
});
