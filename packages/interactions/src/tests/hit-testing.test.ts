import { computeStageGeometry, type StageGeometry } from "@ics/renderer";
import type { Camera, PanelDefinition, PanelInstance } from "@ics/schema";
import { describe, expect, it } from "vitest";
import {
  clipRectToBounds,
  hitTestClick,
  pointInRect,
  zoneToViewportQuad,
  type ClickZoneCandidate,
} from "../geometry/hit-testing.js";

const panels = [
  { id: "p", width: 400, height: 300 },
  { id: "full", width: 1280, height: 720 },
] as unknown as PanelDefinition[];

const instance = (
  id: string,
  panelId: string,
  transform: Partial<PanelInstance["transform"]> = {},
): PanelInstance =>
  ({
    id,
    panelId,
    transform: { x: 0, y: 0, width: 400, height: 300, rotation: 0, opacity: 1, zIndex: 0, visible: true, ...transform },
  }) as PanelInstance;

const identity: Camera = { x: 640, y: 360, zoom: 1, rotation: 0 };

function geometry(instances: PanelInstance[], camera: Camera = identity, container = { width: 1280, height: 720 }): StageGeometry {
  return computeStageGeometry({ container, stage: { width: 1280, height: 720 }, camera, instances, panels });
}
const zone = (interactionId: string, instanceId: string, order: number, rect = { x: 0, y: 0, width: 400, height: 300 }): ClickZoneCandidate => ({
  interactionId,
  instanceId,
  order,
  zone: rect,
});
const rect = { left: 0, top: 0 };
const hit = (g: StageGeometry, zones: ClickZoneCandidate[], x: number, y: number) =>
  hitTestClick({ x, y }, rect, g, zones)?.interactionId;

describe("rect helpers", () => {
  it("treats rectangle edges as inside", () => {
    expect(pointInRect({ x: 10, y: 10 }, { x: 10, y: 10, width: 5, height: 5 })).toBe(true);
    expect(pointInRect({ x: 15, y: 15 }, { x: 10, y: 10, width: 5, height: 5 })).toBe(true);
    expect(pointInRect({ x: 15.01, y: 12 }, { x: 10, y: 10, width: 5, height: 5 })).toBe(false);
  });
  it("clips zones to the panel and drops empty ones", () => {
    expect(clipRectToBounds({ x: -10, y: -10, width: 30, height: 30 }, 100, 100)).toEqual({ x: 0, y: 0, width: 20, height: 20 });
    expect(clipRectToBounds({ x: 200, y: 0, width: 10, height: 10 }, 100, 100)).toBeUndefined();
    expect(clipRectToBounds({ x: 100, y: 0, width: 10, height: 10 }, 100, 100)).toBeUndefined();
  });
});

