import { useState } from "react";
import { createRoot } from "react-dom/client";
import projectData from "../../../projects/animation-demo/project.json";
import { FakeClock, createEngine } from "@ics/runtime";
import { validateProject, type Project } from "@ics/schema";
import { ComicStage, createAssetResolver } from "@ics/renderer";
import { AdvanceControl, InteractionLayer, InteractionPrompts, type InteractionOutcome } from "@ics/interactions";
import { createAnimationController, previewClip, useAnimatedSnapshot, useAnimationHost } from "@ics/animation";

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
const manualClock = params.get("clock") === "manual" ? new FakeClock(0) : undefined;
const engine = createEngine(project, manualClock ? { clock: manualClock } : {});
// The controller is installed BEFORE `engine.start()` so it sees the first `animation.play`.
const controller = createAnimationController(engine, project);
engine.start();

declare global {
  interface Window {
    __icsTestClock?: { advance(ms: number): void };
    __icsEngine?: typeof engine;
    __icsController?: typeof controller;
  }
}
if (manualClock) window.__icsTestClock = { advance: (ms) => manualClock.advance(ms) };
window.__icsEngine = engine;
window.__icsController = controller;

const resolveAsset = createAssetResolver(project, { baseUrl: new URL("/", window.location.origin).href });
const SIZES = ["960x540", "640x640", "1100x400", "480x700"] as const;
const round = (value: number | undefined) => (value === undefined ? "—" : String(Math.round(value * 1000) / 1000));

