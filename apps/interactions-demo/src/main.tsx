import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import storyData from "../../../projects/interactions-demo/project.json";
import hitTestData from "../../../projects/interactions-demo/hit-test.json";
import { FakeClock, createEngine, type EngineSnapshot } from "@ics/runtime";
import { validateProject, type Project } from "@ics/schema";
import { ComicStage, createAssetResolver, useEngineSnapshot } from "@ics/renderer";
import {
  AdvanceControl,
  InteractionLayer,
  InteractionPrompts,
  getEnabledInteractions,
  useEngineHost,
  type InteractionOutcome,
} from "@ics/interactions";

const params = new URLSearchParams(window.location.search);
const mode = params.get("mode") === "hit" ? "hit" : "story";

function load(data: unknown): Project {
  const validation = validateProject(data);
  if (!validation.valid || !validation.project) {
    throw new Error(`Invalid demo project: ${validation.diagnostics.map(({ message }) => message).join("; ")}`);
  }
  return validation.project;
}

const project = load(mode === "hit" ? hitTestData : storyData);

// `?clock=manual` replaces the real clock by a FakeClock that the tests advance explicitly.
const manualClock = params.get("clock") === "manual" ? new FakeClock(0) : undefined;
const engine = createEngine(project, manualClock ? { clock: manualClock } : {});
engine.start();
declare global {
  interface Window {
    __icsTestClock?: { advance(ms: number): void };
    __icsEngine?: typeof engine;
  }
}
if (manualClock) window.__icsTestClock = { advance: (ms) => manualClock.advance(ms) };
window.__icsEngine = engine;

const resolveAsset = createAssetResolver(project, { baseUrl: new URL("/", window.location.origin).href });

const SIZES = ["960x540", "640x640", "1100x400", "480x700"] as const;