describe("hitTestClick", () => {
  const a = instance("a", "p", { x: 100, y: 100 });

  it("hits inside and misses outside a panel", () => {
    const g = geometry([a]);
    expect(hit(g, [zone("za", "a", 0)], 300, 250)).toBe("za");
    expect(hit(g, [zone("za", "a", 0)], 50, 50)).toBeUndefined();
  });

  it("respects the zone rectangle inside the panel", () => {
    const g = geometry([a]);
    const zones = [zone("za", "a", 0, { x: 0, y: 0, width: 50, height: 50 })];
    expect(hit(g, zones, 120, 120)).toBe("za");
    expect(hit(g, zones, 300, 250)).toBeUndefined();
  });

  it("ignores zones outside the panel bounds", () => {
    const g = geometry([a]);
    expect(hit(g, [zone("za", "a", 0, { x: 500, y: 0, width: 50, height: 50 })], 300, 250)).toBeUndefined();
  });

  it("follows panel rotation", () => {
    const rotated = instance("r", "p", { x: 440, y: 210, rotation: 90 });
    const g = geometry([rotated]);
    // Centre stays at (640,360); a 90deg rotation swaps the extents: 300 wide, 400 tall.
    expect(hit(g, [zone("zr", "r", 0)], 640, 540)).toBe("zr");
    expect(hit(g, [zone("zr", "r", 0)], 640 + 190, 360)).toBeUndefined();
  });

  it("follows the camera zoom and rotation used by the renderer", () => {
    const camera: Camera = { x: 640, y: 360, zoom: 2, rotation: 0 };
    const centred = instance("c", "p", { x: 440, y: 210 });
    const g = geometry([centred], camera);
    expect(hit(g, [zone("zc", "c", 0)], 640 + 350, 360)).toBe("zc");
    expect(hit(g, [zone("zc", "c", 0)], 640 + 410, 360)).toBeUndefined();
  });

  it("topmost panel blocks the ones below even when it has no zone there", () => {
    const below = instance("below", "p", { x: 100, y: 100, zIndex: 0 });
    const above = instance("above", "p", { x: 100, y: 100, zIndex: 1 });
    const g = geometry([below, above]);
    expect(hit(g, [zone("zb", "below", 0)], 200, 200)).toBeUndefined();
    expect(hit(g, [zone("zb", "below", 0), zone("zt", "above", 1)], 200, 200)).toBe("zt");
  });

  it("uses declaration order as the stacking tie-breaker", () => {
    const first = instance("first", "p", { x: 100, y: 100 });
    const second = instance("second", "p", { x: 100, y: 100 });
    const g = geometry([first, second]);
    expect(hit(g, [zone("z1", "first", 0), zone("z2", "second", 1)], 200, 200)).toBe("z2");
  });

  it("lets lower panels through hidden or fully transparent panels", () => {
    const below = instance("below", "p", { x: 100, y: 100 });
    const hidden = instance("hidden", "p", { x: 100, y: 100, zIndex: 1, visible: false });
    const clear = instance("clear", "p", { x: 100, y: 100, zIndex: 2, opacity: 0 });
    const g = geometry([below, hidden, clear]);
    expect(hit(g, [zone("zb", "below", 0)], 200, 200)).toBe("zb");
  });

  it("resolves overlapping zones in a panel by declaration order", () => {
    const g = geometry([a]);
    const zones = [zone("late", "a", 5), zone("early", "a", 1)];
    expect(hit(g, zones, 200, 200)).toBe("early");
  });

  it("ignores clicks in the letterbox bands and outside the stage", () => {
    const full = instance("full", "full", { x: 0, y: 0, width: 1280, height: 720 });
    const g = geometry([full], identity, { width: 1100, height: 700 });
    const zones = [zone("zf", "full", 0, { x: 0, y: 0, width: 1280, height: 720 })];
    expect(hit(g, zones, 550, 350)).toBe("zf");
    expect(hit(g, zones, 550, 5)).toBeUndefined();
    expect(hit(g, zones, -5, 350)).toBeUndefined();
  });

  it("accounts for the container's client offset", () => {
    const g = geometry([a]);
    const zones = [zone("za", "a", 0)];
    expect(hitTestClick({ x: 350, y: 300 }, { left: 50, top: 50 }, g, zones)?.interactionId).toBe("za");
    expect(hitTestClick({ x: 350, y: 300 }, { left: 0, top: 0 }, g, zones)?.interactionId).toBe("za");
    expect(hitTestClick({ x: 120, y: 120 }, { left: 50, top: 50 }, g, zones)).toBeUndefined();
  });
});

describe("zoneToViewportQuad", () => {
  it("yields four corners matching the panel position and nothing for empty zones", () => {
    const g = geometry([instance("a", "p", { x: 100, y: 100 })]);
    const quad = zoneToViewportQuad(zone("z", "a", 0, { x: 0, y: 0, width: 400, height: 300 }), g)!;
    expect(quad).toHaveLength(4);
    expect(quad[0]!.x).toBeCloseTo(100);
    expect(quad[0]!.y).toBeCloseTo(100);
    expect(quad[2]!.x).toBeCloseTo(500);
    expect(zoneToViewportQuad(zone("z", "a", 0, { x: 900, y: 0, width: 5, height: 5 }), g)).toBeUndefined();
  });
});
