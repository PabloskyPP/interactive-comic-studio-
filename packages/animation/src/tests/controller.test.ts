import { createPauseController } from "@ics/interactions";
import type { EngineSnapshot, ExternalEvent, NarrativeEngine, SendResult } from "@ics/runtime";
import { describe, expect, it } from "vitest";
import { createAnimationController } from "../index.js";
import {
  ManualScheduler,
  boxOpacity,
  boxX,
  clipOf,
  create,
  instance,
  layerOpacity,
  makeProject,
  onAdvance,
  onEnter,
  onFinished,
  play,
  scene,
  track,
} from "./fixtures.js";

const xOf = (snapshot: { instances: { id: string; transform: { x: number } }[] }, id = "a-box") =>
  snapshot.instances.find((i) => i.id === id)!.transform.x;
const layerOf = (snapshot: Pick<EngineSnapshot, "layerOverrides">) =>
  snapshot.layerOverrides.find((o) => o.layerId === "layer")?.opacity;

/** The controller is installed BEFORE engine.start(), as documented. */
function setup(project: ReturnType<typeof makeProject>, options: { scheduler?: ManualScheduler; start?: boolean } = {}) {
  const harness = create(project);
  const sends: ExternalEvent[] = [];
  const realSend = harness.engine.send.bind(harness.engine);
  (harness.engine as { send: NarrativeEngine["send"] }).send = (event) => {
    sends.push(event);
    return realSend(event);
  };
  const controller = createAnimationController(harness.engine, project, options.scheduler ? { scheduler: options.scheduler } : {});
  if (options.start !== false) harness.engine.start();
  const step = (ms: number) => {
    harness.clock.advance(ms);
    controller.frame();
  };
  const finishes = () => sends.filter((e) => e.type === "animation.finished");
  return { ...harness, controller, step, sends, finishes, realSend };
}

const slide = makeProject(
  [scene("a", { rules: [onEnter("e", [play("A")]), onAdvance("again", [play("A")])] })],
  [clipOf("A", [track(boxX(), 0, 100)])],
);

describe("playback lifecycle", () => {
  it("catches clips started by scene.enter and projects them without touching the narrative", () => {
    const t = setup(slide);
    t.controller.update();
    const [playback] = t.controller.getPlaybacks();
    expect(playback).toMatchObject({ clipId: "A", startMs: 0, durationMs: 100, sceneGeneration: 1 });
    expect(xOf(t.controller.getView().visual)).toBe(0);
    t.step(40);
    expect(xOf(t.controller.getView().visual)).toBe(40);
    expect(xOf(t.controller.getView().narrative)).toBe(0);
    expect(xOf(t.engine.getSnapshot())).toBe(0);
    expect(t.engine.getSnapshot().stable).toBe(false);
    expect(t.engine.createCheckpoint().ok).toBe(false);
  });

  it("reports the finish exactly once and consolidates without a visual jump", () => {
    const t = setup(slide);
    t.step(99);
    expect(xOf(t.controller.getView().visual)).toBeCloseTo(99);
    t.step(1);
    expect(t.finishes()).toEqual([{ type: "animation.finished", clipId: "A", token: expect.any(Number) }]);
    const view = t.controller.getView();
    expect(xOf(view.narrative)).toBe(100);
    expect(xOf(view.visual)).toBe(100);
    expect(view.values).toEqual([]);
    expect(t.controller.getPlaybacks()).toEqual([]);
    t.step(500);
    t.step(500);
    expect(t.finishes()).toHaveLength(1);
    const checkpoint = t.engine.createCheckpoint();
    expect(checkpoint.ok && xOf(checkpoint.checkpoint as never)).toBe(100);
  });

  it("does not publish when nothing changes", () => {
    const t = setup(makeProject([scene("a")]));
    let notifications = 0;
    t.controller.subscribe(() => (notifications += 1));
    t.controller.update();
    const view = t.controller.getView();
    const settled = notifications;
    for (let i = 0; i < 5; i += 1) t.step(16);
    expect(notifications).toBe(settled);
    expect(t.controller.getView()).toBe(view);
  });

  it("invalidates the previous playback when the same clip plays again", () => {
    const t = setup(slide);
    t.step(50);
    const first = t.controller.getPlaybacks()[0]!;
    expect(t.engine.send({ type: "advance" }).status).toBe("accepted");
    t.controller.update();
    const playbacks = t.controller.getPlaybacks();
    expect(playbacks).toHaveLength(1);
    expect(playbacks[0]!.token).not.toBe(first.token);
    expect(playbacks[0]!.startMs).toBe(50);
    // A stale completion of the old token is ignored by the runtime and by the adapter.
    expect(t.realSend({ type: "animation.finished", clipId: "A", token: first.token }).status).toBe("ignored");
    t.step(60);
    expect(t.finishes().filter((e) => e.type === "animation.finished" && e.token === first.token)).toHaveLength(0);
    expect(xOf(t.controller.getView().visual)).toBeCloseTo(60);
  });
});

