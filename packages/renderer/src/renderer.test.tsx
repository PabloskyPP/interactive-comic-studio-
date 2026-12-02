import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createEngine } from "@ics/runtime";
import { validateProject } from "@ics/schema";
import projectData from "../../../projects/renderer-demo/project.json";
import {
  cameraMatrix,
  clientToStage,
  clientToPanel,
  createAssetResolver,
  containViewport,
  interpolateText,
  panelMatrix,
  panelToClient,
  stableZOrder,
  transformPoint,
} from "./index.js";
import { PanelRenderer } from "./components/PanelRenderer.js";
import { LayerRenderer } from "./components/LayerRenderer.js";

const validation = validateProject(projectData);
if (!validation.valid || !validation.project) {
  throw new Error(`Renderer fixture is invalid: ${validation.diagnostics.map(({ path, message }) => `${path}: ${message}`).join("; ")}`);
}
const project = validation.project;

describe("renderer geometry", () => {
  it("uses contain scaling with margins, letterboxing and zero-size containers", () => {
    expect(containViewport(1000, 800, 800, 450, 20)).toEqual({
      offsetX: 20,
      offsetY: 130,
      scale: 1.2,
      width: 1000,
      height: 800,
    });
    expect(containViewport(0, 0, 800, 450).scale).toBe(0);
    expect(containViewport(100, 100, 0, 450).scale).toBe(0);
    expect(containViewport(Number.NaN, Number.POSITIVE_INFINITY, 800, 450).scale).toBe(0);
  });

  it("keeps the neutral camera centered on the virtual stage", () => {
    const center = transformPoint(cameraMatrix({ x: 400, y: 225, zoom: 1, rotation: 0 }, 800, 450), {
      x: 400,
      y: 225,
    });
    expect(center.x).toBeCloseTo(400);
    expect(center.y).toBeCloseTo(225);
  });

  it("orders equal z-indices by declaration order", () => {
    const items = [{ id: "front", zIndex: 2 }, { id: "first", zIndex: 1 }, { id: "second", zIndex: 1 }];
    expect(stableZOrder(items).map(({ id }) => id)).toEqual(["first", "second", "front"]);
  });

  it("rotates a panel around its center", () => {
    const instance = project.scenes[0]!.instances[0]!;
    const definition = project.panels.find(({ id }) => id === instance.panelId)!;
    const center = transformPoint(
      panelMatrix(instance.transform, definition.width, definition.height),
      { x: definition.width / 2, y: definition.height / 2 },
    );
    expect(center.x).toBeCloseTo(instance.transform.x + instance.transform.width / 2);
    expect(center.y).toBeCloseTo(instance.transform.y + instance.transform.height / 2);
  });

  it("round-trips client points through a rotated camera and non-uniform panel scale", () => {
    const viewport = containViewport(1100, 700, 800, 450, 15);
    const panel = project.scenes[0]!.instances[1]!;
    const definition = project.panels.find(({ id }) => id === panel.panelId)!;
    const camera = { x: 365, y: 240, zoom: 1.35, rotation: 17 };
    const local = { x: 83, y: 61 };
    const client = panelToClient(
      local,
      { left: 90, top: 45 },
      panel.transform,
      definition.width,
      definition.height,
      camera,
      800,
      450,
      viewport,
    );
    const recovered = clientToPanel(
      client,
      { left: 90, top: 45 },
      panel.transform,
      definition.width,
      definition.height,
      camera,
      800,
      450,
      viewport,
    );
    expect(recovered?.x).toBeCloseTo(local.x, 8);
    expect(recovered?.y).toBeCloseTo(local.y, 8);
  });

  it("converts browser coordinates to virtual stage coordinates including letterboxing", () => {
    const viewport = containViewport(1000, 800, 800, 450, 20);
    expect(clientToStage({ x: 120, y: 180 }, { left: 100, top: 50 }, viewport)).toEqual({
      x: 0,
      y: 0,
    });
    expect(clientToStage({ x: 90, y: 50 }, { left: 90, top: 50 }, { ...viewport, scale: 0 })).toBeUndefined();
  });
});

