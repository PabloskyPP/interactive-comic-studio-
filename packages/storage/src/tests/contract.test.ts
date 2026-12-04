import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it } from "vitest";
import { IndexedDBStorageAdapter } from "../adapters/indexeddb-adapter.js";
import { MemoryStorageAdapter } from "../adapters/memory-adapter.js";
import { DEFAULT_PREFERENCES } from "../schemas.js";
import type { StorageAdapter } from "../types.js";
import { realSave } from "./fixtures.js";

const factories: [string, () => StorageAdapter][] = [
  ["memory", () => new MemoryStorageAdapter()],
  ["indexeddb (fake-indexeddb)", () => new IndexedDBStorageAdapter({ name: "contract-" + Math.random(), indexedDB: new IDBFactory(), IDBKeyRange })],
];

describe.each(factories)("StorageAdapter contract: %s", (_name, make) => {
  const open: StorageAdapter[] = [];
  afterEach(async () => {
    for (const adapter of open.splice(0)) await adapter.close();
  });
  async function adapter() {
    const a = make();
    open.push(a);
    expect((await a.open()).ok).toBe(true);
    return a;
  }
  const save = realSave("s1");
  const input = { save, displayName: "  Mi partida  ", saveKind: "manual" as const };

  it("creates, reads and derives metadata from the SaveGame", async () => {
    const a = await adapter();
    const created = await a.createSave(input);
    expect(created.ok && created.value.metadata).toMatchObject({
      saveId: "s1", projectId: "storage-demo", displayName: "Mi partida", revision: 1, sceneId: "checkpoint-one",
      activePlayMs: save.checkpoint.activePlayMs, saveKind: "manual", contentVersion: "1.0.0",
    });
    const read = await a.getSave("storage-demo", "s1");
    expect(read.ok && read.value.save).toEqual(save);
  });

  it("rejects duplicate identities and invalid input with typed errors", async () => {
    const a = await adapter();
    await a.createSave(input);
    const dup = await a.createSave(input);
    expect(!dup.ok && dup.error.code).toBe("already-exists");
    const bad = await a.createSave({ ...input, save: { ...save, saveId: "x", projectId: "" } });
    expect(!bad.ok && bad.error.code).toBe("invalid");
    const name = await a.createSave({ ...input, save: { ...save, saveId: "y" }, displayName: "   " });
    expect(!name.ok && name.error.code).toBe("invalid");
    const missing = await a.getSave("storage-demo", "nope");
    expect(!missing.ok && missing.error.code).toBe("not-found");
  });

  it("returns independent copies", async () => {
    const a = await adapter();
    const created = await a.createSave(input);
    if (!created.ok) throw new Error();
    created.value.save.checkpoint.variables["name"] = "mutated";
    const first = await a.getSave("storage-demo", "s1");
    if (!first.ok) throw new Error();
    first.value.save.checkpoint.variables["name"] = "mutated again";
    const second = await a.getSave("storage-demo", "s1");
    expect(second.ok && second.value.save.checkpoint.variables["name"]).toBe("Ana");
  });

  it("updates with revision checks, keeps createdAt and rejects stale writers", async () => {
    const a = await adapter();
    await a.createSave(input);
    const next = { ...save, updatedAt: "2026-02-01T00:00:00.000Z", checkpoint: { ...save.checkpoint, activePlayMs: 9999 } };
    const updated = await a.updateSave("storage-demo", "s1", { expectedRevision: 1, save: next });
    expect(updated.ok && updated.value.metadata).toMatchObject({ revision: 2, activePlayMs: 9999, createdAt: save.createdAt });
    const stale = await a.updateSave("storage-demo", "s1", { expectedRevision: 1, save: { ...next, checkpoint: { ...next.checkpoint, activePlayMs: 1 } } });
    expect(!stale.ok && stale.error.code).toBe("conflict");
    const kept = await a.getSave("storage-demo", "s1");
    expect(kept.ok && kept.value.metadata.activePlayMs).toBe(9999);
    const moved = await a.updateSave("storage-demo", "s1", { expectedRevision: 2, save: { ...next, createdAt: "2027-01-01T00:00:00.000Z" } });
    expect(!moved.ok && moved.error.code).toBe("invalid");
    const other = await a.updateSave("storage-demo", "s1", { expectedRevision: 2, save: { ...next, saveId: "other" } });
    expect(!other.ok && other.error.code).toBe("invalid");
  });

  it("renames, touches (revision-neutral) and deletes without affecting other saves", async () => {
    const a = await adapter();
    await a.createSave(input);
    await a.createSave({ ...input, save: { ...save, saveId: "s2" }, displayName: "Otra" });
    const renamed = await a.renameSave("storage-demo", "s1", "Nuevo", 1);
    expect(renamed.ok && renamed.value.metadata).toMatchObject({ displayName: "Nuevo", revision: 2 });
    const badRename = await a.renameSave("storage-demo", "s1", "Late", 1);
    expect(!badRename.ok && badRename.error.code).toBe("conflict");
    const touched = await a.touchSave("storage-demo", "s1", "2026-03-01T00:00:00.000Z");
    expect(touched.ok && touched.value.metadata).toMatchObject({ revision: 2, lastPlayedAt: "2026-03-01T00:00:00.000Z" });
    const deleted = await a.deleteSave("storage-demo", "s1");
    expect(deleted).toEqual({ ok: true, value: true });
    expect(await a.deleteSave("storage-demo", "s1")).toEqual({ ok: true, value: false });
    const listing = await a.listSaves("storage-demo");
    expect(listing.ok && listing.value.saves.map((s) => s.saveId)).toEqual(["s2"]);
  });

  it("isolates projects and orders by recency", async () => {
    const a = await adapter();
    await a.createSave({ ...input, save: { ...save, saveId: "old", updatedAt: "2026-01-01T00:00:00.000Z" } });
    await a.createSave({ ...input, save: { ...save, saveId: "new", updatedAt: "2026-01-05T00:00:00.000Z" } });
    await a.createSave({ ...input, save: { ...save, saveId: "old", projectId: "other-project" } });
    const listing = await a.listSaves("storage-demo");
    expect(listing.ok && listing.value.saves.map((s) => s.saveId)).toEqual(["new", "old"]);
    await a.touchSave("storage-demo", "old", "2026-02-01T00:00:00.000Z");
    const again = await a.listSaves("storage-demo");
    expect(again.ok && again.value.saves.map((s) => s.saveId)).toEqual(["old", "new"]);
    expect(await a.deleteSave("other-project", "new")).toEqual({ ok: true, value: false });
    const foreign = await a.getSave("other-project", "old");
    expect(foreign.ok && foreign.value.metadata.projectId).toBe("other-project");
    expect((await a.getSave("storage-demo", "old")).ok).toBe(true);
  });

  it("keeps preferences independent from saves, validated and resettable", async () => {
    const a = await adapter();
    const defaults = await a.getPreferences();
    expect(defaults.ok && defaults.value).toEqual(DEFAULT_PREFERENCES);
    await a.createSave(input);
    const updated = await a.updatePreferences({ musicVolume: 0.25, muted: true });
    expect(updated.ok && updated.value).toMatchObject({ musicVolume: 0.25, muted: true, masterVolume: 1 });
    const bad = await a.updatePreferences({ masterVolume: 1.5 });
    expect(!bad.ok && bad.error.code).toBe("invalid");
    const unknown = await a.updatePreferences({ extra: 1 } as never);
    expect(!unknown.ok && unknown.error.code).toBe("invalid");
    expect((await a.getPreferences()).ok && ((await a.getPreferences()) as { value: { musicVolume: number } }).value.musicVolume).toBe(0.25);
    await a.resetPreferences();
    const reset = await a.getPreferences();
    expect(reset.ok && reset.value).toEqual(DEFAULT_PREFERENCES);
    expect((await a.getSave("storage-demo", "s1")).ok).toBe(true);
  });

  it("reports a closed adapter as a typed error", async () => {
    const a = await adapter();
    await a.close();
    const result = await a.listSaves("storage-demo");
    expect(!result.ok && result.error.code).toBe("closed");
  });
});
