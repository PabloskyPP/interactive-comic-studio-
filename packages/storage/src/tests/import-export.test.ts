import Dexie from "dexie";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { IndexedDBStorageAdapter } from "../adapters/indexeddb-adapter.js";
import { MemoryStorageAdapter, MemoryStore } from "../adapters/memory-adapter.js";
import { PreferencesManager } from "../core/preferences-manager.js";
import { DEFAULT_PREFERENCES } from "../schemas.js";
import { MAX_IMPORT_DEPTH, exceedsDepth } from "../serialization/import-save.js";
import { safeFileName } from "../serialization/export-save.js";
import { newManager, newRig, realSave } from "./fixtures.js";

const envelope = (save: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: "ics-save", exportVersion: 1, displayName: "Importada", save, ...extra });
const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error?.code);

async function opened() {
  const ctx = newManager();
  await ctx.adapter.open();
  return ctx;
}

describe("import hardening", () => {
  it("rejects non-JSON and unknown formats", async () => {
    const { manager, adapter } = await opened();
    expect(codeOf(await manager.importSave("not json"))).toBe("not-json");
    expect(codeOf(await manager.importSave(JSON.stringify({ hello: 1 })))).toBe("invalid");
    expect(codeOf(await manager.importSave(envelope(realSave("a"), { extra: true })))).toBe("invalid");
    const listing = await adapter.listSaves("storage-demo");
    expect(listing.ok && listing.value.saves).toHaveLength(0);
  });

  it("rejects oversize input before parsing", async () => {
    const { manager } = await opened();
    const result = await manager.importSave(" ".repeat(11 * 1024 * 1024));
    expect(codeOf(result)).toBe("too-large");
  });

  it.each(["__proto__", "constructor", "prototype"])("rejects the forbidden key %s (top level and nested)", async (key) => {
    const { manager, adapter } = await opened();
    const top = `{"format":"ics-save","exportVersion":1,"displayName":"x","${key}":{"polluted":true},"save":{}}`;
    const nested = JSON.stringify({ format: "ics-save", exportVersion: 1, displayName: "x", save: { a: [{ b: 1 }] } }).replace('"b":1', `"${key}":{"polluted":true}`);
    expect(codeOf(await manager.importSave(top))).toBe("invalid");
    expect(codeOf(await manager.importSave(nested))).toBe("invalid");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const listing = await adapter.listSaves("storage-demo");
    expect(listing.ok && listing.value.saves).toHaveLength(0);
  });

  it("rejects excessive nesting without throwing", async () => {
    const { manager } = await opened();
    const deep = "[".repeat(100_000) + "]".repeat(100_000);
    expect(codeOf(await manager.importSave(deep))).toBe("invalid");
    const justOver = '{"a":'.repeat(MAX_IMPORT_DEPTH + 1) + "1" + "}".repeat(MAX_IMPORT_DEPTH + 1);
    expect(codeOf(await manager.importSave(justOver))).toBe("invalid");
  });

  it("exceedsDepth ignores brackets inside strings", () => {
    expect(exceedsDepth('{"a":"[[[[[[[[[["}', 3)).toBe(false);
    expect(exceedsDepth('{"a":"\\"[[[[[","b":[[[[1]]]]}', 3)).toBe(true);
    expect(exceedsDepth("[[[1]]]", 3)).toBe(false);
    expect(exceedsDepth("[[[[1]]]]", 3)).toBe(true);
  });

  it("rejects semantically invalid checkpoints", async () => {
    const { manager, adapter } = await opened();
    const save = structuredClone(realSave("sem"));
    save.checkpoint.sceneId = "does-not-exist";
    expect(codeOf(await manager.importSave(envelope(save)))).toBe("invalid");
    const listing = await adapter.listSaves("storage-demo");
    expect(listing.ok && listing.value.saves).toHaveLength(0);
  });

  it("rejects incompatible project and content version", async () => {
    const { manager } = await opened();
    const other = { ...realSave("p"), projectId: "other" };
    const old = { ...realSave("v"), contentVersion: "0.0.1" };
    expect(codeOf(await manager.importSave(envelope(other)))).toBe("incompatible");
    expect(codeOf(await manager.importSave(envelope(old)))).toBe("incompatible");
  });
});

describe("export / import round trip", () => {
  it("exports only the SaveGame and re-imports it identically", async () => {
    const a = await opened();
    const created = await a.adapter.createSave({ save: realSave("rt"), displayName: "Mi partida", saveKind: "manual" });
    expect(created.ok).toBe(true);
    const exported = await a.manager.exportSave("rt");
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.value.fileName).toMatch(/^Mi-partida-rt\.ics-save\.json$/);
    expect(Object.keys(JSON.parse(exported.value.content)).sort()).toEqual(["displayName", "exportVersion", "format", "save"]);
    const b = await opened();
    const imported = await b.manager.importSave(exported.value.content);
    expect(imported.ok && imported.value.outcome).toBe("created");
    const read = await b.adapter.getSave("storage-demo", "rt");
    expect(read.ok && read.value.save).toEqual(realSave("rt"));
  });

  it("applies the conflict policies", async () => {
    const { manager, adapter } = await opened();
    await adapter.createSave({ save: realSave("c"), displayName: "Original", saveKind: "manual" });
    const text = envelope(realSave("c", "Luis"));
    expect(codeOf(await manager.importSave(text, { onConflict: "cancel" }))).toBe("cancelled");
    expect(codeOf(await manager.importSave(text, { onConflict: "replace" }))).toBe("invalid");
    const copy = await manager.importSave(text);
    expect(copy.ok && copy.value.outcome).toBe("copied");
    expect(copy.ok && copy.value.stored.save.saveId).not.toBe("c");
    const replaced = await manager.importSave(text, { onConflict: "replace", expectedRevision: 1 });
    expect(replaced.ok && replaced.value.outcome).toBe("replaced");
    expect(codeOf(await manager.importSave(text, { onConflict: "replace", expectedRevision: 1 }))).toBe("conflict");
  });

  it("builds safe file names", () => {
    expect(safeFileName("../../etc/passwd", "a/b")).not.toMatch(/[\\/]/);
    expect(safeFileName("???", "")).toBe("save.ics-save.json");
  });
});

