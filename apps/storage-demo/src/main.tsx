import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import projectData from "../../../projects/storage-demo/project.json";
import { FakeClock, createEngine } from "@ics/runtime";
import { validateProject, type Project } from "@ics/schema";
import { ComicStage, createAssetResolver } from "@ics/renderer";
import { AdvanceControl, InteractionLayer, InteractionPrompts } from "@ics/interactions";
import { createAnimationController, useAnimatedSnapshot, useAnimationHost } from "@ics/animation";
import {
  IndexedDBStorageAdapter,
  PreferencesManager,
  SaveManager,
  createSemanticValidator,
  downloadExport,
  readImportFile,
  requestPersistentStorage,
  useSaveState,
  type CorruptEntry,
  type ImportConflictPolicy,
  type Preferences,
  type SaveListEntry,
} from "@ics/storage";

const params = new URLSearchParams(window.location.search);

function load(data: unknown): Project {
  const validation = validateProject(data);
  if (!validation.valid || !validation.project) {
    throw new Error(`Invalid demo project: ${validation.diagnostics.map(({ message }) => message).join("; ")}`);
  }
  return validation.project;
}

const project = load(projectData);

// `?clock=manual` replaces the real clock by a FakeClock that the tests advance explicitly.
// `?db=NAME` selects the IndexedDB database (tests use their own so they never share data).
const manualClock = params.get("clock") === "manual" ? new FakeClock(0) : undefined;
const engine = createEngine(project, manualClock ? { clock: manualClock } : {});
// The controller and the save manager are installed BEFORE `engine.start()` so they see the first commands.
const controller = createAnimationController(engine, project);
const adapter = new IndexedDBStorageAdapter({ name: params.get("db") ?? "ics-storage-demo" });
const manager = new SaveManager({
  adapter,
  projectId: project.manifest.projectId,
  contentVersion: project.manifest.contentVersion,
  validateSave: createSemanticValidator(project),
  defaultName: "Partida",
});
const preferences = new PreferencesManager(adapter);
manager.attachEngine(engine);

declare global {
  interface Window {
    __icsTestClock?: { advance(ms: number): void };
    __icsEngine?: typeof engine;
    __icsController?: typeof controller;
    __icsManager?: typeof manager;
  }
}
if (manualClock) window.__icsTestClock = { advance: (ms) => manualClock.advance(ms) };
window.__icsEngine = engine;
window.__icsController = controller;
window.__icsManager = manager;

const resolveAsset = createAssetResolver(project, { baseUrl: new URL("/", window.location.origin).href });

const MESSAGES: Record<string, string> = {
  unavailable: "El almacenamiento del navegador no está disponible.",
  blocked: "Otra pestaña bloquea la base de datos. Ciérrala e inténtalo de nuevo.",
  version: "La base de datos es de una versión más nueva.",
  closed: "El almacenamiento no está abierto.",
  quota: "No hay espacio suficiente en el almacenamiento.",
  "write-failed": "No se pudo escribir en el almacenamiento.",
  "not-found": "La partida no existe.",
  conflict: "La partida cambió en otro lugar (otra pestaña o una importación).",
  "already-exists": "Ya existe una partida con esa identidad.",
  corrupt: "El registro está dañado y no se puede leer.",
  invalid: "Los datos no son válidos.",
  incompatible: "La partida no es compatible con esta versión del contenido.",
  unstable: "No se puede guardar ahora: la historia está en medio de una acción.",
  "restore-failed": "La partida no se pudo restaurar; la historia actual no cambió.",
  "too-large": "El archivo es demasiado grande.",
  "not-json": "El archivo no es JSON válido.",
  cancelled: "Operación cancelada.",
};
const describe = (error: { code: string; message: string }) => `${MESSAGES[error.code] ?? error.message} (${error.code})`;

const STATUS_LABEL: Record<string, string> = {
  idle: "Sin cambios pendientes",
  saving: "Guardando…",
  saved: "Guardado",
  loading: "Cargando…",
  unstable: "No se puede guardar ahora",
  conflict: "Conflicto de revisión",
  incompatible: "Incompatible",
  error: "Error al guardar",
};

const fmt = (iso: string | undefined) => (iso ? new Date(iso).toLocaleString("es") : "—");

type PendingImport = { text: string; displayName: string; saveId: string; conflict: boolean; existingRevision?: number };