describe("track ownership", () => {
  const conflict = makeProject(
    [scene("a", { rules: [onEnter("e", [play("A")]), onAdvance("b", [play("B")])] })],
    [
      clipOf("A", [track(boxX(), 0, 100), track(layerOpacity(), 1, 0)]),
      clipOf("B", [track(boxX(), 200, 500, 50)], 50),
    ],
  );

  it("keeps the later clip's x after the earlier clip finishes", () => {
    const t = setup(conflict);
    t.step(20);
    t.engine.send({ type: "advance" });
    t.controller.update();
    const [a, b] = t.controller.getPlaybacks();
    expect(a!.ownedTracks).toHaveLength(1); // only opacity left
    expect(b!.startMs).toBe(20);
    expect(xOf(t.controller.getView().visual)).toBe(200);
    t.step(50); // t=70: B done
    expect(xOf(t.engine.getSnapshot())).toBe(500);
    expect(layerOf(t.controller.getView().visual)).toBeCloseTo(0.3);
    expect(t.controller.getPlaybacks().map((p) => p.clipId)).toEqual(["A"]);
    t.step(30); // t=100: A done
    expect(xOf(t.engine.getSnapshot())).toBe(500);
    expect(xOf(t.controller.getView().visual)).toBe(500);
    expect(layerOf(t.engine.getSnapshot())).toBe(0);
    expect(t.finishes().map((e) => (e as { clipId: string }).clipId)).toEqual(["B", "A"]);
  });

  it("drops a track immediately when a direct write takes the property", () => {
    const project = makeProject(
      [scene("a", { rules: [onEnter("e", [play("A")]), onAdvance("w", [{ type: "panel.patch", instanceId: "a-box", patch: { x: 7 } }])] })],
      [clipOf("A", [track(boxX(), 0, 100), track(boxOpacity(), 1, 0)])],
    );
    const t = setup(project);
    t.step(30);
    t.engine.send({ type: "advance" });
    t.controller.update();
    const visual = t.controller.getView().visual;
    expect(xOf(visual)).toBe(7);
    expect(t.controller.getView().values.map((v) => v.target)).toEqual([boxOpacity()]);
    t.step(70);
    expect(xOf(t.engine.getSnapshot())).toBe(7);
    expect(xOf(t.controller.getView().visual)).toBe(7);
  });

  it("cancels a clip that lost every track without finishing it", () => {
    const project = makeProject(
      [scene("a", { rules: [onEnter("e", [play("A")]), onAdvance("b", [play("B")])] })],
      [clipOf("A", [track(boxX(), 0, 100)]), clipOf("B", [track(boxX(), 10, 20)])],
    );
    const t = setup(project);
    t.step(10);
    t.engine.send({ type: "advance" });
    t.controller.update();
    expect(t.controller.getPlaybacks().map((p) => p.clipId)).toEqual(["B"]);
    t.step(100);
    expect(t.finishes().map((e) => (e as { clipId: string }).clipId)).toEqual(["B"]);
    expect(xOf(t.engine.getSnapshot())).toBe(20);
  });
});

