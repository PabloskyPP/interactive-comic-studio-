// @vitest-environment jsdom
import { FakeClock, createEngine, type NarrativeEngine } from "@ics/runtime";
import { validateProject, type Project } from "@ics/schema";
import { describe, expect, it } from "vitest";
import storyData from "../../../../projects/interactions-demo/project.json";
import { createPauseController } from "../adapters/host-adapter.js";
import {
  isActivatableTarget,
  isEditableTarget,
  resolveKeyInteraction,
  shouldHandleKeyEvent,
} from "../adapters/keyboard-adapter.js";
import {
  captureActivation,
  getEnabledInteractions,
  sendAdvance,
  submitActivation,
} from "../adapters/runtime-adapter.js";

const validation = validateProject(storyData);
if (!validation.valid || !validation.project) throw new Error("invalid fixture");
const project: Project = validation.project;

function toReflex(clock = new FakeClock(0)): { engine: NarrativeEngine; clock: FakeClock } {
  const engine = createEngine(project, { clock });
  engine.start();
  sendAdvance(engine, engine.getSnapshot());
  const ask = captureActivation(project, engine.getSnapshot(), "name-entry")!;
  submitActivation(engine, ask.activation, { value: "Ana" });
  sendAdvance(engine, engine.getSnapshot());
  for (const id of ["take-key", "door"]) {
    const entry = captureActivation(project, engine.getSnapshot(), id)!;
    submitActivation(engine, entry.activation);
  }
  return { engine, clock };
}

const event = (over: Record<string, unknown> = {}) => ({
  code: "Space",
  repeat: false,
  isComposing: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  defaultPrevented: false,
  target: document.body,
  ...over,
});

describe("key event filtering", () => {
  it("accepts a plain key press on the body", () => {
    expect(shouldHandleKeyEvent(event())).toBe(true);
  });
  it("rejects repeats, IME, shortcuts and handled events", () => {
    expect(shouldHandleKeyEvent(event({ repeat: true }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ isComposing: true }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ keyCode: 229 }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ ctrlKey: true }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ defaultPrevented: true }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ code: "Unidentified" }))).toBe(false);
  });
  it("leaves Space/Enter to focused buttons but not other keys", () => {
    const button = document.createElement("button");
    expect(isActivatableTarget(button)).toBe(true);
    expect(shouldHandleKeyEvent(event({ target: button }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ code: "Enter", target: button }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ code: "KeyA", target: button }))).toBe(true);
  });
  it("never reacts to typing in editable controls", () => {
    const input = document.createElement("input");
    const area = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(area)).toBe(true);
    expect(isEditableTarget(editable)).toBe(true);
    expect(shouldHandleKeyEvent(event({ target: input }))).toBe(false);
    expect(shouldHandleKeyEvent(event({ code: "KeyA", target: area }))).toBe(false);
    expect(isEditableTarget(document.body)).toBe(false);
  });
  it("treats ARIA buttons as activatable", () => {
    const div = document.createElement("div");
    div.setAttribute("role", "button");
    expect(isActivatableTarget(div)).toBe(true);
  });
});

