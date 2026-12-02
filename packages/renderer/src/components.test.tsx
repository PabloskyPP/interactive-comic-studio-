// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEngine, type NarrativeEngine } from "@ics/runtime";
import { validateProject, type Asset, type Bubble, type PanelDefinition } from "@ics/schema";
import projectData from "../../../projects/renderer-demo/project.json";
import { BubbleRenderer } from "./components/BubbleRenderer.js";
import { LayerRenderer } from "./components/LayerRenderer.js";
import { PanelRenderer } from "./components/PanelRenderer.js";
import { RuntimeComicStage } from "./components/RuntimeStage.js";
import { fontRegistrySize } from "./fonts/font-registry.js";
import { bubbleTypography, sanitizeAssetUrl } from "./index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const validation = validateProject(projectData);
if (!validation.valid || !validation.project) throw new Error("Invalid renderer fixture");
const project = validation.project;
const assetMap = new Map(project.assets.map((asset) => [asset.id, asset]));

class FakeFontFace {
  static instances: FakeFontFace[] = [];
  static failing = new Set<string>();
  loaded = false;
  constructor(public family: string, public source: string) {
    FakeFontFace.instances.push(this);
  }
  load(): Promise<FakeFontFace> {
    if (FakeFontFace.failing.has(this.source)) return Promise.reject(new Error("fail"));
    this.loaded = true;
    return Promise.resolve(this);
  }
}

let fontSet: Set<FakeFontFace>;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  FakeFontFace.instances = [];
  FakeFontFace.failing.clear();
  fontSet = new Set();
  vi.stubGlobal("FontFace", FakeFontFace);
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { add: (face: FakeFontFace) => fontSet.add(face), delete: (face: FakeFontFace) => fontSet.delete(face) },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const fontAsset = (id: string): Asset => ({ id, kind: "font", path: `fonts/${id}.woff2`, mime: "font/woff2" }) as Asset;
const bubble = (overrides: Partial<Bubble> = {}): Bubble => ({
  id: "same",
  rect: { x: 0, y: 0, width: 200, height: 60 },
  text: "Hola",
  fontAssetId: "f1",
  ...overrides,
});

function renderBubble(b: Bubble, assets: Asset[], url: (asset: Asset) => string | undefined, target: Root = root) {
  target.render(
    <BubbleRenderer
      bubble={b}
      variables={{}}
      assets={new Map(assets.map((asset) => [asset.id, asset]))}
      resolveAsset={url}
      showDiagnostics
    />,
  );
}