describe("completion ordering and chaining", () => {
  it("notifies simultaneous completions by finish instant, then start order, revalidating each", () => {
    const project = makeProject(
      [
        scene("a", {
          rules: [
            onEnter("e", [play("L"), play("M")]),
            onAdvance("late", [play("S")]),
          ],
        }),
      ],
      [
        clipOf("L", [track(boxOpacity(), 1, 0.5)], 100),
        clipOf("M", [track(layerOpacity(), 1, 0.5)], 100),
        clipOf("S", [track({ kind: "camera", property: "x" }, 0, 5, 30)], 30),
      ],
    );
    const t = setup(project);
    t.clock.advance(50);
    t.engine.send({ type: "advance" }); // S runs 50..80
    t.clock.advance(500);
    t.controller.frame();
    expect(t.finishes().map((e) => (e as { clipId: string }).clipId)).toEqual(["S", "L", "M"]);
  });

  it("starts the chained clip from the logical instant of the finish and not in the same frame", () => {
    const project = makeProject(
      [scene("a", { rules: [onEnter("e", [play("A")]), onFinished("f", "A", [play("B")])] })],
      [clipOf("A", [track(boxX(), 0, 100)]), clipOf("B", [track(boxOpacity(), 1, 0)])],
    );
    const t = setup(project);
    t.step(100);
    expect(t.controller.getPlaybacks().map((p) => [p.clipId, p.startMs])).toEqual([["B", 100]]);
    expect(t.finishes()).toHaveLength(1);
    expect(t.controller.getView().visual.instances[0]!.transform.opacity).toBe(1);
    t.step(100);
    expect(t.finishes().map((e) => (e as { clipId: string }).clipId)).toEqual(["A", "B"]);
  });

  it("holds the final projection while the runtime defers the finish and retires it on confirmation", () => {
    const t = setup(slide);
    const engine = t.engine as { send: NarrativeEngine["send"] };
    let calls = 0;
    engine.send = (event): SendResult => {
      calls += 1;
      void event;
      return { status: "deferred", reason: "paused" };
    };
    t.step(100);
    t.step(100);
    expect(calls).toBe(1);
    expect(t.controller.getPlaybacks()[0]!.finishing).toBe(true);
    expect(xOf(t.controller.getView().visual)).toBe(100);
    engine.send = t.realSend;
    const token = t.controller.getPlaybacks()[0]!.token;
    expect(t.realSend({ type: "animation.finished", clipId: "A", token }).status).toBe("accepted");
    t.controller.update();
    expect(t.controller.getPlaybacks()).toEqual([]);
    expect(xOf(t.controller.getView().visual)).toBe(100);
  });
});

describe("deferred finishes", () => {
  const hold = (reason: "paused" | "reentrant") => {
    const t = setup(slide);
    const engine = t.engine as { send: NarrativeEngine["send"] };
    let calls = 0;
    engine.send = (): SendResult => {
      calls += 1;
      return { status: "deferred", reason };
    };
    return { t, engine, calls: () => calls };
  };

  it.each(["paused", "reentrant"] as const)("sends a %s-deferred finish once and keeps the final projection", (reason) => {
    const { t, calls } = hold(reason);
    t.step(100);
    t.step(100);
    t.step(100);
    expect(calls()).toBe(1);
    expect(t.controller.getPlaybacks()[0]!.finishing).toBe(true);
    expect(xOf(t.controller.getView().visual)).toBe(100);
    expect(xOf(t.controller.getView().narrative)).toBe(0);
  });

  it("retires the pending playback when the runtime consolidates it", () => {
    const { t, engine } = hold("reentrant");
    t.step(100);
    engine.send = t.realSend;
    const { token } = t.controller.getPlaybacks()[0]!;
    t.realSend({ type: "animation.finished", clipId: "A", token });
    t.controller.update();
    expect(t.controller.getPlaybacks()).toEqual([]);
    expect(xOf(t.controller.getView().visual)).toBe(100);
    expect(xOf(t.controller.getView().narrative)).toBe(100);
  });

  it("retires the pending playback when the run restarts", () => {
    const { t } = hold("paused");
    t.step(100);
    t.engine.start();
    t.controller.update();
    expect(t.controller.getPlaybacks().every((p) => !p.finishing)).toBe(true);
    expect(xOf(t.controller.getView().narrative)).toBe(0);
  });
});

