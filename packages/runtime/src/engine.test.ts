import { CheckpointSchema, SaveGameSchema, validateProject, type Project } from "@ics/schema";
import { describe, expect, it } from "vitest";
import runtimeDemo from "../../../projects/runtime-demo/project.json";
import {
  FakeClock,
  createEngine,
  evaluateCondition,
  ProjectValidationError,
  type EngineOptions,
  type NarrativeEngine,
  type RuntimeCommand,
} from "./index.js";

const demo = runtimeDemo as unknown as Project;
const clone = <T>(value: T): T => structuredClone(value);
const deepFreeze = <T>(value: T): T => {
  if (typeof value === "object" && value !== null) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
};

const lit = (value: string | number | boolean) => ({ kind: "literal" as const, value });
const variable = (id: string) => ({ kind: "variable" as const, id });
const field = (name: "value" | "reactionMs" | "outcome") => ({ kind: "eventField" as const, field: name });
const set = (variableId: string, value: string | number | boolean) => ({
  type: "variable.set" as const,
  variableId,
  value: lit(value),
});
const add = (variableId: string, amount: number) => ({ type: "variable.add" as const, variableId, amount });
const goto = (sceneId: string) => ({ type: "scene.goto" as const, sceneId });
const onEnter = (id: string, actions: unknown[], extra: object = {}) => ({
  id,
  trigger: { type: "scene.enter" },
  actions,
  ...extra,
});
const onResult = (id: string, interactionId: string, actions: unknown[], extra: object = {}) => ({
  id,
  trigger: { type: "interaction.result", interactionId },
  actions,
  ...extra,
});

const scene = (id: string, parts: { interactions?: unknown[]; rules?: unknown[] } = {}) => ({
  id,
  instances: [
    {
      id: `${id}-box`,
      panelId: "panel",
      transform: { x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, zIndex: 0, visible: true },
    },
  ],
  camera: { x: 0, y: 0, zoom: 1, rotation: 0 },
  interactions: parts.interactions ?? [],
  rules: parts.rules ?? [],
});

const clip = (sceneId: string) => ({
  id: "clip",
  sceneId,
  durationMs: 100,
  tracks: [
    {
      target: { kind: "panel", instanceId: `${sceneId}-box`, property: "opacity" },
      keyframes: [
        { atMs: 0, value: 1, easing: "linear" },
        { atMs: 100, value: 0.25, easing: "linear" },
      ],
    },
  ],
});

/** Builds a small valid project around the given scenes. */
const project = (scenes: unknown[], animations: unknown[] = []): Project =>
  ({
    manifest: {
      ...clone(demo.manifest),
      projectId: "unit",
      entrySceneId: (scenes[0] as { id: string }).id,
    },
    assets: [
      { id: "img", kind: "image", path: "img.png", mime: "image/png" },
      { id: "sfx", kind: "audio", path: "sfx.ogg", mime: "audio/ogg" },
    ],
    variables: [
      { id: "n", type: "number", initial: 0 },
      { id: "s", type: "string", initial: "" },
      { id: "flag", type: "boolean", initial: false },
    ],
    chapters: [],
    panels: [
      {
        id: "panel",
        width: 100,
        height: 100,
        layers: [{ id: "layer", assetId: "img", rect: { x: 0, y: 0, width: 100, height: 100 }, opacity: 1, visible: true, zIndex: 0 }],
        bubbles: [],
      },
    ],
    scenes,
    animations,
  }) as unknown as Project;

type Harness = { engine: NarrativeEngine; clock: FakeClock; commands: RuntimeCommand[] };
const boot = (input: Project, options: EngineOptions = {}): Harness => {
  const clock = new FakeClock();
  const engine = createEngine(input, { clock, ...options });
  const commands: RuntimeCommand[] = [];
  engine.onCommand((command) => commands.push(command));
  engine.start();
  return { engine, clock, commands };
};

const textInteraction = (id: string, maxLength = 5, initiallyEnabled = true) => ({
  id,
  type: "text",
  prompt: "?",
  maxLength,
  initiallyEnabled,
});
const keyInteraction = (id: string, timeoutMs?: number, initiallyEnabled = true) => ({
  id,
  type: "key",
  code: "Space",
  label: "key",
  initiallyEnabled,
  ...(timeoutMs ? { timeoutMs } : {}),
});

describe("fixture", () => {
  it("is a valid project", () => {
    expect(validateProject(demo).valid).toBe(true);
  });
});

describe("initialization and independence", () => {
  it("starts at the entry scene with initial variables, instances and enabled interactions", () => {
    const { engine } = boot(demo);
    const state = engine.getSnapshot();
    expect(state.status).toBe("running");
    expect(state.sceneId).toBe("opening");
    expect(state.variables).toEqual({ name: "", fast: false, visits: 1, ending: "" });
    expect(state.instances.map(({ id }) => id)).toEqual(["main-instance"]);
    expect(state.enabledInteractions.map(({ interactionId }) => interactionId)).toEqual(["name-entry"]);
    expect(state.consumedRuleIds).toEqual(["count-visit"]);
    expect(state.history).toEqual([]);
  });

  it("keeps runs independent across engines and restarts", () => {
    const a = boot(demo).engine;
    const b = boot(demo).engine;
    a.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    expect(a.getSnapshot().variables.name).toBe("Ana");
    expect(b.getSnapshot().variables.name).toBe("");
    const first = a.getSnapshot().runId;
    a.start();
    expect(a.getSnapshot().variables.name).toBe("");
    expect(a.getSnapshot().runId).not.toBe(first);
    expect(a.getSnapshot().history).toEqual([]);
  });

  it("rejects invalid projects and never mutates the original", () => {
    expect(() => createEngine({})).toThrow(ProjectValidationError);
    const original = deepFreeze(clone(demo));
    const { engine, clock } = boot(original);
    engine.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    clock.advance(10);
    engine.submitInteraction({ interactionId: "reaction-key", code: "Space" });
    engine.submitInteraction({ interactionId: "route-choice", value: "path-a" });
    expect(engine.getSnapshot().status).toBe("ended");
    expect(original).toEqual(demo);
  });
});

