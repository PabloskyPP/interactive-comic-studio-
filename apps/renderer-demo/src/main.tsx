import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import projectData from "../../../projects/renderer-demo/project.json";
import { createEngine } from "@ics/runtime";
import { validateProject } from "@ics/schema";
import { ComicStage, createAssetResolver, useEngineSnapshot } from "@ics/renderer";
import type { Project } from "@ics/schema";

const validation = validateProject(projectData);
if (!validation.valid || !validation.project) {
  throw new Error(`Invalid renderer demo project: ${validation.diagnostics.map(({ message }) => message).join("; ")}`);
}
const project: Project = validation.project;
const engine = createEngine(project);
engine.start();
const resolveAsset = createAssetResolver(project, {
  baseUrl: new URL("/renderer-assets/", window.location.origin).href,
});

function Demo() {
  const snapshot = useEngineSnapshot(engine);
  const [dimensions, setDimensions] = useState({ width: 800, height: 450 });
  const [camera, setCamera] = useState({ zoom: 1, rotation: 0, x: 0, y: 0 });
  const [hidden, setHidden] = useState<string[]>([]);
  const [layerDimmed, setLayerDimmed] = useState(false);

  const visualProject = useMemo(
    () => ({
      ...project,
      manifest: {
        ...project.manifest,
        stage: { width: dimensions.width, height: dimensions.height },
      },
    }),
    [dimensions],
  );
  const visualSnapshot = useMemo(
    () => ({
      ...snapshot,
      camera: {
        ...snapshot.camera,
        x: dimensions.width / 2 + camera.x,
        y: dimensions.height / 2 + camera.y,
        zoom: camera.zoom,
        rotation: camera.rotation,
      },
      instances: snapshot.instances.map((instance) => ({
        ...instance,
        transform: { ...instance.transform, visible: instance.transform.visible && !hidden.includes(instance.id) },
      })),
      layerOverrides: layerDimmed && snapshot.sceneId === "composition"
        ? [{ instanceId: "hero-left", layerId: "hero-layer", opacity: 0.3 }]
        : snapshot.layerOverrides,
    }),
    [snapshot, dimensions, camera, hidden, layerDimmed],
  );
  const panelIds = snapshot.instances.map(({ id }) => id);

  return (
    <main className="demo">
      <header className="header">
        <div>
          <div className="eyebrow">ICS-003 · RENDERER DEMO</div>
          <h1>Composición de viñetas</h1>
          <p>Proyecto validado · runtime real · recursos SVG locales</p>
        </div>
        <div className="status">
          <span>{snapshot.sceneId ?? "sin escena"}</span>
          <span>generación {snapshot.sceneGeneration}</span>
          <span>run {snapshot.runId.slice(0, 8)}</span>
        </div>
      </header>

      <section className="stage-wrap" aria-label="Escenario del cómic">
        <ComicStage
          project={visualProject}
          snapshot={visualSnapshot}
          resolveAsset={resolveAsset}
          options={{ margin: 18, backgroundColor: "#252332" }}
        />
      </section>

      <section className="controls">
        <div className="control-group">
          <h2>Proyecto y runtime</h2>
          <label>
            Escenario
            <select
              value={`${dimensions.width}x${dimensions.height}`}
              onChange={(event) => {
                const [width, height] = event.target.value.split("x").map(Number);
                setDimensions({ width: width!, height: height! });
              }}
            >
              <option value="800x450">800 × 450</option>
              <option value="1000x600">1000 × 600</option>
              <option value="600x600">600 × 600</option>
            </select>
          </label>
          <button
            onClick={() => engine.send({ type: "advance", sceneGeneration: snapshot.sceneGeneration })}
          >
            Cambiar composición (runtime)
          </button>
          <small>El botón envía advance con la generación actual; no reinicia la partida.</small>
        </div>

        <div className="control-group">
          <h2>Cámara · simulación visual</h2>
          <label>
            Zoom <output>{camera.zoom.toFixed(2)}×</output>
            <input
              type="range"
              min="0.5"
              max="1.8"
              step="0.05"
              value={camera.zoom}
              onChange={(event) => setCamera({ ...camera, zoom: Number(event.target.value) })}
            />
          </label>
          <label>
            Rotación <output>{camera.rotation}°</output>
            <input
              type="range"
              min="-20"
              max="20"
              step="1"
              value={camera.rotation}
              onChange={(event) => setCamera({ ...camera, rotation: Number(event.target.value) })}
            />
          </label>
          <button onClick={() => setCamera({ zoom: 1, rotation: 0, x: 0, y: 0 })}>Centrar cámara</button>
        </div>

        <div className="control-group">
          <h2>Instancias y capas</h2>
          {panelIds.map((id) => (
            <label className="check" key={id}>
              <input
                type="checkbox"
                checked={!hidden.includes(id)}
                onChange={() => setHidden((current) =>
                  current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
                )}
              />
              {id}
            </label>
          ))}
          <button onClick={() => setLayerDimmed((value) => !value)}>
            {layerDimmed ? "Restaurar capa" : "Aplicar override de capa"}
          </button>
          <small>Las casillas y el override son una copia de simulación, no mutan el snapshot.</small>
        </div>
      </section>
      <footer>
        La etapa cambia de tamaño con la ventana. El recurso <code>missing.png</code> es intencionalmente inexistente
        para comprobar el placeholder.
      </footer>

      <style>{`
        * { box-sizing: border-box; }
        html, body, #root { margin: 0; min-width: 320px; min-height: 100%; }
        body { background: #171717; color: #f5f2f8; font: 14px/1.45 system-ui, sans-serif; }
        .demo { max-width: 1500px; margin: auto; padding: 22px clamp(14px, 3vw, 36px) 28px; }
        .header { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; margin-bottom: 16px; }
        .eyebrow { color: #c6a9ff; font-size: 11px; font-weight: 700; letter-spacing: .14em; }
        h1 { margin: 3px 0; font-size: clamp(24px, 4vw, 36px); }
        .header p, footer, small { color: #b7b2c0; }
        .header p { margin: 0; }
        .status { display: grid; text-align: right; color: #d3c4f6; font-size: 12px; }
        .stage-wrap { height: min(58vh, 620px); min-height: 260px; border: 1px solid #494453; border-radius: 12px; overflow: hidden; box-shadow: 0 16px 50px #0006; }
        .controls { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
        .control-group { display: flex; flex-direction: column; align-items: stretch; gap: 9px; padding: 14px; border: 1px solid #403c49; border-radius: 10px; background: #201e25; }
        .control-group h2 { margin: 0 0 3px; font-size: 14px; }
        label { display: grid; gap: 5px; }
        label output { float: right; color: #d2b9ff; }
        select, button { min-height: 34px; padding: 6px 9px; border: 1px solid #635778; border-radius: 6px; background: #302a3a; color: white; font: inherit; }
        button { cursor: pointer; }
        button:hover { background: #493c5c; }
        input[type=range] { width: 100%; accent-color: #b995ff; }
        .check { display: flex; align-items: center; gap: 8px; }
        .check input { accent-color: #b995ff; }
        footer { margin-top: 15px; font-size: 12px; }
        code { color: #e6d5ff; }
        @media (max-width: 760px) { .header { align-items: flex-start; flex-direction: column; } .status { text-align: left; } .controls { grid-template-columns: 1fr; } .stage-wrap { height: 45vh; } }
      `}</style>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Demo />);
