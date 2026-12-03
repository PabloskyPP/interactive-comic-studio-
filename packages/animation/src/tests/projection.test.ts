import { describe, expect, it } from "vitest";
import { createEngine, FakeClock } from "@ics/runtime";
import { evaluateClip, previewClip, projectVisualSnapshot, trackKey, type AnimatedValue } from "../index.js";
import { clipOf, instance, makeProject, onEnter, scene, track } from "./fixtures.js";

const snapshotOf = (instances: unknown[] = [instance("a"), instance("b")]) => {
  const project = makeProject([scene("s", { instances, rules: [onEnter("e", [])] })]);
  return createEngine(project, { clock: new FakeClock() }).start();
};
const value = (target: AnimatedValue["target"], v: number): AnimatedValue => ({ key: trackKey(target), target, value: v });

describe("projectVisualSnapshot", () => {
  it("returns the same reference when nothing is animated or nothing applies", () => {
    const narrative = snapshotOf();
    expect(projectVisualSnapshot(narrative, [])).toBe(narrative);
    expect(projectVisualSnapshot(narrative, [value({ kind: "panel", instanceId: "ghost", property: "x" }, 5)])).toBe(narrative);
  });

  it("applies every animable property without touching the narrative snapshot", () => {
    const narrative = snapshotOf();
    const before = JSON.stringify(narrative);
    const visual = projectVisualSnapshot(narrative, [
      value({ kind: "panel", instanceId: "a", property: "x" }, 11),
      value({ kind: "panel", instanceId: "a", property: "y" }, 12),
      value({ kind: "panel", instanceId: "a", property: "width" }, 13),
      value({ kind: "panel", instanceId: "a", property: "height" }, 14),
      value({ kind: "panel", instanceId: "a", property: "rotation" }, 360),
      value({ kind: "panel", instanceId: "a", property: "opacity" }, 0.5),
      value({ kind: "camera", property: "x" }, 1),
      value({ kind: "camera", property: "y" }, 2),
      value({ kind: "camera", property: "zoom" }, 3),
      value({ kind: "camera", property: "rotation" }, 4),
    ]);
    expect(JSON.stringify(narrative)).toBe(before);
    expect(visual).not.toBe(narrative);
    expect(visual.instances[0]!.transform).toMatchObject({ x: 11, y: 12, width: 13, height: 14, rotation: 360, opacity: 0.5, zIndex: 0, visible: true });
    expect(visual.camera).toEqual({ x: 1, y: 2, zoom: 3, rotation: 4 });
    // Other instances and non-animated fields are shared, not copied or altered.
    expect(visual.instances[1]).toBe(narrative.instances[1]);
    expect(visual.runId).toBe(narrative.runId);
    expect(visual.sceneGeneration).toBe(narrative.sceneGeneration);
  });

  it("keeps instances of one definition isolated", () => {
    const narrative = snapshotOf();
    const visual = projectVisualSnapshot(narrative, [value({ kind: "panel", instanceId: "b", property: "x" }, 99)]);
    expect(visual.instances[0]!.transform.x).toBe(0);
    expect(visual.instances[1]!.transform.x).toBe(99);
  });

  it("preserves existing layer override fields and adds missing ones", () => {
    const project = makeProject([
      scene("s", {
        instances: [instance("a")],
        rules: [onEnter("e", [{ type: "layer.patch", instanceId: "a", layerId: "layer", patch: { visible: false } }])],
      }),
    ]);
    const narrative = createEngine(project, { clock: new FakeClock() }).start();
    expect(narrative.layerOverrides).toEqual([{ instanceId: "a", layerId: "layer", visible: false }]);
    const visual = projectVisualSnapshot(narrative, [value({ kind: "layer", instanceId: "a", layerId: "layer", property: "opacity" }, 0.3)]);
    expect(visual.layerOverrides).toEqual([{ instanceId: "a", layerId: "layer", visible: false, opacity: 0.3 }]);
    const other = projectVisualSnapshot(narrative, [value({ kind: "layer", instanceId: "a", layerId: "other", property: "opacity" }, 0.1)]);
    expect(other.layerOverrides).toHaveLength(2);
    expect(narrative.layerOverrides).toHaveLength(1);
  });

  it("previews a clip at any cursor without an engine", () => {
    const narrative = snapshotOf();
    const clip = clipOf("c", [track({ kind: "panel", instanceId: "a", property: "x" }, 0, 100), track({ kind: "panel", instanceId: "a", property: "opacity" }, 1, 0)], 100, "s");
    expect(previewClip(narrative, clip as never, 50).instances[0]!.transform).toMatchObject({ x: 50, opacity: 0.5 });
    expect(previewClip(narrative, clip as never, 500).instances[0]!.transform.x).toBe(100);
    expect(evaluateClip(clip as never, 0).values[0]!.value).toBe(0);
    expect(narrative.instances[0]!.transform.x).toBe(0);
  });
});