describe("condition evaluator", () => {
  const vars = { n: 5, s: "x", flag: true };
  const cmp = (op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte", left: number, right: number) =>
    evaluateCondition({ op, left: lit(left), right: lit(right) }, vars);

  it("evaluates every comparison operator", () => {
    expect(cmp("eq", 1, 1)).toEqual({ ok: true, value: true });
    expect(cmp("ne", 1, 1)).toEqual({ ok: true, value: false });
    expect(cmp("lt", 1, 2)).toEqual({ ok: true, value: true });
    expect(cmp("lt", 2, 2)).toEqual({ ok: true, value: false });
    expect(cmp("lte", 2, 2)).toEqual({ ok: true, value: true });
    expect(cmp("gt", 3, 2)).toEqual({ ok: true, value: true });
    expect(cmp("gt", 2, 2)).toEqual({ ok: true, value: false });
    expect(cmp("gte", 2, 2)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "eq", left: lit("a"), right: lit("a") }, vars)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "ne", left: lit(true), right: lit(false) }, vars)).toEqual({ ok: true, value: true });
  });

  it("evaluates all, any and not with variables and event fields", () => {
    const yes = { op: "eq", left: variable("n"), right: lit(5) } as const;
    const no = { op: "eq", left: variable("s"), right: lit("y") } as const;
    const event = { value: "go", reactionMs: 20, outcome: "success" };
    expect(evaluateCondition({ op: "all", items: [yes, yes] }, vars)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "all", items: [yes, no] }, vars)).toEqual({ ok: true, value: false });
    expect(evaluateCondition({ op: "all", items: [] }, vars)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "any", items: [no, yes] }, vars)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "any", items: [] }, vars)).toEqual({ ok: true, value: false });
    expect(evaluateCondition({ op: "not", item: no }, vars)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "eq", left: field("value"), right: lit("go") }, vars, event)).toEqual({ ok: true, value: true });
    expect(evaluateCondition({ op: "lt", left: field("reactionMs"), right: variable("n") }, vars, event)).toEqual({ ok: true, value: false });
  });

  it("fails on absent event fields, even under not", () => {
    const missing = { op: "eq", left: field("value"), right: lit("go") } as const;
    expect(evaluateCondition(missing, vars, {})).toMatchObject({ ok: false, code: "condition.missing-event-field" });
    expect(evaluateCondition({ op: "not", item: missing }, vars, {})).toMatchObject({ ok: false });
  });

  it("refuses implicit coercion, ordering of non-numbers and excessive depth", () => {
    expect(evaluateCondition({ op: "eq", left: lit(1), right: lit("1") }, vars)).toMatchObject({ code: "condition.type-mismatch" });
    expect(evaluateCondition({ op: "lt", left: lit("a"), right: lit("b") }, vars)).toMatchObject({ code: "condition.type-mismatch" });
    expect(evaluateCondition({ op: "eq", left: variable("nope"), right: lit(1) }, vars)).toMatchObject({ code: "condition.missing-variable" });
    let deep: Parameters<typeof evaluateCondition>[0] = { op: "eq", left: lit(1), right: lit(1) };
    for (let i = 0; i < 40; i += 1) deep = { op: "not", item: deep };
    expect(evaluateCondition(deep, vars)).toMatchObject({ code: "condition.depth-limit" });
  });
});

describe("rules, actions and branches", () => {
  it("runs actions in order and evaluates later rules against updated state", () => {
    const { engine, commands } = boot(
      project([
        scene("a", {
          rules: [
            onEnter("r1", [
              set("n", 10),
              add("n", 5),
              { type: "audio.play", assetId: "sfx", playbackId: "p", channel: "effects", loop: false, scope: "scene", volume: 1 },
              { type: "animation.play", clipId: "clip" },
              { type: "audio.stop", playbackId: "p" },
              set("flag", true),
            ]),
            onEnter("r2", [set("s", "seen")], {
              when: { op: "all", items: [{ op: "eq", left: variable("flag"), right: lit(true) }, { op: "eq", left: variable("n"), right: lit(15) }] },
            }),
          ],
        }),
      ], [clip("a")]),
    );
    expect(engine.getSnapshot().variables).toEqual({ n: 15, s: "seen", flag: true });
    expect(commands.map(({ type }) => type)).toEqual(["scene.entered", "audio.play", "animation.play", "audio.stop"]);
  });

  it("selects actions or otherwise, and skips otherwise when the trigger does not match", () => {
    const rules = [
      { id: "r", trigger: { type: "advance" }, when: { op: "gt", left: variable("n"), right: lit(0) }, actions: [set("s", "yes")], otherwise: [set("s", "no")] },
      onResult("never", "ghost", [], { otherwise: [set("flag", true)] }),
    ];
    const { engine } = boot(project([scene("a", { rules: rules.slice(0, 1) })]));
    engine.send({ type: "advance" });
    expect(engine.getSnapshot().variables.s).toBe("no");
    const withBranch = boot(project([scene("a", { rules: [onEnter("up", [add("n", 1)]), ...rules.slice(0, 1)] })]));
    withBranch.engine.send({ type: "advance" });
    expect(withBranch.engine.getSnapshot().variables.s).toBe("yes");
  });

  it("consumes once rules per scene entry and resets them on re-entry", () => {
    const { engine } = boot(
      project([
        scene("a", {
          rules: [
            { id: "count", trigger: { type: "advance" }, once: true, actions: [add("n", 1)] },
            { id: "leave", trigger: { type: "advance" }, when: { op: "gt", left: variable("n"), right: lit(0) }, actions: [] },
            { id: "exit", trigger: { type: "interaction.result", interactionId: "k" }, actions: [goto("b")] },
          ],
          interactions: [keyInteraction("k")],
        }),
        scene("b", { rules: [onEnter("back", [goto("a")], { once: true })] }),
      ]),
    );
    engine.send({ type: "advance" });
    engine.send({ type: "advance" });
    expect(engine.getSnapshot().variables.n).toBe(1);
    expect(engine.getSnapshot().consumedRuleIds).toEqual(["count"]);
    engine.submitInteraction({ interactionId: "k" });
    expect(engine.getSnapshot().sceneId).toBe("a");
    expect(engine.getSnapshot().consumedRuleIds).toEqual([]);
    engine.send({ type: "advance" });
    expect(engine.getSnapshot().variables.n).toBe(2);
  });

  it("does not consume once rules whose selected branch is empty", () => {
    const { engine } = boot(
      project([
        scene("a", {
          rules: [{ id: "r", trigger: { type: "advance" }, once: true, when: { op: "gt", left: variable("n"), right: lit(0) }, actions: [add("n", 100)] }],
        }),
      ]),
    );
    engine.send({ type: "advance" });
    expect(engine.getSnapshot().consumedRuleIds).toEqual([]);
  });

  it("reports absent event fields used in actions without stopping later actions", () => {
    const { engine } = boot(
      project([
        scene("a", {
          interactions: [keyInteraction("k")],
          rules: [onResult("r", "k", [{ type: "variable.set", variableId: "s", value: field("value") }, set("flag", true)])],
        }),
      ]),
    );
    engine.submitInteraction({ interactionId: "k" });
    const state = engine.getSnapshot();
    expect(state.variables).toMatchObject({ s: "", flag: true });
    expect(state.diagnostics.map(({ code }) => code)).toEqual(["runtime.condition.missing-event-field"]);
  });

  it("treats an absent event field in a condition as failure and runs otherwise", () => {
    const { engine } = boot(
      project([
        scene("a", {
          interactions: [keyInteraction("k")],
          rules: [onResult("r", "k", [set("s", "then")], { when: { op: "eq", left: field("value"), right: lit("x") }, otherwise: [set("s", "else")] })],
        }),
      ]),
    );
    engine.submitInteraction({ interactionId: "k" });
    expect(engine.getSnapshot().variables.s).toBe("else");
  });

  it("applies panel, layer and camera patches", () => {
    const { engine } = boot(
      project([
        scene("a", {
          rules: [
            onEnter("r", [
              { type: "panel.patch", instanceId: "a-box", patch: { x: 7, visible: false } },
              { type: "layer.patch", instanceId: "a-box", layerId: "layer", patch: { opacity: 0.5 } },
              { type: "camera.set", camera: { x: 1, y: 2, zoom: 2, rotation: 3 } },
            ]),
          ],
        }),
      ]),
    );
    const state = engine.getSnapshot();
    expect(state.instances[0]?.transform).toMatchObject({ x: 7, visible: false });
    expect(state.layerOverrides).toEqual([{ instanceId: "a-box", layerId: "layer", opacity: 0.5 }]);
    expect(state.camera).toEqual({ x: 1, y: 2, zoom: 2, rotation: 3 });
  });

  it("protects against endless automatic transitions", () => {
    const { engine } = boot(
      project([
        scene("a", { rules: [onEnter("go", [goto("b")])] }),
        scene("b", { rules: [onEnter("back", [goto("a")])] }),
      ]),
      { maxAutoTransitions: 5 },
    );
    const state = engine.getSnapshot();
    expect(state.status).toBe("faulted");
    expect(state.diagnostics.map(({ code }) => code)).toContain("transition.limit");
    expect(engine.submitInteraction({ interactionId: "x" })).toMatchObject({ status: "ignored" });
  });

  it("ends the story explicitly and ignores further input", () => {
    const { engine, commands } = boot(
      project([scene("a", { interactions: [keyInteraction("k")], rules: [onResult("end", "k", [set("s", "bye"), { type: "story.end" }])] })]),
    );
    expect(engine.getSnapshot().status).toBe("running");
    engine.submitInteraction({ interactionId: "k" });
    expect(engine.getSnapshot()).toMatchObject({ status: "ended", variables: { s: "bye" } });
    expect(commands.at(-1)).toEqual({ type: "story.ended" });
    expect(engine.submitInteraction({ interactionId: "k" })).toEqual({ status: "ignored", reason: "not-running" });
    expect(engine.send({ type: "advance" })).toEqual({ status: "ignored", reason: "not-running" });
  });
});