describe("corrupt records", () => {
  async function memoryWithCorrupt() {
    const store = new MemoryStore();
    const adapter = new MemoryStorageAdapter(store);
    await adapter.open();
    const ctx = newManager(adapter);
    await adapter.createSave({ save: realSave("good"), displayName: "Buena", saveKind: "manual" });
    store.saves.set(JSON.stringify(["storage-demo", "bad"]), { projectId: "storage-demo", saveId: "bad", garbage: true });
    return ctx;
  }
  async function idbWithCorrupt() {
    const factory = new IDBFactory();
    const name = "corrupt-" + Math.random();
    const adapter = new IndexedDBStorageAdapter({ name, indexedDB: factory, IDBKeyRange });
    await adapter.open();
    const ctx = newManager(adapter);
    await adapter.createSave({ save: realSave("good"), displayName: "Buena", saveKind: "manual" });
    const raw = new Dexie(name, { indexedDB: factory, IDBKeyRange });
    raw.version(1).stores({ saves: "[projectId+saveId], projectId, updatedAt, lastPlayedAt" });
    await raw.table("saves").put({ projectId: "storage-demo", saveId: "bad", garbage: true });
    raw.close();
    return ctx;
  }

  describe.each([
    ["memory", memoryWithCorrupt],
    ["indexeddb", idbWithCorrupt],
  ])("%s", (_n, make) => {
    it("lists corrupt records separately and never uses them", async () => {
      const { manager } = await make();
      const inventory = await manager.inspectSaves();
      expect(inventory.ok && inventory.value.saves.map((s) => s.metadata.saveId)).toEqual(["good"]);
      expect(inventory.ok && inventory.value.corrupt.map((c) => c.saveId)).toEqual(["bad"]);
      const list = await manager.listSaves();
      expect(list.ok && list.value).toHaveLength(1);
      expect(codeOf(await manager.loadSave(newRig().engine, "bad"))).toBe("corrupt");
    });

    it("deletes only after explicit confirmation and never healthy saves", async () => {
      const { manager } = await make();
      expect(codeOf(await manager.deleteCorrupt("bad", { confirmed: false }))).toBe("cancelled");
      const before = await manager.inspectSaves();
      expect(before.ok && before.value.corrupt).toHaveLength(1);
      expect(codeOf(await manager.deleteCorrupt("good", { confirmed: true }))).toBe("invalid");
      expect((await manager.deleteCorrupt("bad", { confirmed: true })).ok).toBe(true);
      const after = await manager.inspectSaves();
      expect(after.ok && after.value.corrupt).toHaveLength(0);
      expect(after.ok && after.value.saves).toHaveLength(1);
    });
  });
});

describe("preferences", () => {
  function pair(adapter: MemoryStorageAdapter | IndexedDBStorageAdapter) {
    return { adapter, prefs: new PreferencesManager(adapter) };
  }
  describe.each([
    ["memory", () => pair(new MemoryStorageAdapter())],
    ["indexeddb", () => pair(new IndexedDBStorageAdapter({ name: "p-" + Math.random(), indexedDB: new IDBFactory(), IDBKeyRange }))],
  ])("%s", (_n, make) => {
    it("defaults, patches, validates and resets without touching saves", async () => {
      const { adapter, prefs } = make();
      await adapter.open();
      const first = await prefs.get();
      expect(first.ok && first.value).toEqual(DEFAULT_PREFERENCES);
      await adapter.createSave({ save: realSave("keep"), displayName: "Keep", saveKind: "manual" });
      const patched = await prefs.update({ muted: true, musicVolume: 0.25 });
      expect(patched.ok && patched.value).toMatchObject({ muted: true, musicVolume: 0.25 });
      expect(codeOf(await prefs.update({ musicVolume: 2 }))).toBe("invalid");
      expect(codeOf(await prefs.update({ language: "not a language!" }))).toBe("invalid");
      expect(codeOf(await prefs.update({ bogus: 1 } as never))).toBe("invalid");
      const still = await prefs.get();
      expect(still.ok && still.value.musicVolume).toBe(0.25);
      const reset = await prefs.reset();
      expect(reset.ok && reset.value).toEqual(DEFAULT_PREFERENCES);
      expect((await adapter.getSave("storage-demo", "keep")).ok).toBe(true);
    });
  });

  it("persists across IndexedDB connections", async () => {
    const factory = new IDBFactory();
    const name = "persist-" + Math.random();
    const open = () => new IndexedDBStorageAdapter({ name, indexedDB: factory, IDBKeyRange });
    const a = open();
    await a.open();
    await new PreferencesManager(a).update({ fullscreen: true });
    await a.close();
    const b = open();
    await b.open();
    const read = await new PreferencesManager(b).get();
    expect(read.ok && read.value.fullscreen).toBe(true);
    await b.close();
  });
});
