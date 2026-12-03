import { describe, expect, it } from "vitest";
import { applyEasing, clamp01, evaluateClip, evaluateTrack, trackKey, validateTrack, type AnimationClip, type AnimationTrack } from "../index.js";

const target = { kind: "panel", instanceId: "hero", property: "x" } as const;
const track = (keyframes: AnimationTrack["keyframes"], t: AnimationTrack["target"] = target): AnimationTrack => ({ target: t, keyframes });

describe("easing curves", () => {
  it.each([
    ["linear", 0.25, 0.25],
    ["easeIn", 0.5, 0.25],
    ["easeOut", 0.5, 0.75],
    ["easeInOut", 0.25, 0.125],
    ["easeInOut", 0.75, 0.875],
    ["easeInOut", 0.5, 0.5],
  ] as const)("%s at %d", (name, t, expected) => {
    expect(applyEasing(name, t)).toBeCloseTo(expected, 12);
  });

  it("fixes the endpoints and normalizes t", () => {
    for (const name of ["linear", "easeIn", "easeOut", "easeInOut"] as const) {
      expect(applyEasing(name, 0)).toBe(0);
      expect(applyEasing(name, 1)).toBe(1);
      expect(applyEasing(name, -3)).toBe(0);
      expect(applyEasing(name, 7)).toBe(1);
      expect(applyEasing(name, Number.NaN)).toBe(0);
    }
    expect(clamp01(0.4)).toBe(0.4);
  });
});

describe("track evaluation", () => {
  const issueExample = track([
    { atMs: 0, value: -400, easing: "linear" },
    { atMs: 1000, value: 100, easing: "easeOut" },
    { atMs: 2000, value: 200, easing: "easeInOut" },
  ]);

  it("returns exact values at keyframes and the first value for negative times", () => {
    expect(evaluateTrack(issueExample, 0)).toBe(-400);
    expect(evaluateTrack(issueExample, -50)).toBe(-400);
    expect(evaluateTrack(issueExample, 1000)).toBe(100);
    expect(evaluateTrack(issueExample, 2000)).toBe(200);
  });

  it("uses the destination keyframe's easing for each segment", () => {
    // Segment 1 ends at an easeOut keyframe: 1 - (1 - 0.5)^2 = 0.75 of 500.
    expect(evaluateTrack(issueExample, 500)).toBeCloseTo(-400 + 500 * 0.75, 9);
    // Segment 2 ends at an easeInOut keyframe: t=0.25 -> 0.125 of 100.
    expect(evaluateTrack(issueExample, 1250)).toBeCloseTo(100 + 100 * 0.125, 9);
  });

  it("holds the last value after the last keyframe", () => {
    const short = track([
      { atMs: 0, value: 0, easing: "linear" },
      { atMs: 100, value: 10, easing: "linear" },
    ]);
    expect(evaluateTrack(short, 100_000)).toBe(10);
  });

  it("does not choose the shortest rotation arc", () => {
    const spin = track(
      [
        { atMs: 0, value: 0, easing: "linear" },
        { atMs: 1000, value: 720, easing: "linear" },
      ],
      { kind: "panel", instanceId: "hero", property: "rotation" },
    );
    expect(evaluateTrack(spin, 250)).toBe(180);
    expect(evaluateTrack(spin, 500)).toBe(360);
    expect(evaluateTrack(spin, 1000)).toBe(720);
  });

  it("keeps opacity in [0, 1] and sizes and zoom strictly positive", () => {
    const fade = track(
      [
        { atMs: 0, value: -1, easing: "linear" },
        { atMs: 10, value: 5, easing: "linear" },
      ],
      { kind: "panel", instanceId: "hero", property: "opacity" },
    );
    expect(evaluateTrack(fade, 0)).toBe(0);
    expect(evaluateTrack(fade, 10)).toBe(1);
    const shrink = track(
      [
        { atMs: 0, value: 100, easing: "linear" },
        { atMs: 10, value: 1e-9, easing: "linear" },
      ],
      { kind: "camera", property: "zoom" },
    );
    expect(evaluateTrack(shrink, 10)).toBe(1e-9); // the exact keyframe value, as the runtime consolidates it
    expect(evaluateTrack(shrink, 9.999)).toBeGreaterThan(0);
    expect(evaluateTrack(shrink, 5)).toBeCloseTo(50, 5);
  });

  it("returns exactly the keyframe values the runtime consolidates, even tiny positive ones", () => {
    const tiny = track(
      [
        { atMs: 0, value: 3e-12, easing: "easeIn" },
        { atMs: 10, value: 7e-12, easing: "easeOut" },
      ],
      { kind: "panel", instanceId: "hero", property: "width" },
    );
    expect(evaluateTrack(tiny, 0)).toBe(3e-12);
    expect(evaluateTrack(tiny, 10)).toBe(7e-12);
    expect(evaluateTrack(tiny, 99)).toBe(7e-12);
  });

  it("never produces non-finite values or overshoot with extreme finite keyframes", () => {
    const extreme = track([
      { atMs: 0, value: -Number.MAX_VALUE, easing: "linear" },
      { atMs: 10, value: Number.MAX_VALUE, easing: "linear" },
    ]);
    for (const t of [0, 1, 2.5, 5, 7.3, 9.999, 10]) {
      const value = evaluateTrack(extreme, t);
      expect(Number.isFinite(value)).toBe(true);
      expect(Math.abs(value)).toBeLessThanOrEqual(Number.MAX_VALUE);
    }
    expect(evaluateTrack(extreme, 5)).toBe(0);
  });

  it("is deterministic and does not mutate its inputs", () => {
    const frozen = structuredClone(issueExample);
    Object.freeze(frozen);
    frozen.keyframes.forEach(Object.freeze);
    Object.freeze(frozen.keyframes);
    const before = JSON.stringify(frozen);
    const first = [0, 123.4, 999, 1500].map((t) => evaluateTrack(frozen, t));
    const second = [0, 123.4, 999, 1500].map((t) => evaluateTrack(frozen, t));
    expect(second).toEqual(first);
    expect(first.every(Number.isFinite)).toBe(true);
    expect(JSON.stringify(frozen)).toBe(before);
  });

  it("rejects invalid tracks", () => {
    expect(validateTrack(track([]))).not.toEqual([]);
    expect(validateTrack(track([{ atMs: 5, value: 0, easing: "linear" }]))).not.toEqual([]);
    expect(
      validateTrack(
        track([
          { atMs: 0, value: 0, easing: "linear" },
          { atMs: 0, value: 1, easing: "linear" },
        ]),
      ),
    ).not.toEqual([]);
    expect(() => evaluateTrack(track([{ atMs: 0, value: Number.NaN, easing: "linear" }]), 0)).toThrow(RangeError);
  });
});