describe("interactions", () => {
  const withInteractions = () =>
    boot(
      project([
        scene("a", {
          interactions: [
            textInteraction("t", 5),
            { id: "c", type: "choice", prompt: "?", options: [{ id: "o1", label: "1" }, { id: "o2", label: "2" }], initiallyEnabled: true },
            keyInteraction("k", undefined, false),
          ],
          rules: [
            onResult("save", "t", [{ type: "variable.set", variableId: "s", value: field("value") }, { type: "interaction.enable", interactionId: "k" }]),
            onResult("again", "k", [add("n", 1), { type: "interaction.enable", interactionId: "t" }]),
          ],
        }),
      ]),
    );

  it("rejects invalid options, long text, wrong keys and wrong types without consuming", () => {
    const { engine } = withInteractions();
    expect(engine.submitInteraction({ interactionId: "c", value: "o9" })).toEqual({ status: "rejected", reason: "invalid-option" });
    expect(engine.submitInteraction({ interactionId: "c", value: 3 })).toEqual({ status: "rejected", reason: "invalid-option" });
    expect(engine.submitInteraction({ interactionId: "t", value: "abcdef" })).toEqual({ status: "rejected", reason: "text-too-long" });
    expect(engine.submitInteraction({ interactionId: "t", value: 12 })).toEqual({ status: "rejected", reason: "invalid-value" });
    expect(engine.getSnapshot().enabledInteractions.map(({ interactionId }) => interactionId)).toEqual(["t", "c"]);
    expect(engine.getSnapshot().history).toEqual([]);
    expect(engine.submitInteraction({ interactionId: "t", value: "abcde" })).toEqual({ status: "accepted" });
    expect(engine.submitInteraction({ interactionId: "k", code: "Enter" })).toEqual({ status: "rejected", reason: "wrong-key" });
  });

  it("rejects the wrong physical key when enabled", () => {
    const { engine } = withInteractions();
    engine.submitInteraction({ interactionId: "t", value: "ok" });
    expect(engine.submitInteraction({ interactionId: "k", code: "Enter" })).toEqual({ status: "rejected", reason: "wrong-key" });
    expect(engine.submitInteraction({ interactionId: "k", code: "Space" })).toEqual({ status: "accepted" });
  });

  it("consumes each activation once and allows explicit reactivation with a new token", () => {
    const { engine } = withInteractions();
    const firstToken = engine.getSnapshot().enabledInteractions.find((i) => i.interactionId === "t")!.activationToken;
    expect(engine.submitInteraction({ interactionId: "t", value: "Ana" })).toEqual({ status: "accepted" });
    expect(engine.submitInteraction({ interactionId: "t", value: "Bob" })).toEqual({ status: "ignored", reason: "not-enabled" });
    expect(engine.getSnapshot().variables.s).toBe("Ana");
    expect(engine.getSnapshot().consumedInteractionIds).toContain("t");
    engine.submitInteraction({ interactionId: "k" });
    const reactivated = engine.getSnapshot().enabledInteractions.find((i) => i.interactionId === "t")!;
    expect(reactivated.activationToken).not.toBe(firstToken);
    expect(engine.submitInteraction({ interactionId: "t", value: "x", activationToken: firstToken })).toEqual({
      status: "ignored",
      reason: "stale-activation",
    });
    expect(engine.submitInteraction({ interactionId: "t", value: "Bob", activationToken: reactivated.activationToken })).toEqual({ status: "accepted" });
    expect(engine.getSnapshot().variables.s).toBe("Bob");
    expect(engine.getSnapshot().history.map((h) => h.interactionId)).toEqual(["t", "k", "t"]);
  });

  it("ignores interactions of other scenes and events of previous scene generations", () => {
    const { engine } = boot(
      project([
        scene("a", { interactions: [keyInteraction("ka"), textInteraction("ta")], rules: [onResult("go", "ka", [goto("b")])] }),
        scene("b", { interactions: [keyInteraction("kb")] }),
      ]),
    );
    const oldGeneration = engine.getSnapshot().sceneGeneration;
    engine.submitInteraction({ interactionId: "ka" });
    expect(engine.getSnapshot().sceneId).toBe("b");
    expect(engine.submitInteraction({ interactionId: "ta", value: "x" })).toEqual({ status: "ignored", reason: "not-in-active-scene" });
    expect(engine.submitInteraction({ interactionId: "kb", sceneGeneration: oldGeneration })).toEqual({ status: "ignored", reason: "stale-scene" });
    expect(engine.send({ type: "advance", sceneGeneration: oldGeneration })).toEqual({ status: "ignored", reason: "stale-scene" });
    expect(engine.submitInteraction({ interactionId: "kb", sceneGeneration: engine.getSnapshot().sceneGeneration })).toEqual({ status: "accepted" });
  });
});