describe("key interactions against the real runtime", () => {
  it("resolves only the configured physical code", () => {
    const { engine } = toReflex();
    const enabled = getEnabledInteractions(project, engine.getSnapshot());
    expect(resolveKeyInteraction(enabled, "Space")?.interaction.id).toBe("react");
    expect(resolveKeyInteraction(enabled, "KeyA")).toBeUndefined();
  });

  it("measures reactionMs with the injected clock and resolves once", () => {
    const { engine, clock } = toReflex();
    const entry = captureActivation(project, engine.getSnapshot(), "react")!;
    clock.advance(500);
    expect(submitActivation(engine, entry.activation, { code: "Space" }).status).toBe("accepted");
    expect(engine.getSnapshot().sceneId).toBe("decision");
    expect(engine.getSnapshot().variables.speed).toBe("rápidos");
    expect(submitActivation(engine, entry.activation, { code: "Space" }).status).not.toBe("accepted");
  });

  it("rejects a wrong code without leaving the scene", () => {
    const { engine } = toReflex();
    const entry = captureActivation(project, engine.getSnapshot(), "react")!;
    expect(submitActivation(engine, entry.activation, { code: "KeyA" }).status).toBe("rejected");
    expect(engine.getSnapshot().sceneId).toBe("reflex");
  });

  it("does not let a stale activation from an earlier scene act", () => {
    const { engine } = toReflex();
    const entry = captureActivation(project, engine.getSnapshot(), "react")!;
    submitActivation(engine, entry.activation, { code: "Space" });
    const choice = captureActivation(project, engine.getSnapshot(), "route")!;
    const result = submitActivation(engine, entry.activation, { code: "Space" });
    expect(result.status).not.toBe("accepted");
    expect(engine.getSnapshot().sceneId).toBe("decision");
    expect(choice.activation.sceneGeneration).toBeGreaterThan(entry.activation.sceneGeneration);
  });

  it("refuses an activation captured in a previous run without calling the engine", () => {
    const { engine } = toReflex();
    const entry = captureActivation(project, engine.getSnapshot(), "react")!;
    engine.start();
    expect(submitActivation(engine, entry.activation, { code: "Space" })).toEqual({
      status: "ignored",
      reason: "stale-run",
    });
    expect(engine.getSnapshot().sceneId).toBe("intro");
  });

  it("blocks input while paused", () => {
    const { engine } = toReflex();
    const entry = captureActivation(project, engine.getSnapshot(), "react")!;
    engine.pause();
    expect(submitActivation(engine, entry.activation, { code: "Space" })).toEqual({
      status: "ignored",
      reason: "blocked",
    });
  });

  it("validates choice ids and text length through the engine", () => {
    const { engine, clock } = toReflex();
    const react = captureActivation(project, engine.getSnapshot(), "react")!;
    clock.advance(100);
    submitActivation(engine, react.activation, { code: "Space" });
    const choice = captureActivation(project, engine.getSnapshot(), "route")!;
    expect(submitActivation(engine, choice.activation, { value: "Abrir de golpe" }).status).toBe("rejected");
    expect(submitActivation(engine, choice.activation, { value: "brave" }).status).toBe("accepted");
  });
});

class FakeDoc extends EventTarget {
  visibilityState: "hidden" | "visible" = "visible";
  set(state: "hidden" | "visible") {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

describe("pause controller", () => {
  const doc = () => new FakeDoc();
  const make = (d: FakeDoc) => {
    const engine = createEngine(project, { clock: new FakeClock(0) });
    engine.start();
    return { engine, controller: createPauseController(engine, { document: d as unknown as Document }) };
  };

  it("pauses while hidden and resumes when visible again", () => {
    const d = doc();
    const { engine } = make(d);
    d.set("hidden");
    expect(engine.getSnapshot().paused).toBe(true);
    d.set("visible");
    expect(engine.getSnapshot().paused).toBe(false);
  });

  it("keeps a manual pause across hide/show", () => {
    const d = doc();
    const { engine, controller } = make(d);
    controller.pause();
    d.set("hidden");
    d.set("visible");
    expect(engine.getSnapshot().paused).toBe(true);
    controller.resume();
    expect(engine.getSnapshot().paused).toBe(false);
  });

  it("stays paused after a manual resume while still hidden", () => {
    const d = doc();
    const { engine, controller } = make(d);
    controller.pause();
    d.set("hidden");
    controller.resume();
    expect(engine.getSnapshot().paused).toBe(true);
    d.set("visible");
    expect(engine.getSnapshot().paused).toBe(false);
  });

  it("restart while hidden gives a clean, paused run that resumes on show", () => {
    const d = doc();
    const { engine, controller } = make(d);
    controller.pause();
    d.set("hidden");
    engine.start();
    expect(engine.getSnapshot().paused).toBe(true);
    d.set("visible");
    expect(engine.getSnapshot().paused).toBe(false);
  });

  it("restart while visible drops the manual pause", () => {
    const d = doc();
    const { engine, controller } = make(d);
    controller.pause();
    engine.start();
    expect(engine.getSnapshot().paused).toBe(false);
  });

  it("does not resume a pause it does not own, and cleans up on dispose", () => {
    const d = doc();
    const { engine, controller } = make(d);
    engine.pause();
    d.set("hidden");
    d.set("visible");
    expect(engine.getSnapshot().paused).toBe(true);
    engine.resume();
    d.set("hidden");
    controller.dispose();
    expect(engine.getSnapshot().paused).toBe(false);
    d.set("hidden");
    expect(engine.getSnapshot().paused).toBe(false);
  });
});