describe("clip evaluation", () => {
  const clip: AnimationClip = {
    id: "c",
    sceneId: "s",
    durationMs: 1000,
    tracks: [
      track([
        { atMs: 0, value: 0, easing: "linear" },
        { atMs: 400, value: 40, easing: "linear" },
      ]),
      track(
        [
          { atMs: 0, value: 0, easing: "linear" },
          { atMs: 1000, value: 1, easing: "linear" },
        ],
        { kind: "layer", instanceId: "hero", layerId: "shadow", property: "opacity" },
      ),
    ],
  };

  it("clamps time to the clip and evaluates every track", () => {
    expect(evaluateClip(clip, -10).timeMs).toBe(0);
    expect(evaluateClip(clip, 5000).timeMs).toBe(1000);
    const mid = evaluateClip(clip, 200);
    expect(mid.values.map((v) => v.value)).toEqual([20, 0.2]);
    expect(evaluateClip(clip, 900).values[0]!.value).toBe(40); // track ended before the clip
  });

  it("can be restricted to owned tracks and reports invalid tracks", () => {
    const only = evaluateClip(clip, 200, { only: new Set([trackKey(clip.tracks[1]!.target)]) });
    expect(only.values).toHaveLength(1);
    const broken = evaluateClip({ ...clip, tracks: [track([])] }, 0);
    expect(broken.values).toEqual([]);
    expect(broken.diagnostics).toHaveLength(1);
  });

  it("builds track keys without separator collisions", () => {
    const a = trackKey({ kind: "layer", instanceId: "a:b", layerId: "c", property: "opacity" });
    const b = trackKey({ kind: "layer", instanceId: "a", layerId: "b:c", property: "opacity" });
    expect(a).not.toBe(b);
    expect(trackKey({ kind: "camera", property: "x" })).not.toBe(trackKey({ kind: "panel", instanceId: "x", property: "x" }));
  });
});