describe("timeouts, timers and the logical clock", () => {
  const timed = () =>
    boot(
      project([
        scene("a", {
          interactions: [keyInteraction("k", 1000)],
          rules: [
            onResult("ok", "k", [set("s", "pressed")], { when: { op: "eq", left: field("outcome"), right: lit("success") }, otherwise: [set("s", "timeout")] }),
          ],
        }),
      ]),
    );

  it("accepts a key press exactly at the deadline", () => {
    const { engine, clock } = timed();
    clock.advance(1000);
    engine.tick();
    expect(engine.getSnapshot().variables.s).toBe("");
    expect(engine.submitInteraction({ interactionId: "k" })).toEqual({ status: "accepted" });
    expect(engine.getSnapshot()).toMatchObject({ variables: { s: "pressed" }, history: [{ outcome: "success", reactionMs: 1000 }] });
  });

  it("times out deterministically and ignores a later press", () => {
    const { engine, clock } = timed();
    clock.advance(1001);
    expect(engine.submitInteraction({ interactionId: "k" })).toEqual({ status: "ignored", reason: "not-enabled" });
    const state = engine.getSnapshot();
    expect(state.variables.s).toBe("timeout");
    expect(state.history).toEqual([{ sceneId: "a", interactionId: "k", outcome: "timeout" }]);
    clock.advance(5000);
    engine.tick();
    expect(engine.getSnapshot().history).toHaveLength(1);
  });

  it("resolves timeouts on tick without a press", () => {
    const { engine, clock } = timed();
    clock.advance(1500);
    engine.tick();
    expect(engine.getSnapshot().variables.s).toBe("timeout");
  });

  it("freezes active time while paused and resumes the remaining budget", () => {
    const { engine, clock } = timed();
    clock.advance(600);
    engine.pause();
    clock.advance(10_000);
    engine.tick();
    expect(engine.getSnapshot()).toMatchObject({ paused: true, activePlayMs: 600 });
    expect(engine.getSnapshot().variables.s).toBe("");
    expect(engine.submitInteraction({ interactionId: "k" })).toEqual({ status: "ignored", reason: "paused" });
    engine.resume();
    clock.advance(400);
    expect(engine.submitInteraction({ interactionId: "k" })).toEqual({ status: "accepted" });
    expect(engine.getSnapshot().history[0]).toMatchObject({ outcome: "success", reactionMs: 1000 });
  });

  it("fires timer.start in deadline order and honours timer.cancel", () => {
    const { engine, clock } = boot(
      project([
        scene("a", {
          rules: [
            onEnter("start", [
              { type: "timer.start", timerId: "t2", durationMs: 200 },
              { type: "timer.start", timerId: "t1", durationMs: 100 },
              { type: "timer.start", timerId: "t3", durationMs: 150 },
            ]),
            { id: "r1", trigger: { type: "timer.elapsed", timerId: "t1" }, actions: [set("s", "1"), { type: "timer.cancel", timerId: "t3" }] },
            { id: "r2", trigger: { type: "timer.elapsed", timerId: "t2" }, actions: [add("n", 1)] },
            { id: "r3", trigger: { type: "timer.elapsed", timerId: "t3" }, actions: [set("flag", true)] },
          ],
        }),
      ]),
    );
    expect(engine.getSnapshot().pendingTimers).toHaveLength(3);
    clock.advance(500);
    engine.tick();
    expect(engine.getSnapshot().variables).toEqual({ n: 1, s: "1", flag: false });
    expect(engine.getSnapshot().pendingTimers).toEqual([]);
  });

  it("drops pending timers when the scene changes", () => {
    const { engine, clock } = boot(
      project([
        scene("a", { interactions: [keyInteraction("k")], rules: [onEnter("t", [{ type: "timer.start", timerId: "t", durationMs: 50 }]), { id: "late", trigger: { type: "timer.elapsed", timerId: "t" }, actions: [set("s", "late")] }, onResult("go", "k", [goto("b")])] }),
        scene("b"),
      ]),
    );
    engine.submitInteraction({ interactionId: "k" });
    clock.advance(100);
    engine.tick();
    expect(engine.getSnapshot().variables.s).toBe("");
  });
});

describe("external commands and completions", () => {
  const external = () =>
    boot(
      project([
        scene("a", {
          interactions: [keyInteraction("k")],
          rules: [
            onEnter("fx", [
              { type: "animation.play", clipId: "clip" },
              { type: "audio.play", assetId: "sfx", playbackId: "scene-sound", channel: "effects", loop: false, scope: "scene", volume: 0.5 },
              { type: "audio.play", assetId: "sfx", playbackId: "story-music", channel: "music", loop: true, scope: "story", volume: 1 },
            ]),
            { id: "anim-done", trigger: { type: "animation.finished", clipId: "clip" }, actions: [add("n", 1)] },
            { id: "audio-done", trigger: { type: "audio.finished", playbackId: "scene-sound" }, actions: [add("n", 10)] },
            onResult("go", "k", [goto("b")]),
          ],
        }),
        scene("b"),
      ], [clip("a")]),
    );

  it("emits typed commands carrying tokens and never runs browser APIs", () => {
    const { commands } = external();
    expect(commands).toEqual([
      { type: "scene.entered", sceneId: "a", generation: 1 },
      { type: "animation.play", clipId: "clip", token: expect.any(Number), generation: 1, atMs: 0 },
      { type: "audio.play", assetId: "sfx", playbackId: "scene-sound", token: expect.any(Number), channel: "effects", loop: false, scope: "scene", volume: 0.5 },
      { type: "audio.play", assetId: "sfx", playbackId: "story-music", token: expect.any(Number), channel: "music", loop: true, scope: "story", volume: 1 },
    ]);
  });

  it("ignores duplicate or unknown completions and applies final animation values once", () => {
    const { engine, commands } = external();
    const animation = commands.find((c) => c.type === "animation.play")!;
    const token = (animation as { token: number }).token;
    expect(engine.send({ type: "animation.finished", clipId: "clip", token: token + 99 })).toEqual({ status: "ignored", reason: "unknown-animation" });
    expect(engine.send({ type: "animation.finished", clipId: "clip", token })).toEqual({ status: "accepted" });
    expect(engine.send({ type: "animation.finished", clipId: "clip", token })).toEqual({ status: "ignored", reason: "unknown-animation" });
    expect(engine.getSnapshot().variables.n).toBe(1);
    expect(engine.getSnapshot().instances[0]?.transform.opacity).toBe(0.25);
    const audio = commands.find((c) => c.type === "audio.play" && c.playbackId === "scene-sound") as { token: number };
    expect(engine.send({ type: "audio.finished", playbackId: "scene-sound", token: audio.token })).toEqual({ status: "accepted" });
    expect(engine.send({ type: "audio.finished", playbackId: "scene-sound", token: audio.token })).toEqual({ status: "ignored", reason: "unknown-playback" });
    expect(engine.getSnapshot().variables.n).toBe(11);
  });

  it("cancels scene resources on transition, keeps story audio and ignores late completions", () => {
    const { engine, commands } = external();
    const animation = commands.find((c) => c.type === "animation.play") as { token: number };
    const sound = commands.find((c) => c.type === "audio.play" && c.playbackId === "scene-sound") as { token: number };
    commands.length = 0;
    engine.submitInteraction({ interactionId: "k" });
    expect(commands.map((c) => c.type)).toEqual(["animation.cancel", "audio.stop", "scene.entered"]);
    expect(engine.getSnapshot().activePlayback.map((p) => p.playbackId)).toEqual(["story-music"]);
    expect(engine.send({ type: "animation.finished", clipId: "clip", token: animation.token })).toMatchObject({ status: "ignored" });
    expect(engine.send({ type: "audio.finished", playbackId: "scene-sound", token: sound.token })).toMatchObject({ status: "ignored" });
    expect(engine.getSnapshot().variables.n).toBe(0);
  });

  it("cancels an animation silently when a direct write takes over its property", () => {
    const { engine, commands } = boot(
      project([scene("a", { rules: [onEnter("play", [{ type: "animation.play", clipId: "clip" }, { type: "panel.patch", instanceId: "a-box", patch: { opacity: 0.9 } }]), { id: "f", trigger: { type: "animation.finished", clipId: "clip" }, actions: [add("n", 1)] }] })], [clip("a")]),
    );
    expect(commands.map((c) => c.type)).toEqual(["scene.entered", "animation.play", "animation.cancel"]);
    expect(engine.getSnapshot().activeAnimations).toEqual([]);
  });
});