function renderTwo(
  first: { b: Bubble; url: string | undefined },
  second: { b: Bubble; url: string | undefined } | undefined,
  strict = false,
) {
  const assets = new Map([fontAsset("f1"), fontAsset("f2")].map((asset) => [asset.id, asset]));
  const resolve = (urls: Record<string, string | undefined>) => (asset: Asset) => urls[asset.id];
  const tree = (
    <>
      <BubbleRenderer bubble={first.b} variables={{}} assets={assets} resolveAsset={resolve({ f1: first.url, f2: second?.url })} showDiagnostics />
      {second ? (
        <BubbleRenderer bubble={second.b} variables={{}} assets={assets} resolveAsset={resolve({ f1: first.url, f2: second.url })} showDiagnostics />
      ) : null}
    </>
  );
  root.render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const families = () => [...container.querySelectorAll<HTMLElement>("[data-bubble-id]")].map((el) => el.style.fontFamily);

describe("custom font lifecycle", () => {
  it("does not collide when bubbles with the same id use different fonts", async () => {
    await act(async () => renderTwo(
      { b: bubble({ fontAssetId: "f1" }), url: "https://x.test/a.woff2" },
      { b: bubble({ fontAssetId: "f2" }), url: "https://x.test/b.woff2" },
    ));
    await flush();
    const [a, b] = families();
    expect(a).toMatch(/^"ics-font-\d+"/);
    expect(b).toMatch(/^"ics-font-\d+"/);
    expect(a).not.toBe(b);
    expect(fontSet.size).toBe(2);
  });

  it("shares one face between instances and keeps it until the last one unmounts", async () => {
    const url = "https://x.test/a.woff2";
    await act(async () => root.render(
      <>
        {[0, 1].map((key) => (
          <BubbleRenderer key={key} bubble={bubble()} variables={{}} assets={new Map([["f1", fontAsset("f1")]])} resolveAsset={() => url} showDiagnostics />
        ))}
      </>,
    ));
    await flush();
    expect(new Set(families()).size).toBe(1);
    expect(fontSet.size).toBe(1);
    await act(async () => root.render(
      <BubbleRenderer bubble={bubble()} variables={{}} assets={new Map([["f1", fontAsset("f1")]])} resolveAsset={() => url} showDiagnostics />,
    ));
    await flush();
    expect(fontSet.size).toBe(1);
    expect(families()[0]).toMatch(/^"ics-font-\d+"/);
    await act(async () => root.render(null));
    expect(fontSet.size).toBe(0);
    expect(fontRegistrySize()).toBe(0);
  });

  it("replaces the face when the URL changes and falls back on load errors", async () => {
    await act(async () => renderBubble(bubble(), [fontAsset("f1")], () => "https://x.test/a.woff2"));
    await flush();
    const first = families()[0];
    await act(async () => renderBubble(bubble(), [fontAsset("f1")], () => "https://x.test/b.woff2"));
    await flush();
    expect(families()[0]).not.toBe(first);
    expect(fontSet.size).toBe(1);
    FakeFontFace.failing.add('url("https://x.test/bad.woff2")');
    await act(async () => renderBubble(bubble(), [fontAsset("f1")], () => "https://x.test/bad.woff2"));
    await flush();
    expect(families()[0]).toContain("Arial");
    expect(fontSet.size).toBe(0);
  });

  it("is compatible with React StrictMode", async () => {
    await act(async () => renderTwo({ b: bubble(), url: "https://x.test/a.woff2" }, undefined, true));
    await flush();
    expect(families()[0]).toMatch(/^"ics-font-\d+"/);
    expect(fontSet.size).toBe(1);
    await act(async () => root.render(null));
    expect(fontSet.size).toBe(0);
    expect(fontRegistrySize()).toBe(0);
  });
});

describe("asset URL safety", () => {
  it("accepts only trusted protocols and relative URLs", () => {
    for (const ok of ["https://a.test/x.png", "http://a.test/x.png", "blob:https://a.test/uuid", "assets/x.png", "/x.png"]) {
      expect(sanitizeAssetUrl(ok)).toBe(ok);
    }
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\nscript:alert(1)", " javascript:1", "data:image/svg+xml,<svg/>", "vbscript:x", "file:///etc/passwd", "//evil.test/x.png", "https:\\\\evil", "", undefined]) {
      expect(sanitizeAssetUrl(bad)).toBeUndefined();
    }
  });

  it("never renders unsafe URLs from a custom resolver", async () => {
    const layer = project.panels[0]!.layers[0]!;
    const unsafe = () => "javascript:alert(1)";
    await act(async () => root.render(
      <>
        <LayerRenderer layer={layer} asset={project.assets[0]} resolveAsset={unsafe} opacity={1} visible showDiagnostics />
        <BubbleRenderer bubble={bubble({ backgroundAssetId: "sky", fontAssetId: "f1" })} variables={{}}
          assets={new Map([["sky", project.assets[0]!], ["f1", fontAsset("f1")]])} resolveAsset={unsafe} showDiagnostics />
      </>,
    ));
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.querySelector("[data-asset-missing]")).not.toBeNull();
    expect(FakeFontFace.instances).toHaveLength(0);
  });

  it("treats a throwing resolver as a missing asset", async () => {
    await act(async () => root.render(
      <LayerRenderer layer={project.panels[0]!.layers[0]!} asset={project.assets[0]} resolveAsset={() => { throw new Error("x"); }} opacity={1} visible showDiagnostics />,
    ));
    expect(container.querySelector("[data-asset-missing]")).not.toBeNull();
  });
});