describe("safe text and assets", () => {
  it("interpolates scalar values once and preserves unknown markers", () => {
    expect(interpolateText("{{zero}}/{{no}}/{{blank}}/{{nested}}", {
      zero: 0,
      no: false,
      blank: "",
      nested: "{{zero}}",
    })).toEqual({
      text: "0/false//{{zero}}",
      missingVariables: [],
    });
    expect(interpolateText("{{__proto__}}", {})).toEqual({
      text: "{{__proto__}}",
      missingVariables: ["__proto__"],
    });
  });

  it("resolves only registered safe relative assets on an allowed origin", () => {
    const resolve = createAssetResolver(project, { baseUrl: "https://assets.example.test/comic/" });
    expect(resolve(project.assets[0]!)).toBe(
      "https://assets.example.test/comic/assets/sky.svg",
    );
    expect(resolve({ ...project.assets[0]!, path: "../outside.svg" })).toBeUndefined();
    expect(resolve({ ...project.assets[0]!, kind: "audio" })).toBeUndefined();
    expect(() => createAssetResolver(project, { baseUrl: "javascript:alert(1)" })).toThrow();
    const rejectedOrigin = createAssetResolver(project, {
      baseUrl: "https://assets.example.test/comic/",
      allowedOrigins: ["https://other.example.test"],
    });
    expect(rejectedOrigin({ ...project.assets[0]!, path: "https://other.example.test/file.svg" })).toBeUndefined();
  });
});

describe("renderer and runtime integration", () => {
  it("renders independent instances, plain escaped text, and instance-scoped layer overrides", () => {
    const engine = createEngine(project);
    const initial = engine.start();
    const unsafeBubble = {
      ...project.panels[0]!.bubbles[0]!,
      text: "<img src=x onerror=alert(1)> {{heroName}}",
    };
    const definition = { ...project.panels[0]!, bubbles: [unsafeBubble] };
    const snapshot = {
      ...initial,
      layerOverrides: [{ instanceId: "hero-left", layerId: "hero-layer", opacity: 0.25 }],
    };
    const markup = initial.instances
      .filter(({ panelId }) => panelId === definition.id)
      .map((instance) => (
        <PanelRenderer
          key={instance.id}
          instance={instance}
          definition={definition}
          snapshot={snapshot}
          assets={new Map(project.assets.map((asset) => [asset.id, asset]))}
          resolveAsset={() => "/asset.svg"}
          showDiagnostics
        />
      ))
      .map((element) => renderToStaticMarkup(element))
      .join("");

    expect(markup.match(/data-instance-id=/g)).toHaveLength(2);
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt; Luz");
    expect(markup).not.toContain("<img src=x onerror");
    expect(markup.match(/opacity:0\.25/g)).toHaveLength(1);
    expect(initial.instances).toHaveLength(3);
    expect(Object.isFrozen(initial.instances)).toBe(true);

    let updatedScene: string | undefined;
    const unsubscribe = engine.subscribe((next) => {
      updatedScene = next.sceneId;
    });
    engine.send({ type: "advance", sceneGeneration: initial.sceneGeneration });
    unsubscribe();
    expect(updatedScene).toBe("after");
    expect(engine.getSnapshot().instances).toHaveLength(1);
  });

  it("renders a non-blocking placeholder when a registered image is unavailable", () => {
    const layer = project.panels[0]!.layers[0]!;
    const markup = renderToStaticMarkup(
      <LayerRenderer
        layer={layer}
        asset={project.assets[0]}
        resolveAsset={() => undefined}
        opacity={1}
        visible
        showDiagnostics
      />,
    );
    expect(markup).toContain('data-asset-missing="true"');
    expect(markup).toContain("Recurso no disponible");
  });
});