describe("state observation", () => {
  it("serves deeply frozen snapshots and notifies subscribers until unsubscribed", () => {
    const { engine } = boot(demo);
    const snapshot = engine.getSnapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(() => {
      (snapshot.variables as Record<string, unknown>).name = "hack";
    }).toThrow();
    expect(() => (snapshot.instances[0]!.transform as { x: number }).x = 5).toThrow();
    const seen: string[] = [];
    const off = engine.subscribe((s) => seen.push(String(s.variables.name)));
    engine.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    expect(seen).toEqual(["Ana"]);
    off();
    engine.start();
    expect(seen).toEqual(["Ana"]);
    expect(snapshot.variables.name).toBe("");
  });

  it("survives throwing listeners and defers reentrant submissions to the processing loop", () => {
    const { engine } = boot(demo);
    engine.subscribe(() => {
      throw new Error("boom");
    });
    let reentered = false;
    engine.subscribe((s) => {
      if (s.variables.name === "Ana" && !reentered) {
        reentered = true;
        engine.submitInteraction({ interactionId: "reaction-key" });
      }
    });
    engine.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    expect(engine.getSnapshot().history.map((h) => h.interactionId)).toEqual(["name-entry", "reaction-key"]);
    expect(engine.getSnapshot().diagnostics.some((d) => d.code === "listener.error")).toBe(true);
  });
});

describe("runtime demo story and checkpoints", () => {
  const play = (name: string, waitMs: number) => {
    const harness = boot(demo);
    harness.engine.submitInteraction({ interactionId: "name-entry", value: name });
    harness.clock.advance(waitMs);
    harness.engine.submitInteraction({ interactionId: "reaction-key", code: "Space" });
    return harness;
  };

  it("takes route A after a fast reaction and keeps the original name", () => {
    const { engine } = play("Lucía", 500);
    expect(engine.getSnapshot().variables).toMatchObject({ name: "Lucía", fast: true });
    engine.submitInteraction({ interactionId: "route-choice", value: "path-a" });
    expect(engine.getSnapshot()).toMatchObject({ status: "ended", sceneId: "ending-a", variables: { name: "Lucía", ending: "a", fast: true } });
  });

  it("takes route B after a slow reaction", () => {
    const { engine } = play("Leo", 1500);
    expect(engine.getSnapshot().variables.fast).toBe(false);
    engine.submitInteraction({ interactionId: "route-choice", value: "path-b" });
    expect(engine.getSnapshot()).toMatchObject({ status: "ended", variables: { name: "Leo", ending: "b" } });
  });

  it("treats a key timeout as a non-fast outcome", () => {
    const { engine, clock } = boot(demo);
    engine.submitInteraction({ interactionId: "name-entry", value: "Mia" });
    clock.advance(3001);
    engine.tick();
    expect(engine.getSnapshot().variables.fast).toBe(false);
    expect(engine.getSnapshot().history.at(-1)).toMatchObject({ interactionId: "reaction-key", outcome: "timeout" });
    expect(engine.getSnapshot().diagnostics).toEqual([]);
  });

  it("creates checkpoints only in stable states", () => {
    const { engine, commands, clock } = boot(demo);
    engine.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    expect(engine.getSnapshot().stable).toBe(false);
    expect(engine.createCheckpoint()).toMatchObject({ ok: false });
    expect(commands.some((c) => c.type === "checkpoint.created")).toBe(false);
    clock.advance(100);
    engine.submitInteraction({ interactionId: "reaction-key" });
    const created = commands.filter((c) => c.type === "checkpoint.created");
    expect(created).toHaveLength(1);
    const result = engine.createCheckpoint();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(CheckpointSchema.safeParse(result.checkpoint).success).toBe(true);
      expect(result.checkpoint).toMatchObject({
        sceneId: "opening",
        enabledInteractionIds: ["route-choice"],
        consumedRuleIds: ["count-visit"],
        activePlayMs: 100,
      });
      expect(result.checkpoint).toEqual(engine.getLastCheckpoint());
    }
  });

  it("warns instead of saving when checkpoint.save runs in an unstable state", () => {
    const { engine, commands } = boot(
      project([scene("a", { interactions: [keyInteraction("k", 500)], rules: [onEnter("save", [{ type: "checkpoint.save" }])] })]),
    );
    expect(commands.some((c) => c.type === "checkpoint.created")).toBe(false);
    expect(engine.getSnapshot().diagnostics.map(({ code }) => code)).toEqual(["checkpoint.unstable"]);
    expect(engine.getLastCheckpoint()).toBeUndefined();
  });

  it("refuses checkpoints while animations or timers are pending", () => {
    const animating = boot(project([scene("a", { rules: [onEnter("p", [{ type: "animation.play", clipId: "clip" }])] })], [clip("a")]));
    expect(animating.engine.createCheckpoint()).toMatchObject({ ok: false });
    const timing = boot(project([scene("a", { rules: [onEnter("p", [{ type: "timer.start", timerId: "t", durationMs: 10 }]), { id: "x", trigger: { type: "timer.elapsed", timerId: "t" }, actions: [] }] })]));
    expect(timing.engine.createCheckpoint()).toMatchObject({ ok: false });
  });

  const savedGame = () => {
    const harness = play("Ana", 200);
    const checkpoint = harness.engine.getLastCheckpoint()!;
    const save = harness.engine.createSaveGame(checkpoint, { saveId: "save-1", createdAt: "2026-01-01T00:00:00.000Z" });
    return { ...harness, save };
  };

  it("restores into a fresh engine without repeating scene.enter, effects or decisions", () => {
    const { save, engine: original } = savedGame();
    expect(SaveGameSchema.safeParse(save).success).toBe(true);
    const target = boot(demo);
    target.engine.submitInteraction({ interactionId: "name-entry", value: "Other" });
    target.commands.length = 0;
    expect(target.engine.restoreSaveGame(save)).toEqual({ ok: true });
    expect(target.commands.map((c) => c.type)).toEqual(["scene.restored"]);
    const state = target.engine.getSnapshot();
    expect(state.variables).toEqual(original.getSnapshot().variables);
    expect(state.variables).toMatchObject({ name: "Ana", visits: 1, fast: true });
    expect(state.consumedRuleIds).toEqual(["count-visit"]);
    expect(state.history).toEqual(original.getSnapshot().history);
    expect(state.enabledInteractions.map((i) => i.interactionId)).toEqual(["route-choice"]);
    expect(state.activePlayMs).toBe(save.checkpoint.activePlayMs);
    target.engine.submitInteraction({ interactionId: "route-choice", value: "path-b" });
    expect(target.engine.getSnapshot().variables).toMatchObject({ name: "Ana", ending: "b" });
  });

  it("restores into a never-started engine and invalidates tokens of the previous state", () => {
    const { save } = savedGame();
    const engine = createEngine(demo, { clock: new FakeClock() });
    expect(engine.restoreSaveGame(save)).toEqual({ ok: true });
    expect(engine.getSnapshot()).toMatchObject({ status: "running", sceneId: "opening" });
    const generation = engine.getSnapshot().sceneGeneration;
    engine.restoreSaveGame(save);
    expect(engine.getSnapshot().sceneGeneration).toBeGreaterThan(generation);
    expect(engine.submitInteraction({ interactionId: "route-choice", value: "path-a", sceneGeneration: generation })).toMatchObject({ status: "ignored" });
  });

  it("rejects incompatible or corrupted saves", () => {
    const { save, engine } = savedGame();
    const reason = (value: unknown) => {
      const result = engine.restoreSaveGame(value);
      return result.ok ? "ok" : result.reason;
    };
    expect(reason({ ...save, projectId: "other" })).toBe("incompatible-project");
    expect(reason({ ...save, contentVersion: "2.0.0" })).toBe("incompatible-version");
    expect(reason({ ...save, saveSchemaVersion: "9.9.9" })).toBe("invalid-save");
    expect(reason(null)).toBe("invalid-save");
    expect(reason({ ...save, checkpoint: { ...save.checkpoint, sceneId: "nowhere" } })).toBe("invalid-checkpoint");
    expect(reason({ ...save, checkpoint: { ...save.checkpoint, variables: { ...save.checkpoint.variables, name: 5 } } })).toBe("invalid-checkpoint");
    expect(reason({ ...save, checkpoint: { ...save.checkpoint, enabledInteractionIds: ["ghost"] } })).toBe("invalid-checkpoint");
    expect(engine.getSnapshot().status).toBe("running");
  });
});

