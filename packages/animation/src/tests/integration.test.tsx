// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ComicStage } from "@ics/renderer";
import { InteractionLayer } from "@ics/interactions";
import { FakeClock, createEngine } from "@ics/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAnimationController, useAnimatedSnapshot, useAnimationHost, type AnimationController } from "../index.js";
import { ManualScheduler, clipOf, instance, makeProject, onEnter, play, scene, track } from "./fixtures.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe = vi.fn();
    disconnect = vi.fn();
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 100, height: 100, left: 0, top: 0, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = { id: "hit", type: "click", instanceId: "a-box", zone: { x: 0, y: 0, width: 50, height: 50 }, label: "Hit", initiallyEnabled: true };

function build(withClip: boolean) {
  const project = makeProject(
    [scene("a", { instances: [instance("a-box")], interactions: [click], rules: [onEnter("e", withClip ? [play("c")] : [])] })],
    withClip ? [clipOf("c", [track({ kind: "panel", instanceId: "a-box", property: "x" }, 0, 40)], 100)] : [],
  );
  const clock = new FakeClock();
  const engine = createEngine(project, { clock });
  const controller = createAnimationController(engine, project, { scheduler: new ManualScheduler() });
  engine.start();
  return { project, clock, engine, controller };
}

function Harness({ controller, project }: { controller: AnimationController; project: ReturnType<typeof build>["project"] }) {
  const view = useAnimatedSnapshot(controller);
  useAnimationHost(controller, { scheduler: new ManualScheduler(), pauseWhenHidden: false });
  return (
    <ComicStage project={project} snapshot={view.visual} resolveAsset={() => undefined}>
      {(geometry) => (
        <InteractionLayer
          engine={controller.engine}
          project={project}
          snapshot={view.narrative}
          geometry={geometry}
          debug={{ showZones: true }}
        />
      )}
    </ComicStage>
  );
}

const zonePoints = () => container.querySelector("[data-zone-id='hit'] polygon")?.getAttribute("points");

describe("animation + renderer + interactions", () => {
  it("renders and hit-tests without any animation", () => {
    const { project, controller } = build(false);
    act(() => root.render(<StrictMode><Harness controller={controller} project={project} /></StrictMode>));
    expect(container.querySelector("[data-testid='comic-stage']")).not.toBeNull();
    expect(zonePoints()).toBeTruthy();
    controller.dispose();
  });

  it("moves the visual stage and the hotspot together while the narrative snapshot stays put", () => {
    const { project, clock, controller } = build(true);
    act(() => root.render(<StrictMode><Harness controller={controller} project={project} /></StrictMode>));
    const before = zonePoints();
    expect(before).toBeTruthy();
    clock.advance(50);
    act(() => controller.frame());
    const mid = zonePoints();
    expect(mid).not.toBe(before);
    expect(controller.getView().narrative.instances[0]!.transform.x).toBe(0);
    expect(controller.getView().visual.instances[0]!.transform.x).toBeCloseTo(20);
    clock.advance(100);
    act(() => controller.frame());
    expect(controller.engine.getSnapshot().instances[0]!.transform.x).toBe(40);
    expect(zonePoints()).not.toBe(mid);
    controller.dispose();
  });
});