function Demo() {
  const snapshot = useEngineSnapshot(engine);
  const host = useEngineHost(engine, { tick: true, pauseWhenHidden: true });
  const [size, setSize] = useState<(typeof SIZES)[number]>("960x540");
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [zones, setZones] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [width, height] = size.split("x").map(Number) as [number, number];

  const visualSnapshot: EngineSnapshot = useMemo(
    () => ({
      ...snapshot,
      camera: { ...snapshot.camera, zoom: snapshot.camera.zoom * zoom, rotation: snapshot.camera.rotation + rotation },
    }),
    [snapshot, zoom, rotation],
  );

  const pushLog = (line: string) => setLog((current) => [line, ...current].slice(0, 12));
  const onResult = ({ activation, result }: InteractionOutcome) => {
    const detail = result.status === "ignored" ? `ignored:${result.reason}` : result.status;
    pushLog(`${activation.interactionId}#${activation.activationToken} → ${detail}`);
  };

  const enabled = getEnabledInteractions(project, snapshot);

  return (
    <main className="demo">
      <header>
        <h1>{project.manifest.title}</h1>
        <nav aria-label="Modo">
          <a href="?" data-testid="mode-story">Microhistoria</a>
          {" · "}
          <a href="?mode=hit" data-testid="mode-hit">Prueba de solapamiento</a>
        </nav>
      </header>

      <section
        className="stage-wrap"
        aria-label="Escenario del cómic"
        data-testid="stage-wrap"
        style={{ width, height }}
      >
        <ComicStage
          project={project}
          snapshot={visualSnapshot}
          resolveAsset={resolveAsset}
          options={{ margin: 12, backgroundColor: "#15131c" }}
        >
          {(geometry) => (
            <InteractionLayer
              engine={engine}
              project={project}
              snapshot={snapshot}
              geometry={geometry}
              debug={{ showZones: zones, showLabels: zones }}
              onResult={onResult}
            />
          )}
        </ComicStage>
      </section>

      <section className="prompts" aria-label="Interacciones" data-testid="prompts">
        <InteractionPrompts engine={engine} project={project} snapshot={snapshot} onResult={onResult} />
        <AdvanceControl engine={engine} project={project} snapshot={snapshot} onResult={(result) => pushLog(`advance → ${result.status === "ignored" ? `ignored:${result.reason}` : result.status}`)} />
        {snapshot.status === "ended" ? <p data-testid="ended">Fin de la historia.</p> : null}
        {snapshot.paused ? <p data-testid="paused">En pausa.</p> : null}
      </section>

      <section className="controls" aria-label="Controles de prueba">
        <label>
          Tamaño
          <select data-testid="size" value={size} onChange={(event) => setSize(event.target.value as (typeof SIZES)[number])}>
            {SIZES.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        <label>
          Zoom <output data-testid="zoom-value">{zoom.toFixed(2)}</output>
          <input data-testid="zoom" type="range" min="0.5" max="2" step="0.05" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
        </label>
        <label>
          Rotación <output data-testid="rotation-value">{rotation}</output>
          <input data-testid="rotation" type="range" min="-45" max="45" step="1" value={rotation} onChange={(e) => setRotation(Number(e.target.value))} />
        </label>
        <label className="check">
          <input data-testid="zones" type="checkbox" checked={zones} onChange={(e) => setZones(e.target.checked)} />
          Mostrar zonas
        </label>
        <button type="button" data-testid="pause" onClick={() => host.pause()}>Pausar</button>
        <button type="button" data-testid="resume" onClick={() => host.resume()}>Reanudar</button>
        <button type="button" data-testid="restart" onClick={() => engine.start()}>Reiniciar</button>
      </section>

      <section className="state" aria-label="Estado">
        <dl>
          <dt>escena</dt><dd data-testid="scene">{snapshot.sceneId ?? "—"}</dd>
          <dt>estado</dt><dd data-testid="status">{snapshot.status}</dd>
          <dt>pausa</dt><dd data-testid="paused-flag">{String(snapshot.paused)}</dd>
          <dt>generación</dt><dd data-testid="generation">{snapshot.sceneGeneration}</dd>
          <dt>run</dt><dd data-testid="run">{snapshot.runId}</dd>
          <dt>tiempo activo</dt><dd data-testid="active-ms">{snapshot.activePlayMs}</dd>
        </dl>
        <h2>Variables</h2>
        <pre data-testid="variables">{JSON.stringify(snapshot.variables)}</pre>
        <h2>Activaciones</h2>
        <ul data-testid="activations">
          {enabled.map(({ interaction, activation }) => (
            <li key={`${interaction.id}:${activation.activationToken}`} data-activation={interaction.id}>
              {interaction.id} · token {activation.activationToken}
            </li>
          ))}
        </ul>
        <h2>Historial</h2>
        <ul data-testid="history">
          {snapshot.history.map((entry, index) => (
            <li key={index} data-history={entry.interactionId}>
              {entry.interactionId}: {entry.outcome}
              {entry.value !== undefined ? ` · value=${String(entry.value)}` : ""}
              {entry.reactionMs !== undefined ? ` · reactionMs=${entry.reactionMs}` : ""}
            </li>
          ))}
        </ul>
        <h2>Resultados enviados</h2>
        <ol data-testid="log">
          {log.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ol>
      </section>

      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; background: #171717; color: #f5f2f8; font: 14px/1.45 system-ui, sans-serif; }
        .demo { max-width: 1240px; margin: auto; padding: 16px; display: grid; gap: 14px; }
        h1 { margin: 0; font-size: 24px; }
        h2 { margin: 12px 0 4px; font-size: 14px; }
        a { color: #c6a9ff; }
        .stage-wrap { position: relative; max-width: 100%; border: 1px solid #494453; border-radius: 10px; overflow: hidden; }
        .prompts { display: grid; gap: 10px; align-content: start; min-height: 96px; }
        .prompts form, .prompts [role=group] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .prompts [data-role=prompt], .prompts label { flex-basis: 100%; margin: 0; }
        .controls { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
        .controls label { display: grid; gap: 4px; }
        .check { display: flex !important; align-items: center; gap: 6px; }
        input[type=text] { min-height: 34px; padding: 4px 8px; border-radius: 6px; border: 1px solid #635778; background: #201e25; color: #fff; }
        select, button { min-height: 34px; padding: 6px 10px; border: 1px solid #635778; border-radius: 6px; background: #302a3a; color: #fff; font: inherit; cursor: pointer; }
        button[aria-disabled=true] { opacity: .55; cursor: default; }
        button:focus-visible, input:focus-visible { outline: 3px solid #ffd166; outline-offset: 2px; }
        dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0; }
        dt { color: #b7b2c0; }
        dd { margin: 0; word-break: break-all; }
        pre { margin: 0; white-space: pre-wrap; }
        ul, ol { margin: 0; padding-left: 20px; }
        [data-role=error] { color: #ff9b9b; margin: 0; }
        kbd { border: 1px solid #635778; border-radius: 4px; padding: 1px 6px; background: #302a3a; }
      `}</style>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