// ---------------------------------------------------------------- ICS-002B regressions

const playClip = (clipId: string) => ({ type: "animation.play" as const, clipId });
const track = (target: object, from: number, to: number) => ({
  target,
  keyframes: [
    { atMs: 0, value: from, easing: "linear" },
    { atMs: 100, value: to, easing: "linear" },
  ],
});
const clipOf = (id: string, tracks: unknown[]) => ({ id, sceneId: "a", durationMs: 100, tracks });
const boxX = { kind: "panel", instanceId: "a-box", property: "x" };
const layerOpacity = { kind: "layer", instanceId: "a-box", layerId: "layer", property: "opacity" };
const tokenOf = (commands: RuntimeCommand[], clipId: string, nth = 0): number =>
  (commands.filter((c) => c.type === "animation.play" && c.clipId === clipId)[nth] as { token: number }).token;

describe("ICS-002B.1 animation track ownership", () => {
  const overlapping = (extraRules: unknown[] = [], extraInteractions: unknown[] = []) =>
    boot(
      project(
        [
          scene("a", {
            interactions: extraInteractions,
            rules: [onEnter("play", [playClip("A"), playClip("B")]), ...extraRules],
          }),
        ],
        [clipOf("A", [track(boxX, 0, 10), track(layerOpacity, 1, 0.2)]), clipOf("B", [track(boxX, 0, 77)])],
      ),
    );

  it("cancels only the lost track and keeps the rest of the playback", () => {
    const { engine, commands } = overlapping();
    expect(commands.filter((c) => c.type.startsWith("animation."))).toEqual([
      { type: "animation.play", clipId: "A", token: expect.any(Number), generation: 1, atMs: 0 },
      { type: "animation.cancelTracks", clipId: "A", token: tokenOf(commands, "A"), targets: [boxX] },
      { type: "animation.play", clipId: "B", token: expect.any(Number), generation: 1, atMs: 0 },
    ]);
    expect(engine.getSnapshot().activeAnimations.map((a) => a.clipId)).toEqual(["A", "B"]);
  });

  it("keeps B's position when A finishes later, and still applies A's remaining opacity", () => {
    const { engine, commands } = overlapping();
    engine.send({ type: "animation.finished", clipId: "B", token: tokenOf(commands, "B") });
    expect(engine.getSnapshot().instances[0]?.transform.x).toBe(77);
    engine.send({ type: "animation.finished", clipId: "A", token: tokenOf(commands, "A") });
    const state = engine.getSnapshot();
    expect(state.instances[0]?.transform.x).toBe(77);
    expect(state.layerOverrides).toEqual([{ instanceId: "a-box", layerId: "layer", opacity: 0.2 }]);
  });

  it("does not let A overwrite a direct write made after it started", () => {
    const { engine, commands } = boot(
      project(
        [scene("a", { interactions: [keyInteraction("k")], rules: [onEnter("play", [playClip("A")]), onResult("w", "k", [{ type: "panel.patch", instanceId: "a-box", patch: { x: 5 } }])] })],
        [clipOf("A", [track(boxX, 0, 10), track(layerOpacity, 1, 0.2)])],
      ),
    );
    engine.submitInteraction({ interactionId: "k" });
    expect(commands.some((c) => c.type === "animation.cancelTracks")).toBe(true);
    engine.send({ type: "animation.finished", clipId: "A", token: tokenOf(commands, "A") });
    expect(engine.getSnapshot().instances[0]?.transform.x).toBe(5);
    expect(engine.getSnapshot().layerOverrides[0]?.opacity).toBe(0.2);
  });

  it("ignores the finish of an older playback of the same clip", () => {
    const { engine, commands } = boot(
      project(
        [scene("a", { rules: [onEnter("play", [playClip("A")]), { id: "again", trigger: { type: "advance" }, actions: [playClip("A")] }, { id: "done", trigger: { type: "animation.finished", clipId: "A" }, actions: [add("n", 1)] }] })],
        [clipOf("A", [track(boxX, 0, 10)])],
      ),
    );
    const first = tokenOf(commands, "A");
    engine.send({ type: "advance" });
    const second = tokenOf(commands, "A", 1);
    expect(second).not.toBe(first);
    expect(commands).toContainEqual({ type: "animation.cancel", clipId: "A", token: first });
    expect(engine.send({ type: "animation.finished", clipId: "A", token: first })).toEqual({ status: "ignored", reason: "unknown-animation" });
    expect(engine.getSnapshot().variables.n).toBe(0);
    expect(engine.send({ type: "animation.finished", clipId: "A", token: second })).toEqual({ status: "accepted" });
    expect(engine.getSnapshot().variables.n).toBe(1);
  });
});

describe("ICS-002B.2 semantic checkpoint validation", () => {
  const world = () =>
    boot(
      project([
        scene("a", {
          interactions: [
            textInteraction("t", 3),
            keyInteraction("kt", 500, false),
            keyInteraction("k", undefined, false),
            { id: "c", type: "choice", prompt: "?", options: [{ id: "o1", label: "1" }], initiallyEnabled: false },
          ],
          rules: [onEnter("once-rule", [add("n", 1)], { once: true }), onEnter("many", [add("n", 1)])],
        }),
        scene("b"),
      ]),
    );
  const base = () => {
    const harness = world();
    const result = harness.engine.createCheckpoint();
    if (!result.ok) throw new Error(result.reason);
    return { ...harness, checkpoint: result.checkpoint };
  };
  const entry = (extra: object) => ({ sceneId: "a", interactionId: "t", outcome: "success" as const, value: "ab" as string | number, ...extra });
  const mutations: [string, (c: ReturnType<typeof clone<ReturnType<typeof base>["checkpoint"]>>) => void][] = [
    ["extra instance", (c) => c.instances.push({ ...clone(c.instances[0]!), id: "ghost" })],
    ["missing instance", (c) => void (c.instances = [])],
    ["duplicate instance", (c) => c.instances.push(clone(c.instances[0]!))],
    ["wrong panel", (c) => void (c.instances[0]!.panelId = "other")],
    ["unknown layer", (c) => c.layerOverrides.push({ instanceId: "a-box", layerId: "nope", opacity: 0.5 })],
    ["override of foreign instance", (c) => c.layerOverrides.push({ instanceId: "b-box", layerId: "layer", opacity: 0.5 })],
    ["duplicate overrides", (c) => c.layerOverrides.push({ instanceId: "a-box", layerId: "layer", opacity: 0.1 }, { instanceId: "a-box", layerId: "layer", opacity: 0.9 })],
    ["unknown rule", (c) => void (c.consumedRuleIds = ["ghost"])],
    ["non-once rule", (c) => void (c.consumedRuleIds = ["many"])],
    ["duplicate consumed rule", (c) => void (c.consumedRuleIds = ["once-rule", "once-rule"])],
    ["duplicate enabled interaction", (c) => void (c.enabledInteractionIds = ["t", "t"])],
    ["timed interaction enabled", (c) => void (c.enabledInteractionIds = ["kt"])],
    ["history of unknown scene", (c) => c.history.push(entry({ sceneId: "zzz" }))],
    ["history of unknown interaction", (c) => c.history.push(entry({ interactionId: "zzz" }))],
    ["history of interaction from another scene", (c) => c.history.push(entry({ sceneId: "b" }))],
    ["text value of wrong type", (c) => c.history.push(entry({ value: 5 }))],
    ["text value too long", (c) => c.history.push(entry({ value: "abcd" }))],
    ["unknown choice option", (c) => c.history.push(entry({ interactionId: "c", value: "o9" }))],
    ["value on a key interaction", (c) => c.history.push(entry({ interactionId: "k" }))],
    ["timeout of an untimed interaction", (c) => c.history.push({ sceneId: "a", interactionId: "k", outcome: "timeout" })],
    ["timeout carrying a value", (c) => c.history.push({ sceneId: "a", interactionId: "kt", outcome: "timeout", value: "x" })],
  ];

  it("accepts the untouched checkpoint", () => {
    const { checkpoint, engine } = base();
    const save = engine.createSaveGame(checkpoint, { saveId: "s", createdAt: "2026-01-01T00:00:00.000Z" });
    expect(engine.restoreSaveGame(save)).toEqual({ ok: true });
    const withHistory = clone(checkpoint);
    withHistory.history.push(entry({}), { sceneId: "a", interactionId: "kt", outcome: "timeout" });
    expect(engine.restoreSaveGame({ ...save, checkpoint: withHistory })).toEqual({ ok: true });
  });

  it.each(mutations)("rejects %s without touching the engine or emitting effects", (_name, mutate) => {
    const { checkpoint, engine, commands } = base();
    const broken = clone(checkpoint);
    mutate(broken);
    const save = engine.createSaveGame(broken, { saveId: "s", createdAt: "2026-01-01T00:00:00.000Z" });
    const before = engine.getSnapshot();
    const seen: unknown[] = [];
    engine.subscribe((s) => seen.push(s));
    const emitted = commands.length;
    expect(engine.restoreSaveGame(save)).toMatchObject({ ok: false, reason: "invalid-checkpoint" });
    expect(engine.getSnapshot()).toBe(before);
    expect(commands).toHaveLength(emitted);
    expect(seen).toEqual([]);
  });
});