describe("image failures", () => {
  it("falls back to a placeholder when an image fails to load", async () => {
    await act(async () => root.render(
      <LayerRenderer layer={project.panels[0]!.layers[0]!} asset={project.assets[0]} resolveAsset={() => "https://x.test/sky.svg"} opacity={1} visible showDiagnostics />,
    ));
    const img = container.querySelector("img")!;
    expect(img).not.toBeNull();
    await act(async () => { img.dispatchEvent(new Event("error")); });
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Recurso no disponible");
  });

  it("falls back to the default balloon when a bubble background fails", async () => {
    await act(async () => renderBubble(bubble({ backgroundAssetId: "bg", fontAssetId: undefined as never }), [project.assets.find((a) => a.kind === "image")!].map((a) => ({ ...a, id: "bg" })), () => "https://x.test/bg.svg"));
    const img = container.querySelector("img")!;
    await act(async () => { img.dispatchEvent(new Event("error")); });
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("RuntimeComicStage", () => {
  let observers: Array<{ observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; cb: () => void }>;

  beforeEach(() => {
    observers = [];
    vi.stubGlobal("ResizeObserver", class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(public cb: () => void) {
        observers.push(this);
      }
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 800, height: 450, left: 0, top: 0, right: 800, bottom: 450, x: 0, y: 0, toJSON: () => ({}),
    });
  });

  afterEach(() => vi.restoreAllMocks());

  const counted = (engine: NarrativeEngine) => {
    const counts = { subscribed: 0, unsubscribed: 0 };
    const subscribe = engine.subscribe.bind(engine);
    engine.subscribe = (listener) => {
      counts.subscribed += 1;
      const off = subscribe(listener);
      return () => {
        counts.unsubscribed += 1;
        off();
      };
    };
    return counts;
  };
  const stage = (engine: NarrativeEngine) => (
    <RuntimeComicStage project={project} engine={engine} resolveAsset={() => undefined} />
  );

  it("mounts, updates after a scene change, and unsubscribes and disconnects on unmount", async () => {
    const engine = createEngine(project);
    engine.start();
    const counts = counted(engine);
    await act(async () => root.render(stage(engine)));
    expect(container.querySelectorAll("[data-instance-id]")).toHaveLength(3);
    expect(counts.subscribed).toBe(1);
    expect(observers).toHaveLength(1);
    await act(async () => { engine.send({ type: "advance", sceneGeneration: engine.getSnapshot().sceneGeneration }); });
    expect(container.querySelectorAll("[data-instance-id]")).toHaveLength(1);
    await act(async () => root.render(null));
    expect(counts.unsubscribed).toBe(counts.subscribed);
    expect(observers[0]!.disconnect).toHaveBeenCalled();
  });

  it("switches engines and releases the previous subscription", async () => {
    const a = createEngine(project);
    a.start();
    const b = createEngine(project);
    b.start();
    b.send({ type: "advance", sceneGeneration: b.getSnapshot().sceneGeneration });
    const countsA = counted(a);
    const countsB = counted(b);
    await act(async () => root.render(stage(a)));
    expect(container.querySelectorAll("[data-instance-id]")).toHaveLength(3);
    await act(async () => root.render(stage(b)));
    expect(container.querySelectorAll("[data-instance-id]")).toHaveLength(1);
    expect(countsA.unsubscribed).toBe(countsA.subscribed);
    expect(countsB.subscribed - countsB.unsubscribed).toBe(1);
  });

  it("works under StrictMode without leaking subscriptions or observers", async () => {
    const engine = createEngine(project);
    engine.start();
    const counts = counted(engine);
    await act(async () => root.render(<StrictMode>{stage(engine)}</StrictMode>));
    expect(container.querySelectorAll("[data-instance-id]")).toHaveLength(3);
    expect(counts.subscribed - counts.unsubscribed).toBe(1);
    await act(async () => root.render(null));
    expect(counts.unsubscribed).toBe(counts.subscribed);
    expect(observers.every(({ disconnect }) => disconnect.mock.calls.length > 0)).toBe(true);
  });

  it("recomputes the viewport when the observer fires", async () => {
    const engine = createEngine(project);
    engine.start();
    await act(async () => root.render(stage(engine)));
    const virtual = () => container.querySelector<HTMLElement>("[data-virtual-stage]")!;
    expect(virtual().style.width).toBe("800px");
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({
      width: 400, height: 450, left: 0, top: 0, right: 400, bottom: 450, x: 0, y: 0, toJSON: () => ({}),
    });
    await act(async () => observers[0]!.cb());
    expect(virtual().style.width).toBe("400px");
  });
});

describe("bubble text and typography", () => {
  const render = (text: string, variables: Record<string, string | number | boolean>, rect = { x: 0, y: 0, width: 200, height: 60 }) =>
    act(async () => root.render(
      <BubbleRenderer bubble={bubble({ text, rect, fontAssetId: undefined as never })} variables={variables} assets={assetMap} resolveAsset={() => undefined} showDiagnostics />,
    ));

  it("renders string, number, zero, boolean, false and empty values", async () => {
    await render("{{s}}|{{n}}|{{z}}|{{t}}|{{f}}|{{e}}|", { s: "Luz", n: 42, z: 0, t: true, f: false, e: "" });
    expect(container.querySelector("[data-bubble-text]")!.textContent).toBe("Luz|42|0|true|false||");
    expect(container.querySelector("[data-missing-variables]")).toBeNull();
  });

  it("scales font size and padding with the bubble and keeps text inside", async () => {
    expect(bubbleTypography(200, 60)).toMatchObject({ fontSize: 13.2, lineHeight: 1.2 });
    expect(bubbleTypography(200, 60).padding).toBeCloseTo(4.8);
    expect(bubbleTypography(1000, 400).fontSize).toBeCloseTo(88);
    expect(bubbleTypography(40, 10).fontSize).toBe(6);
    expect(bubbleTypography(5000, 5000).fontSize).toBe(96);
    expect(bubbleTypography(Number.NaN, 10).fontSize).toBe(6);
    await render("Supercalifragilisticoespialidosoextremadamentelargo", {}, { x: 0, y: 0, width: 80, height: 40 });
    const el = container.querySelector<HTMLElement>("[data-bubble-id]")!;
    expect(el.style.overflow).toBe("hidden");
    expect(el.style.overflowWrap).toBe("anywhere");
    expect(el.style.whiteSpace).toBe("pre-wrap");
    expect(el.style.fontSize).toBe("7.2px");
  });

  it("gives equal-looking proportions for bubbles on panels of different resolutions", () => {
    const low = bubbleTypography(100, 30);
    const high = bubbleTypography(1000, 300);
    expect(high.fontSize / low.fontSize).toBeCloseTo(10);
    expect(high.padding / low.padding).toBeCloseTo(10);
  });
});

describe("panel with duplicate bubble ids across definitions", () => {
  it("renders two panel definitions whose bubbles share an id", async () => {
    const snapshot = createEngine(project).start();
    const assets = new Map<string, Asset>([...assetMap, ["f1", fontAsset("f1")], ["f2", fontAsset("f2")]]);
    const defs: PanelDefinition[] = [
      { id: "p1", width: 100, height: 100, layers: [], bubbles: [bubble({ fontAssetId: "f1" })] },
      { id: "p2", width: 1920, height: 1080, layers: [], bubbles: [bubble({ fontAssetId: "f2", rect: { x: 0, y: 0, width: 800, height: 300 } })] },
    ];
    const instance = snapshot.instances[0]!;
    await act(async () => root.render(
      <>
        {defs.map((definition) => (
          <PanelRenderer key={definition.id} instance={instance} definition={definition} snapshot={snapshot} assets={assets}
            resolveAsset={(asset) => `https://x.test/${asset.id}.woff2`} showDiagnostics />
        ))}
      </>,
    ));
    await flush();
    const [a, b] = families();
    expect(a).not.toBe(b);
    expect(fontSet.size).toBe(2);
  });
});