describe("track identity with separator-like identifiers", () => {
  const sepPanel = (id: string, layerId: string) => ({
    id,
    width: 100,
    height: 100,
    layers: [{ id: layerId, assetId: "img", rect: { x: 0, y: 0, width: 100, height: 100 }, opacity: 1, visible: true, zIndex: 0 }],
    bubbles: [],
  });
  const target = (instanceId: string, layerId: string) => ({ kind: "layer", instanceId, layerId, property: "opacity" });
  const project = () =>
    makeProject(
      [
        scene("a", {
          instances: [instance("a", { }), instance("a:b", {})].map((i, n) => ({ ...i, panelId: n === 0 ? "p1" : "p2" })),
          rules: [onEnter("e", [play("A"), play("B")])],
        }),
      ],
      [
        clipOf("A", [track(target("a", "b:c"), 1, 0.2)]),
        clipOf("B", [track(target("a:b", "c"), 1, 0.6)]),
      ],
      [sepPanel("p1", "b:c"), sepPanel("p2", "c")],
    );

  it("keeps both clips running and consolidates both layers with the runtime", () => {
    const t = setup(project());
    t.step(50);
    expect(t.controller.getPlaybacks().map((p) => p.ownedTracks.length)).toEqual([1, 1]);
    expect(t.controller.getView().values).toHaveLength(2);
    t.step(100);
    t.step(100);
    const overrides = t.engine.getSnapshot().layerOverrides;
    expect(overrides.find((o) => o.instanceId === "a" && o.layerId === "b:c")?.opacity).toBe(0.2);
    expect(overrides.find((o) => o.instanceId === "a:b" && o.layerId === "c")?.opacity).toBe(0.6);
  });

  it("a direct write to one target does not cancel the look-alike target", () => {
    const p = project();
    p.scenes[0]!.rules.push({
      id: "patch",
      trigger: { type: "advance" },
      actions: [{ type: "layer.patch", instanceId: "a", layerId: "b:c", patch: { opacity: 0.9 } }],
    } as never);
    const t = setup(p);
    t.step(10);
    t.engine.send({ type: "advance" });
    t.controller.update();
    const owned = Object.fromEntries(t.controller.getPlaybacks().map((pb) => [pb.clipId, pb.ownedTracks.length]));
    expect(owned).toEqual({ B: 1 });
  });
});

describe("pause", () => {
  it("freezes clips and resumes from the same logical instant", () => {
    const t = setup(slide);
    t.step(40);
    t.engine.pause();
    t.step(10_000);
    t.step(10_000);
    expect(t.finishes()).toHaveLength(0);
    expect(xOf(t.controller.getView().visual)).toBe(40);
    t.engine.resume();
    t.step(30);
    expect(xOf(t.controller.getView().visual)).toBe(70);
    t.step(30);
    expect(t.finishes()).toHaveLength(1);
    expect(xOf(t.engine.getSnapshot())).toBe(100);
  });

  it("freezes while the tab is hidden through the ICS-004 pause controller", () => {
    const t = setup(slide);
    const listeners = new Set<() => void>();
    const doc = {
      visibilityState: "visible" as DocumentVisibilityState,
      addEventListener: (_: string, l: () => void) => void listeners.add(l),
      removeEventListener: (_: string, l: () => void) => void listeners.delete(l),
    };
    const pause = createPauseController(t.engine, { document: doc as never });
    t.step(20);
    doc.visibilityState = "hidden";
    listeners.forEach((l) => l());
    t.step(5_000);
    expect(xOf(t.controller.getView().visual)).toBe(20);
    doc.visibilityState = "visible";
    listeners.forEach((l) => l());
    t.step(10);
    expect(xOf(t.controller.getView().visual)).toBe(30);
    pause.dispose();
  });
});