describe("ICS-002B.3 global pause", () => {
  const audioAndAnimation = () =>
    boot(
      project(
        [
          scene("a", {
            rules: [
              onEnter("fx", [
                playClip("A"),
                { type: "audio.play", assetId: "sfx", playbackId: "snd", channel: "effects", loop: false, scope: "scene", volume: 1 },
                { type: "timer.start", timerId: "t", durationMs: 100 },
              ]),
              { id: "anim", trigger: { type: "animation.finished", clipId: "A" }, actions: [add("n", 1), goto("b")] },
              { id: "audio", trigger: { type: "audio.finished", playbackId: "snd" }, actions: [add("n", 10)] },
              { id: "timer", trigger: { type: "timer.elapsed", timerId: "t" }, actions: [add("n", 100)] },
            ],
          }),
          scene("b"),
        ],
        [clipOf("A", [track(boxX, 0, 10)])],
      ),
    );
  const audioToken = (commands: RuntimeCommand[]) => (commands.find((c) => c.type === "audio.play") as { token: number }).token;

  it("emits typed pause and resume commands and freezes the logical clock", () => {
    const { engine, commands, clock } = audioAndAnimation();
    commands.length = 0;
    clock.advance(30);
    engine.pause();
    const frozen = engine.getSnapshot().activePlayMs;
    clock.advance(1000);
    engine.tick();
    expect(engine.getSnapshot().activePlayMs).toBe(frozen);
    engine.resume();
    expect(commands.map((c) => c.type)).toEqual(["runtime.paused", "runtime.resumed"]);
    expect(engine.getSnapshot().activePlayMs).toBe(30);
  });

  it("defers audio completions during pause and applies them once on resume", () => {
    const { engine, commands } = audioAndAnimation();
    const token = audioToken(commands);
    engine.pause();
    expect(engine.send({ type: "audio.finished", playbackId: "snd", token })).toEqual({ status: "deferred", reason: "paused" });
    expect(engine.send({ type: "audio.finished", playbackId: "snd", token })).toMatchObject({ status: "ignored" });
    expect(engine.send({ type: "audio.finished", playbackId: "snd", token: token + 99 })).toMatchObject({ status: "ignored" });
    expect(engine.getSnapshot().variables.n).toBe(0);
    expect(engine.getSnapshot().stable).toBe(false);
    engine.resume();
    expect(engine.getSnapshot().variables.n).toBe(10);
    expect(engine.send({ type: "audio.finished", playbackId: "snd", token })).toMatchObject({ status: "ignored" });
  });

  it("does not change scene during pause and revalidates deferred tokens on resume", () => {
    const { engine, commands } = audioAndAnimation();
    const animation = tokenOf(commands, "A");
    const audio = audioToken(commands);
    engine.pause();
    engine.send({ type: "animation.finished", clipId: "A", token: animation });
    engine.send({ type: "audio.finished", playbackId: "snd", token: audio });
    expect(engine.getSnapshot()).toMatchObject({ sceneId: "a", paused: true });
    expect(engine.getSnapshot().instances[0]?.transform.x).toBe(0);
    engine.resume();
    // The animation completion leaves the scene; the scene-scoped audio completion is no longer valid.
    expect(engine.getSnapshot()).toMatchObject({ sceneId: "b" });
    expect(engine.getSnapshot().variables.n).toBe(1);
  });

  it("neither fires timers nor accepts input or advance while paused", () => {
    const { engine, clock } = audioAndAnimation();
    clock.advance(50);
    engine.pause();
    clock.advance(500);
    engine.tick();
    expect(engine.send({ type: "advance" })).toEqual({ status: "ignored", reason: "paused" });
    expect(engine.getSnapshot().variables.n).toBe(0);
    engine.resume();
    engine.tick();
    expect(engine.getSnapshot().variables.n).toBe(0);
    clock.advance(49);
    engine.tick();
    expect(engine.getSnapshot().variables.n).toBe(0);
    clock.advance(1);
    engine.tick();
    expect(engine.getSnapshot().variables.n).toBe(100);
  });

  it("does not run timer-driven transitions while paused", () => {
    const { engine, clock } = boot(
      project([scene("a", { rules: [onEnter("go", [{ type: "timer.start", timerId: "t", durationMs: 100 }]), { id: "t", trigger: { type: "timer.elapsed", timerId: "t" }, actions: [goto("b")] }] }), scene("b")]),
    );
    clock.advance(99);
    engine.pause();
    clock.advance(10_000);
    engine.tick();
    expect(engine.getSnapshot().sceneId).toBe("a");
    engine.resume();
    clock.advance(1);
    engine.tick();
    expect(engine.getSnapshot().sceneId).toBe("b");
  });
});