function Demo() {
  const view = useAnimatedSnapshot(controller);
  const host = useAnimationHost(controller, { pauseWhenHidden: true });
  const state = useSaveState(manager);
  const { narrative, visual } = view;

  const [ready, setReady] = useState(false);
  const [saves, setSaves] = useState<SaveListEntry[]>([]);
  const [corrupt, setCorrupt] = useState<CorruptEntry[]>([]);
  const [prefs, setPrefs] = useState<Preferences | undefined>();
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | undefined>();
  const [confirming, setConfirming] = useState<string | undefined>();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | undefined>();
  const [newName, setNewName] = useState("");
  const [pendingImport, setPendingImport] = useState<PendingImport | undefined>();
  const [persistent, setPersistent] = useState<string>("sin solicitar");
  const [lastExport, setLastExport] = useState<string>("");
  const fileInput = useRef<HTMLInputElement>(null);

  const ok = (text: string) => setMessage({ kind: "ok", text });
  const fail = (error: { code: string; message: string }) => setMessage({ kind: "error", text: describe(error) });

  const refresh = useCallback(async () => {
    const inventory = await manager.inspectSaves();
    if (inventory.ok) {
      setSaves(inventory.value.saves);
      setCorrupt(inventory.value.corrupt);
    } else setMessage({ kind: "error", text: describe(inventory.error) });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const opened = await adapter.open();
      if (cancelled) return;
      if (!opened.ok) setMessage({ kind: "error", text: describe(opened.error) });
      else {
        const read = await preferences.get();
        if (read.ok) setPrefs(read.value);
        await refresh();
        manager.createSlot();
      }
      setReady(true);
      engine.start();
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  // Autosave results arrive asynchronously: keep the list in step with the manager.
  useEffect(() => {
    if (ready) void refresh();
  }, [ready, refresh, state.revision, state.lastConfirmedAt, state.pendingWrites]);

  const newGame = () => {
    const created = manager.createSlot(newName.trim() || undefined);
    if (!created.ok) return fail(created.error);
    setNewName("");
    engine.start();
    ok(`Nueva partida «${created.value.displayName}» iniciada.`);
  };

  const saveNow = async () => {
    const result = await manager.saveManual(engine);
    if (result.ok) ok("Partida guardada.");
    else fail(result.error);
    await refresh();
  };

  const overwrite = async () => {
    if (state.remoteRevision === undefined) return;
    const result = await manager.saveManual(engine, { overwriteRevision: state.remoteRevision });
    if (result.ok) ok("Partida sobrescrita.");
    else fail(result.error);
  };

  const loadOne = async (id: string) => {
    const result = await manager.loadSave(engine, id);
    if (result.ok) ok(`Partida «${result.value.metadata.displayName}» cargada.`);
    else fail(result.error);
    await refresh();
  };

  const continueLatest = async () => {
    const result = await manager.continueLatest(engine);
    if (result.ok) ok(`Continuando «${result.value.metadata.displayName}».`);
    else fail(result.error);
  };

  const rename = async (entry: SaveListEntry, name: string) => {
    const result = await manager.renameSave(entry.metadata.saveId, name, { expectedRevision: entry.metadata.revision });
    setRenaming(undefined);
    if (result.ok) ok("Partida renombrada.");
    else fail(result.error);
    await refresh();
  };

  const duplicate = async (id: string) => {
    const result = await manager.duplicateSave(id);
    if (result.ok) ok("Partida duplicada.");
    else fail(result.error);
    await refresh();
  };

  const remove = async (entry: SaveListEntry) => {
    setConfirming(undefined);
    const result = await manager.deleteSave(entry.metadata.saveId, { expectedRevision: entry.metadata.revision });
    if (result.ok) ok("Partida eliminada.");
    else fail(result.error);
    await refresh();
  };

  const removeCorrupt = async (entry: CorruptEntry) => {
    setConfirming(undefined);
    const result = await manager.deleteCorrupt(entry.saveId, { confirmed: true });
    if (result.ok) ok("Registro dañado eliminado.");
    else fail(result.error);
    await refresh();
  };

  const exportOne = async (id: string) => {
    const result = await manager.exportSave(id);
    if (!result.ok) return fail(result.error);
    setLastExport(result.value.fileName);
    downloadExport(result.value);
    ok(`Exportada como ${result.value.fileName}.`);
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await readImportFile(file);
    if (!text.ok) return fail(text.error);
    const inspected = await manager.inspectImport(text.value);
    if (!inspected.ok) return fail(inspected.error);
    if (fileInput.current) fileInput.current.value = "";
    if (!inspected.value.conflict) return finishImport({ text: text.value, ...inspected.value }, "copy");
    setPendingImport({ text: text.value, ...inspected.value });
  };

  const finishImport = async (pending: PendingImport, policy: ImportConflictPolicy) => {
    setPendingImport(undefined);
    const result = await manager.importSave(pending.text, {
      onConflict: policy,
      ...(policy === "replace" && pending.existingRevision !== undefined ? { expectedRevision: pending.existingRevision } : {}),
    });
    if (result.ok) ok(`Importación: ${result.value.outcome === "created" ? "creada" : result.value.outcome === "copied" ? "copiada" : "reemplazada"}.`);
    else fail(result.error);
    await refresh();
  };

  const patchPrefs = async (patch: Partial<Omit<Preferences, "preferencesVersion">>) => {
    const result = await preferences.update(patch);
    if (result.ok) setPrefs(result.value);
    else fail(result.error);
  };

  const resetPrefs = async () => {
    const result = await preferences.reset();
    if (result.ok) {
      setPrefs(result.value);
      ok("Preferencias restablecidas (las partidas no se tocan).");
    } else fail(result.error);
  };

  const askPersistence = async () => setPersistent((await requestPersistentStorage()) ? "concedido" : "denegado o no disponible");

  const slider = (key: "masterVolume" | "musicVolume" | "ambienceVolume" | "effectsVolume" | "voiceVolume", label: string) =>
    prefs ? (
      <label key={key}>
        {label} <output data-testid={`pref-${key}-value`}>{prefs[key]}</output>
        <input
          data-testid={`pref-${key}`}
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={prefs[key]}
          onChange={(event) => void patchPrefs({ [key]: Number(event.target.value) })}
        />
      </label>
    ) : null;

  return (
    <main className="demo">
      <header>
        <h1>{project.manifest.title}</h1>
      </header>

      <div className="layout">
        <div className="col">
          <section className="stage-wrap" aria-label="Escenario del cómic" data-testid="stage-wrap">
            <ComicStage project={project} snapshot={visual} resolveAsset={resolveAsset} options={{ margin: 12, backgroundColor: "#15131c" }}>
              {(geometry) => <InteractionLayer engine={engine} project={project} snapshot={narrative} geometry={geometry} />}
            </ComicStage>
          </section>
          <section className="prompts" aria-label="Interacciones" data-testid="prompts">
            <InteractionPrompts engine={engine} project={project} snapshot={narrative} onResult={() => undefined} />
            <AdvanceControl engine={engine} project={project} snapshot={narrative} onResult={() => undefined} />
            {narrative.status === "ended" ? <p data-testid="ended">Fin de la historia.</p> : null}
          </section>
          <section className="state" aria-label="Estado de la historia">
            <dl>
              <dt>escena</dt><dd data-testid="scene">{narrative.sceneId ?? "—"}</dd>
              <dt>estado</dt><dd data-testid="status">{narrative.status}</dd>
              <dt>run</dt><dd data-testid="run">{narrative.runId}</dd>
              <dt>tiempo lógico (ms)</dt><dd data-testid="active-ms">{narrative.activePlayMs}</dd>
              <dt>nombre</dt><dd data-testid="var-name">{String(narrative.variables.name ?? "")}</dd>
              <dt>camino</dt><dd data-testid="var-path">{String(narrative.variables.path ?? "")}</dd>
              <dt>ruta</dt><dd data-testid="var-route">{String(narrative.variables.route ?? "")}</dd>
              <dt>velocidad</dt><dd data-testid="var-speed">{String(narrative.variables.speed ?? "")}</dd>
            </dl>
            <button type="button" data-testid="pause" onClick={() => host.pause()}>Pausar</button>
            <button type="button" data-testid="resume" onClick={() => host.resume()}>Reanudar</button>
          </section>
        </div>

        <div className="col">
          <section aria-label="Estado de guardado" className="panel">
            <h2>Guardado</h2>
            {message ? (
              <p role={message.kind === "error" ? "alert" : "status"} data-testid="message" data-kind={message.kind}>{message.text}</p>
            ) : null}
            <dl>
              <dt>estado</dt><dd data-testid="save-status" data-status={state.status}>{STATUS_LABEL[state.status] ?? state.status}</dd>
              <dt>partida activa</dt><dd data-testid="active-name">{state.activeDisplayName ?? "—"}</dd>
              <dt>borrador</dt><dd data-testid="draft">{state.draft ? "sí" : "no"}</dd>
              <dt>revisión</dt><dd data-testid="revision">{state.revision ?? "—"}</dd>
              <dt>escrituras pendientes</dt><dd data-testid="pending">{state.pendingWrites}</dd>
              <dt>último guardado</dt><dd data-testid="confirmed-at">{fmt(state.lastConfirmedAt)}</dd>
              <dt>error</dt><dd data-testid="save-error">{state.error ? describe(state.error) : "—"}</dd>
            </dl>
            <div className="row">
              <input data-testid="new-name" aria-label="Nombre de la nueva partida" placeholder="Nombre de la partida" value={newName} onChange={(e) => setNewName(e.target.value)} />
              <button type="button" data-testid="new-game" onClick={newGame}>Nueva partida</button>
              <button type="button" data-testid="save-now" onClick={() => void saveNow()}>Guardar ahora</button>
              <button type="button" data-testid="continue" onClick={() => void continueLatest()}>Continuar</button>
              {state.error?.recoverable ? <button type="button" data-testid="retry" onClick={() => void manager.retry()}>Reintentar</button> : null}
              {state.status === "conflict" ? <button type="button" data-testid="overwrite" onClick={() => void overwrite()}>Sobrescribir con esta versión</button> : null}
            </div>
          </section>

          <section aria-label="Partidas" className="panel">
            <h2>Partidas guardadas</h2>
            {saves.length === 0 ? <p data-testid="no-saves">No hay partidas guardadas.</p> : null}
            <ul data-testid="saves">
              {saves.map((entry) => {
                const { metadata } = entry;
                const id = metadata.saveId;
                return (
                  <li key={id} data-testid="save-item" data-save-id={id} data-revision={metadata.revision}>
                    {renaming?.id === id ? (
                      <span className="row">
                        <input data-testid="rename-input" aria-label="Nuevo nombre" value={renaming.name} onChange={(e) => setRenaming({ id, name: e.target.value })} />
                        <button type="button" data-testid="rename-confirm" onClick={() => void rename(entry, renaming.name)}>Aceptar</button>
                        <button type="button" onClick={() => setRenaming(undefined)}>Cancelar</button>
                      </span>
                    ) : (
                      <strong data-testid="save-name">{metadata.displayName}</strong>
                    )}
                    <span className="meta">
                      {" "}
                      · escena <span data-testid="save-scene">{metadata.sceneId}</span> · {metadata.saveKind === "automatic" ? "automática" : "manual"} · rev {metadata.revision} · {fmt(metadata.updatedAt)}
                    </span>
                    {!entry.compatibility.compatible ? <span className="warn" data-testid="save-incompatible"> · incompatible: {entry.compatibility.reason}</span> : null}
                    <span className="row">
                      <button type="button" data-testid="load" disabled={!entry.compatibility.compatible} onClick={() => void loadOne(id)}>Cargar</button>
                      <button type="button" data-testid="rename" onClick={() => setRenaming({ id, name: metadata.displayName })}>Renombrar</button>
                      <button type="button" data-testid="duplicate" onClick={() => void duplicate(id)}>Duplicar</button>
                      <button type="button" data-testid="export" onClick={() => void exportOne(id)}>Exportar</button>
                      {confirming === id ? (
                        <>
                          <span>¿Eliminar definitivamente?</span>
                          <button type="button" data-testid="delete-confirm" onClick={() => void remove(entry)}>Sí, eliminar</button>
                          <button type="button" data-testid="delete-cancel" onClick={() => setConfirming(undefined)}>No</button>
                        </>
                      ) : (
                        <button type="button" data-testid="delete" onClick={() => setConfirming(id)}>Eliminar</button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
            {lastExport ? <p>Último archivo exportado: <output data-testid="last-export">{lastExport}</output></p> : null}
          </section>

          {corrupt.length > 0 ? (
            <section aria-label="Registros dañados" className="panel" data-testid="corrupt-section">
              <h2>Registros dañados</h2>
              <p>Estos registros no se pueden leer. No se restauran ni se borran solos.</p>
              <ul data-testid="corrupt">
                {corrupt.map((entry) => (
                  <li key={entry.saveId} data-testid="corrupt-item" data-save-id={entry.saveId}>
                    <code>{entry.saveId}</code> — {entry.reason}
                    {confirming === "corrupt:" + entry.saveId ? (
                      <span className="row">
                        <span>¿Eliminar este registro dañado?</span>
                        <button type="button" data-testid="corrupt-delete-confirm" onClick={() => void removeCorrupt(entry)}>Sí, eliminar</button>
                        <button type="button" data-testid="corrupt-delete-cancel" onClick={() => setConfirming(undefined)}>No</button>
                      </span>
                    ) : (
                      <button type="button" data-testid="corrupt-delete" onClick={() => setConfirming("corrupt:" + entry.saveId)}>Eliminar registro</button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-label="Importar" className="panel">
            <h2>Importar partida</h2>
            <input ref={fileInput} data-testid="import-file" type="file" accept=".json,application/json" aria-label="Archivo de partida" onChange={(e) => void pickFile(e.target.files?.[0])} />
            {pendingImport ? (
              <div data-testid="import-conflict" role="group" aria-label="Conflicto de importación">
                <p>Ya existe una partida con la misma identidad («{pendingImport.displayName}»). ¿Qué hacer?</p>
                <div className="row">
                  <button type="button" data-testid="import-copy" onClick={() => void finishImport(pendingImport, "copy")}>Importar como copia</button>
                  <button type="button" data-testid="import-replace" onClick={() => void finishImport(pendingImport, "replace")}>Reemplazar la existente</button>
                  <button type="button" data-testid="import-cancel" onClick={() => void finishImport(pendingImport, "cancel")}>Cancelar</button>
                </div>
              </div>
            ) : null}
            <p className="meta">El archivo contiene el nombre y las respuestas del lector. Compártelo solo si quieres.</p>
          </section>

          <section aria-label="Preferencias" className="panel">
            <h2>Preferencias del lector</h2>
            {prefs ? (
              <div className="prefs">
                <label>
                  Idioma
                  <select data-testid="pref-language" value={prefs.language} onChange={(e) => void patchPrefs({ language: e.target.value })}>
                    <option value="es">Español</option>
                    <option value="en">English</option>
                  </select>
                </label>
                {slider("masterVolume", "General")}
                {slider("musicVolume", "Música")}
                {slider("ambienceVolume", "Ambiente")}
                {slider("effectsVolume", "Efectos")}
                {slider("voiceVolume", "Voz")}
                <label className="check">
                  <input data-testid="pref-muted" type="checkbox" checked={prefs.muted} onChange={(e) => void patchPrefs({ muted: e.target.checked })} /> Silenciar
                </label>
                <label className="check">
                  <input data-testid="pref-fullscreen" type="checkbox" checked={prefs.fullscreen} onChange={(e) => void patchPrefs({ fullscreen: e.target.checked })} /> Pantalla completa
                </label>
                <button type="button" data-testid="pref-reset" onClick={() => void resetPrefs()}>Restablecer preferencias</button>
              </div>
            ) : (
              <p data-testid="prefs-unavailable">Preferencias no disponibles.</p>
            )}
            <div className="row">
              <button type="button" data-testid="persist" onClick={() => void askPersistence()}>Solicitar almacenamiento persistente</button>
              <output data-testid="persist-result">{persistent}</output>
            </div>
            <p className="meta">El almacenamiento del navegador puede borrarse; exporta tus partidas importantes como copia de seguridad.</p>
          </section>
        </div>
      </div>

      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; background: #171717; color: #f5f2f8; font: 14px/1.45 system-ui, sans-serif; }
        .demo { max-width: 1280px; margin: auto; padding: 16px; display: grid; gap: 14px; }
        .layout { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 16px; align-items: start; }
        @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } }
        .col { display: grid; gap: 12px; min-width: 0; }
        h1 { margin: 0; font-size: 24px; }
        h2 { margin: 0 0 6px; font-size: 15px; }
        .stage-wrap { position: relative; width: 100%; aspect-ratio: 16 / 9; border: 1px solid #494453; border-radius: 10px; overflow: hidden; }
        .prompts { display: grid; gap: 10px; min-height: 96px; align-content: start; }
        .prompts form, .prompts [role=group] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .panel { border: 1px solid #3a3544; border-radius: 10px; padding: 12px; display: grid; gap: 8px; }
        .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .prefs { display: grid; gap: 6px; }
        .prefs label { display: grid; gap: 2px; }
        .check { display: flex !important; align-items: center; gap: 6px; }
        .meta { color: #b7b2c0; font-size: 12px; margin: 0; }
        .warn { color: #ffcf7a; }
        select, button, input[type=text], input:not([type]) { min-height: 34px; padding: 6px 10px; border: 1px solid #635778; border-radius: 6px; background: #302a3a; color: #fff; font: inherit; }
        button { cursor: pointer; }
        button:disabled, button[aria-disabled=true] { opacity: .55; cursor: default; }
        button:focus-visible, input:focus-visible, select:focus-visible { outline: 3px solid #ffd166; outline-offset: 2px; }
        dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0; }
        dt { color: #b7b2c0; }
        dd { margin: 0; word-break: break-all; }
        ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
        li { display: grid; gap: 4px; padding: 8px; border: 1px solid #3a3544; border-radius: 8px; }
        [data-kind=error], [role=alert] { color: #ff9b9b; margin: 0; }
        [data-kind=ok] { color: #9be8b0; margin: 0; }
      `}</style>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