describe("scene, run and story lifecycle", () => {
  it("drops playbacks and projections of the previous scene", () => {
    const project = makeProject(
      [
        scene("a", { rules: [onEnter("e", [play("A")]), onAdvance("go", [{ type: "scene.goto", sceneId: "b" }])] }),
        scene("b", { rules: [] }),
      ],
      [clipOf("A", [track(boxX(), 0, 100)])],
    );
    const t = setup(project);
    t.step(30);
    t.engine.send({ type: "advance" });
    t.controller.update();
    expect(t.controller.getPlaybacks()).toEqual([]);
    expect(t.controller.getView().values).toEqual([]);
    expect(t.controller.getView().visual).toBe(t.controller.getView().narrative);
    t.step(500);
    expect(t.finishes()).toHaveLength(0);
  });

  it("starts clean on restart with a new run", () => {
    const t = setup(slide);
    t.step(60);
    const oldRun = t.controller.getView().narrative.runId;
    t.engine.start();
    t.controller.update();
    const [fresh] = t.controller.getPlaybacks();
    expect(t.controller.getPlaybacks()).toHaveLength(1);
    expect(fresh!.runId).not.toBe(oldRun);
    expect(fresh!.startMs).toBe(0);
    t.step(100);
    expect(t.finishes()).toHaveLength(1);
  });

  it("clears playbacks when the story ends", () => {
    const project = makeProject(
      [scene("a", { rules: [onEnter("e", [play("A")]), onAdvance("end", [{ type: "story.end" }])] })],
      [clipOf("A", [track(boxX(), 0, 100)])],
    );
    const t = setup(project);
    t.step(10);
    t.engine.send({ type: "advance" });
    t.controller.update();
    expect(t.controller.getPlaybacks()).toEqual([]);
    t.step(500);
    expect(t.finishes()).toHaveLength(0);
  });

  it("does not replay finished clips after restoring a checkpoint", () => {
    const project = makeProject(
      [scene("a", { rules: [onAdvance("p", [play("A")])] })],
      [clipOf("A", [track(boxX(), 0, 100)])],
    );
    const t = setup(project);
    const early = t.engine.createCheckpoint();
    expect(early.ok).toBe(true);
    t.engine.send({ type: "advance" });
    t.controller.update();
    expect(t.engine.createCheckpoint().ok).toBe(false);
    t.step(100);
    const done = t.engine.createCheckpoint();
    expect(done.ok && xOf(done.checkpoint as never)).toBe(100);
    if (!early.ok) throw new Error("no checkpoint");
    const save = t.engine.createSaveGame(early.checkpoint, { saveId: "s", createdAt: "2026-01-01T00:00:00.000Z" });
    t.engine.send({ type: "advance" });
    t.controller.update();
    expect(t.controller.getPlaybacks()).toHaveLength(1);
    expect(t.engine.restoreSaveGame(save)).toEqual({ ok: true });
    t.controller.update();
    expect(t.controller.getPlaybacks()).toEqual([]);
    expect(xOf(t.controller.getView().visual)).toBe(0);
  });
});

describe("attachment and cleanup", () => {
  it("does not invent start times for animations that were active before attaching", () => {
    const harness = create(slide);
    harness.engine.start();
    const controller = createAnimationController(harness.engine, slide);
    expect(controller.getUnmanaged()).toHaveLength(1);
    harness.clock.advance(500);
    controller.frame();
    expect(controller.getPlaybacks()).toEqual([]);
    expect(harness.engine.getSnapshot().activeAnimations).toHaveLength(1);
    expect(controller.getView().values).toEqual([]);
    // The runtime still owns it; a new play produces a managed playback.
    harness.engine.send({ type: "advance" });
    controller.update();
    expect(controller.getPlaybacks()).toHaveLength(1);
    expect(controller.getUnmanaged()).toEqual([]);
  });

  it("runs one loop, never ticks twice per frame, and releases frames and listeners", () => {
    const scheduler = new ManualScheduler();
    const t = setup(slide, { scheduler });
    let ticks = 0;
    const realTick = t.engine.tick.bind(t.engine);
    (t.engine as { tick: () => void }).tick = () => {
      ticks += 1;
      realTick();
    };
    t.controller.start();
    t.controller.start();
    expect(scheduler.pending.size).toBe(1);
    t.clock.advance(10);
    scheduler.step();
    scheduler.step();
    expect(ticks).toBe(2);
    expect(scheduler.pending.size).toBe(1);
    t.controller.stop();
    expect(scheduler.pending.size).toBe(0);
    t.controller.start();
    t.controller.dispose();
    expect(scheduler.pending.size).toBe(0);
    t.controller.frame();
    expect(ticks).toBe(2);
    t.engine.start();
    expect(t.controller.getPlaybacks()).toEqual([]);
    expect(t.finishes()).toHaveLength(0);
  });

  it("does not simulate a finish when disposed", () => {
    const t = setup(slide);
    t.step(50);
    t.controller.dispose();
    t.clock.advance(1000);
    t.engine.tick();
    expect(t.finishes()).toHaveLength(0);
    expect(t.engine.getSnapshot().activeAnimations).toHaveLength(1);
  });
});