describe("ICS-002B.4 stale events and ordering", () => {
  const swapping = (trigger: unknown[]) =>
    boot(
      project([
        scene("a", { interactions: [keyInteraction("k", 100)], rules: [...trigger, onResult("timeout", "k", [goto("b")])] }),
        scene("b", { interactions: [keyInteraction("k")], rules: [] }),
      ]),
    );

  it("re-validates scene generation after timers resolved inside submitInteraction", () => {
    const { engine, clock } = swapping([]);
    const generation = engine.getSnapshot().sceneGeneration;
    clock.advance(150);
    expect(engine.submitInteraction({ interactionId: "k", sceneGeneration: generation })).toEqual({ status: "ignored", reason: "stale-scene" });
    expect(engine.getSnapshot()).toMatchObject({ sceneId: "b" });
    expect(engine.getSnapshot().history.map((h) => h.outcome)).toEqual(["timeout"]);
    expect(engine.getSnapshot().enabledInteractions.map((i) => i.interactionId)).toEqual(["k"]);
  });

  it("rejects the old activation token when the new scene reuses the interaction ID", () => {
    const { engine, clock } = swapping([]);
    const token = engine.getSnapshot().enabledInteractions[0]!.activationToken;
    clock.advance(150);
    expect(engine.submitInteraction({ interactionId: "k", activationToken: token })).toEqual({ status: "ignored", reason: "stale-activation" });
    expect(engine.getSnapshot().history).toHaveLength(1);
  });

  it("resolves due timers before advance and external completions", () => {
    const { engine, clock, commands } = boot(
      project(
        [
          scene("a", { rules: [onEnter("go", [{ type: "timer.start", timerId: "t", durationMs: 100 }, playClip("A")]), { id: "t", trigger: { type: "timer.elapsed", timerId: "t" }, actions: [goto("b")] }] }),
          scene("b"),
        ],
        [clipOf("A", [track(boxX, 0, 10)])],
      ),
    );
    const generation = engine.getSnapshot().sceneGeneration;
    const token = tokenOf(commands, "A");
    clock.advance(100);
    expect(engine.send({ type: "advance", sceneGeneration: generation })).toEqual({ status: "ignored", reason: "stale-scene" });
    expect(engine.send({ type: "animation.finished", clipId: "A", token })).toMatchObject({ status: "ignored" });
    expect(engine.getSnapshot().sceneId).toBe("b");
  });

  it("still accepts a key press exactly at the deadline", () => {
    const { engine, clock } = swapping([]);
    clock.advance(100);
    expect(engine.submitInteraction({ interactionId: "k", code: "Space" })).toEqual({ status: "accepted" });
    expect(engine.getSnapshot().history[0]?.outcome).toBe("success");
  });

  it("validates physical key codes from keyboard adapters", () => {
    const { engine } = swapping([]);
    expect(engine.submitInteraction({ interactionId: "k", code: "KeyA" })).toEqual({ status: "rejected", reason: "wrong-key" });
    expect(engine.submitInteraction({ interactionId: "k", code: 32 as unknown as string })).toEqual({ status: "rejected", reason: "wrong-key" });
    expect(engine.getSnapshot().history).toEqual([]);
  });

  it("queues calls made from listeners instead of running them inline", () => {
    const { engine } = boot(demo);
    const observed: { result: unknown; historyInside: number }[] = [];
    let reentered = false;
    engine.subscribe((s) => {
      if (s.variables.name === "Ana" && !reentered) {
        reentered = true;
        const result = engine.submitInteraction({ interactionId: "reaction-key" });
        observed.push({ result, historyInside: engine.getSnapshot().history.length });
      }
    });
    engine.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    expect(observed).toEqual([{ result: { status: "deferred", reason: "reentrant" }, historyInside: 1 }]);
    expect(engine.getSnapshot().history.map((h) => h.interactionId)).toEqual(["name-entry", "reaction-key"]);
  });
});

describe("ICS-002B.5 time freezes when the story stops", () => {
  it("keeps active time constant after story.end", () => {
    const { engine, clock } = boot(
      project([scene("a", { interactions: [keyInteraction("k")], rules: [onResult("end", "k", [{ type: "story.end" }])] })]),
    );
    clock.advance(40);
    engine.submitInteraction({ interactionId: "k" });
    expect(engine.getSnapshot().status).toBe("ended");
    clock.advance(500);
    expect(engine.getSnapshot().activePlayMs).toBe(40);
    engine.tick();
    clock.advance(500);
    expect(engine.getSnapshot().activePlayMs).toBe(40);
  });

  it("keeps active time constant after a fault", () => {
    const { engine, clock } = boot(
      project([scene("a", { rules: [onEnter("loop", [goto("a")])] })]),
      { maxAutoTransitions: 3 },
    );
    expect(engine.getSnapshot().status).toBe("faulted");
    const frozen = engine.getSnapshot().activePlayMs;
    clock.advance(900);
    expect(engine.getSnapshot().activePlayMs).toBe(frozen);
  });
});

describe("ICS-002B.7 immutability of commands", () => {
  it("delivers deeply frozen commands", () => {
    const { commands } = boot(
      project([scene("a", { rules: [onEnter("fx", [playClip("A")])] })], [clipOf("A", [track(boxX, 0, 10)])]),
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(Object.isFrozen(command)).toBe(true);
  });
});

describe("ICS-002B review 2", () => {
  const timerSwap = () => {
    const h = boot(
      project([
        scene("a", { interactions: [keyInteraction("k")], rules: [onEnter("go", [{ type: "timer.start", timerId: "t", durationMs: 100 }]), { id: "t", trigger: { type: "timer.elapsed", timerId: "t" }, actions: [goto("b")] }] }),
        scene("b"),
      ]),
    );
    const seen: string[] = [];
    h.engine.subscribe((s) => seen.push(String(s.sceneId)));
    h.commands.length = 0;
    return { ...h, seen, generation: h.engine.getSnapshot().sceneGeneration };
  };

  it("notifies subscribers of timer effects when submitInteraction is rejected", () => {
    const { engine, clock, seen, commands, generation } = timerSwap();
    clock.advance(100);
    expect(engine.submitInteraction({ interactionId: "k", sceneGeneration: generation })).toEqual({ status: "ignored", reason: "stale-scene" });
    expect(seen).toEqual(["b"]);
    expect(commands.map((c) => c.type)).toEqual(["scene.entered"]);
  });

  it("notifies subscribers of timer effects when send is rejected", () => {
    const { engine, clock, seen, commands, generation } = timerSwap();
    clock.advance(100);
    expect(engine.send({ type: "advance", sceneGeneration: generation })).toEqual({ status: "ignored", reason: "stale-scene" });
    expect(seen).toEqual(["b"]);
    expect(commands.map((c) => c.type)).toEqual(["scene.entered"]);
  });

  it("runs tick, pause and resume requested from listeners exactly once, in order", () => {
    const { engine, commands, clock } = boot(demo);
    const order: string[] = [];
    let step = 0;
    engine.subscribe(() => {
      if (step === 0) {
        step = 1;
        engine.pause();
        engine.tick();
        engine.resume();
      }
    });
    engine.onCommand((c) => {
      if (c.type === "runtime.paused" || c.type === "runtime.resumed") order.push(c.type);
    });
    clock.advance(10);
    engine.submitInteraction({ interactionId: "name-entry", value: "Ana" });
    expect(order).toEqual(["runtime.paused", "runtime.resumed"]);
    expect(engine.getSnapshot().paused).toBe(false);
    expect(commands.filter((c) => c.type === "runtime.paused")).toHaveLength(1);
  });

  it("runs pause and resume requested from command listeners", () => {
    const { engine, commands } = boot(demo);
    engine.onCommand((c) => {
      if (c.type === "runtime.paused") engine.resume();
    });
    engine.subscribe(() => undefined);
    engine.pause();
    expect(engine.getSnapshot().paused).toBe(false);
    expect(commands.filter((c) => c.type === "runtime.resumed")).toHaveLength(1);
  });
});