function Demo() {
  const view = useAnimatedSnapshot(controller);
  const host = useAnimationHost(controller, { pauseWhenHidden: true });
  const [size, setSize] = useState<(typeof SIZES)[number]>("960x540");
  const [zones, setZones] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [previewId, setPreviewId] = useState<string>("");
  const [cursor, setCursor] = useState(0);
  const [width, height] = size.split("x").map(Number) as [number, number];
  const { narrative, visual } = view;

  const sceneClips = project.animations.filter((clip) => clip.sceneId === narrative.sceneId);
  const previewClipDef = sceneClips.find((clip) => clip.id === previewId) ?? sceneClips[0];
  const preview = previewClipDef ? previewClip(narrative, previewClipDef, cursor) : narrative;
  const cardId = narrative.instances.find((instance) => instance.id.endsWith("-card"))?.id;
  const narrativeCard = narrative.instances.find((instance) => instance.id === cardId);
  const visualCard = visual.instances.find((instance) => instance.id === cardId);
  const previewCardX = preview.instances.find((instance) => instance.id === cardId)?.transform.x;

  const onResult = ({ activation, result }: InteractionOutcome) => {
    const detail = result.status === "ignored" ? `ignored:${result.reason}` : result.status;
    setLog((current) => [`${activation.interactionId}#${activation.activationToken} → ${detail}`, ...current].slice(0, 12));
  };

  return (
    <main className="demo">
      <header>
        <h1>{project.manifest.title}</h1>
      </header>

      <section className="stage-wrap" aria-label="Escenario del cómic" data-testid="stage-wrap" style={{ width, height }}>
        <ComicStage project={project} snapshot={visual} resolveAsset={resolveAsset} options={{ margin: 12, backgroundColor: "#15131c" }}>
          {(geometry) => (
            <InteractionLayer
              engine={engine}
              project={project}
              snapshot={narrative}
              geometry={geometry}
              debug={{ showZones: zones, showLabels: zones }}
              onResult={onResult}
            />
          )}
        </ComicStage>
      </section>

      <section className="prompts" aria-label="Interacciones" data-testid="prompts">
        <InteractionPrompts engine={engine} project={project} snapshot={narrative} onResult={onResult} />
        <AdvanceControl engine={engine} project={project} snapshot={narrative} onResult={() => undefined} />
        {narrative.status === "ended" ? <p data-testid="ended">Fin de la historia.</p> : null}
        {narrative.paused ? <p data-testid="paused">En pausa.</p> : null}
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
          <dt>escena</dt><dd data-testid="scene">{narrative.sceneId ?? "—"}</dd>
          <dt>estado</dt><dd data-testid="status">{narrative.status}</dd>
          <dt>generación</dt><dd data-testid="generation">{narrative.sceneGeneration}</dd>
          <dt>run</dt><dd data-testid="run">{narrative.runId}</dd>
          <dt>tiempo lógico (ms)</dt><dd data-testid="active-ms">{narrative.activePlayMs}</dd>
          <dt>x narrativa</dt><dd data-testid="narrative-x">{round(narrativeCard?.transform.x)}</dd>
          <dt>x proyectada</dt><dd data-testid="visual-x">{round(visualCard?.transform.x)}</dd>
          <dt>opacidad proyectada</dt><dd data-testid="visual-opacity">{round(visualCard?.transform.opacity)}</dd>
          <dt>ancho proyectado</dt><dd data-testid="visual-width">{round(visualCard?.transform.width)}</dd>
          <dt>rotación proyectada</dt><dd data-testid="visual-rotation">{round(visualCard?.transform.rotation)}</dd>
          <dt>zoom narrativa</dt><dd data-testid="narrative-zoom">{round(narrative.camera.zoom)}</dd>
          <dt>zoom proyectado</dt><dd data-testid="visual-zoom">{round(visual.camera.zoom)}</dd>
          <dt>último acierto</dt><dd data-testid="last-hit">{String(narrative.variables.lastHit ?? "")}</dd>
        </dl>
        <h2>Animaciones activas</h2>
        <ul data-testid="playbacks">
          {controller.getPlaybacks().map((playback) => (
            <li key={`${playback.clipId}:${playback.token}`} data-clip={playback.clipId} data-token={playback.token}>
              {playback.clipId} · token {playback.token} · {Math.round(playback.elapsedMs)}/{playback.durationMs} ms · pistas {playback.ownedTracks.length}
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

      <section className="preview" aria-label="Previsualización independiente">
        <h2>Cursor de previsualización (no usa el motor)</h2>
        <label>
          Clip
          <select data-testid="preview-clip" value={previewClipDef?.id ?? ""} onChange={(event) => setPreviewId(event.target.value)}>
            {sceneClips.map((clip) => (
              <option key={clip.id} value={clip.id}>{clip.id}</option>
            ))}
          </select>
        </label>
        <label>
          Cursor <output data-testid="preview-cursor">{cursor}</output>
          <input data-testid="preview-range" type="range" min="0" max={previewClipDef?.durationMs ?? 0} step="50" value={cursor} onChange={(e) => setCursor(Number(e.target.value))} />
        </label>
        <p>x en previsualización: <output data-testid="preview-x">{round(previewCardX)}</output></p>
      </section>

      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; background: #171717; color: #f5f2f8; font: 14px/1.45 system-ui, sans-serif; }
        .demo { max-width: 1240px; margin: auto; padding: 16px; display: grid; gap: 14px; }
        h1 { margin: 0; font-size: 24px; }
        h2 { margin: 12px 0 4px; font-size: 14px; }
        .stage-wrap { position: relative; max-width: 100%; border: 1px solid #494453; border-radius: 10px; overflow: hidden; }
        .prompts { display: grid; gap: 10px; align-content: start; min-height: 96px; }
        .prompts form, .prompts [role=group] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .controls, .preview { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
        .preview h2 { flex-basis: 100%; }
        .controls label, .preview label { display: grid; gap: 4px; }
        .check { display: flex !important; align-items: center; gap: 6px; }
        select, button { min-height: 34px; padding: 6px 10px; border: 1px solid #635778; border-radius: 6px; background: #302a3a; color: #fff; font: inherit; cursor: pointer; }
        button[aria-disabled=true] { opacity: .55; cursor: default; }
        button:focus-visible, input:focus-visible { outline: 3px solid #ffd166; outline-offset: 2px; }
        dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0; }
        dt { color: #b7b2c0; }
        dd { margin: 0; word-break: break-all; }
        ul, ol { margin: 0; padding-left: 20px; }
        [data-role=error] { color: #ff9b9b; margin: 0; }
      `}</style>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
