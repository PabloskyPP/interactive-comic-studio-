// @vitest-environment jsdom
import { StrictMode, act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FakeClock, createEngine, type NarrativeEngine } from "@ics/runtime";
import { validateProject, type Project } from "@ics/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import storyData from "../../../../projects/interactions-demo/project.json";
import { sendAdvance, captureActivation, submitActivation } from "../adapters/runtime-adapter.js";
import { AdvanceControl } from "../components/AdvanceControl.js";
import { ChoicePrompt } from "../components/ChoicePrompt.js";
import { InteractionPrompts } from "../components/InteractionPrompts.js";
import { TextPrompt } from "../components/TextPrompt.js";
import type { ChoiceInteraction, InteractionOutcome, TextInteraction } from "../types.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const validation = validateProject(storyData);
if (!validation.valid || !validation.project) throw new Error("invalid fixture");
const project: Project = validation.project;

let container: HTMLDivElement;
let root: Root;
let engine: NarrativeEngine;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  engine = createEngine(project, { clock: new FakeClock(0) });
  engine.start();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (node: React.ReactNode) => act(() => root.render(<StrictMode>{node}</StrictMode>));
const click = (element: Element | null | undefined) => act(() => void (element as HTMLElement).click());
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const submitForm = (form: HTMLFormElement) => act(() => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

function goTo(sceneId: string) {
  sendAdvance(engine, engine.getSnapshot());
  if (sceneId === "ask-name") return;
  submitActivation(engine, captureActivation(project, engine.getSnapshot(), "name-entry")!.activation, { value: "Ana" });
  sendAdvance(engine, engine.getSnapshot());
  if (sceneId === "room") return;
  for (const id of ["take-key", "door"]) {
    submitActivation(engine, captureActivation(project, engine.getSnapshot(), id)!.activation);
  }
  if (sceneId === "reflex") return;
  engine.pause();
  engine.resume();
  submitActivation(engine, captureActivation(project, engine.getSnapshot(), "react")!.activation, { code: "Space" });
}

function textInteraction(): TextInteraction {
  goTo("ask-name");
  return captureActivation(project, engine.getSnapshot(), "name-entry")!.interaction as TextInteraction;
}

describe("TextPrompt", () => {
  it("refuses empty and over-long answers locally, then resolves once", () => {
    const interaction = textInteraction();
    const activation = captureActivation(project, engine.getSnapshot(), "name-entry")!.activation;
    const onResult = vi.fn<(outcome: InteractionOutcome) => void>();
    const spy = vi.spyOn(engine, "submitInteraction");
    render(<TextPrompt engine={engine} activation={activation} interaction={interaction} onResult={onResult} />);
    const form = container.querySelector("form")!;
    const input = container.querySelector("input")!;

    submitForm(form);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Escribe una respuesta");
    expect(spy).not.toHaveBeenCalled();

    type(input, "x".repeat(interaction.maxLength + 1));
    submitForm(form);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(`Máximo ${interaction.maxLength}`);
    expect(spy).not.toHaveBeenCalled();

    type(input, "Ana");
    submitForm(form);
    submitForm(form);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({
      interactionId: "name-entry",
      value: "Ana",
      activationToken: activation.activationToken,
    });
    expect(engine.getSnapshot().sceneId).toBe("greeting");
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it("counts code points, not UTF-16 units", () => {
    const interaction = textInteraction();
    const activation = captureActivation(project, engine.getSnapshot(), "name-entry")!.activation;
    render(<TextPrompt engine={engine} activation={activation} interaction={{ ...interaction, maxLength: 3 }} />);
    type(container.querySelector("input")!, "😀😀😀");
    expect(container.querySelector('[data-role="counter"]')?.textContent).toBe("3/3");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("renders markup as text only", () => {
    const interaction = textInteraction();
    const activation = captureActivation(project, engine.getSnapshot(), "name-entry")!.activation;
    render(<TextPrompt engine={engine} activation={activation} interaction={{ ...interaction, prompt: "<img src=x onerror=alert(1)>" }} />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("starts empty when the activation changes", () => {
    const interaction = textInteraction();
    const activation = captureActivation(project, engine.getSnapshot(), "name-entry")!.activation;
    render(<TextPrompt engine={engine} activation={activation} interaction={interaction} />);
    type(container.querySelector("input")!, "Ana");
    render(<TextPrompt engine={engine} activation={{ ...activation, activationToken: activation.activationToken + 1 }} interaction={interaction} />);
    expect(container.querySelector("input")!.value).toBe("");
  });

  it("ignores a stale run without reaching the engine", () => {
    const interaction = textInteraction();
    const activation = captureActivation(project, engine.getSnapshot(), "name-entry")!.activation;
    render(<TextPrompt engine={engine} activation={activation} interaction={interaction} />);
    type(container.querySelector("input")!, "Ana");
    engine.start();
    const spy = vi.spyOn(engine, "submitInteraction");
    submitForm(container.querySelector("form")!);
    expect(spy).not.toHaveBeenCalled();
    expect(engine.getSnapshot().sceneId).toBe("intro");
  });
});

describe("ChoicePrompt", () => {
  function choice() {
    goTo("decision");
    const entry = captureActivation(project, engine.getSnapshot(), "route")!;
    return { activation: entry.activation, interaction: entry.interaction as ChoiceInteraction };
  }

  it("sends the option id, never the label, and only once", () => {
    const { activation, interaction } = choice();
    const spy = vi.spyOn(engine, "submitInteraction");
    render(<ChoicePrompt engine={engine} activation={activation} interaction={interaction} />);
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual(interaction.options.map((option) => option.label));
    click(buttons[0]);
    click(buttons[1]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0].value).toBe(interaction.options[0]!.id);
  });

  it("focuses the group, not an option, and arrows move between options", () => {
    const { activation, interaction } = choice();
    render(<ChoicePrompt engine={engine} activation={activation} interaction={interaction} />);
    const group = container.querySelector<HTMLElement>('[role="group"]')!;
    expect(document.activeElement).toBe(group);
    const buttons = [...container.querySelectorAll("button")];
    const press = (key: string) =>
      act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
    press("ArrowDown");
    expect(document.activeElement).toBe(buttons[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(buttons[1]);
    press("ArrowDown");
    expect(document.activeElement).toBe(buttons[0]);
    press("End");
    expect(document.activeElement).toBe(buttons[buttons.length - 1]);
  });
});

describe("InteractionPrompts and AdvanceControl", () => {
  function Live({ children }: { children: (snapshot: ReturnType<NarrativeEngine["getSnapshot"]>) => React.ReactNode }) {
    const snapshot = useSyncExternalStore(
      (listener) => engine.subscribe(listener),
      () => engine.getSnapshot(),
    );
    return <>{children(snapshot)}</>;
  }

  it("advances exactly once per scene, even on a double click", () => {
    const spy = vi.spyOn(engine, "send");
    render(<Live>{(snapshot) => <AdvanceControl engine={engine} snapshot={snapshot} project={project} />}</Live>);
    const button = container.querySelector('[data-control="advance"]')!;
    click(button);
    click(button);
    expect(spy.mock.calls.filter(([command]) => command.type === "advance")).toHaveLength(1);
    expect(engine.getSnapshot().sceneId).toBe("ask-name");
    expect(container.querySelector('[data-control="advance"]')).toBeNull();
  });

  it("renders the prompt of the active scene and replaces it when the scene changes", () => {
    goTo("ask-name");
    render(
      <Live>{(snapshot) => <InteractionPrompts engine={engine} project={project} snapshot={snapshot} />}</Live>,
    );
    expect(container.querySelector('[data-prompt="text"]')).not.toBeNull();
    type(container.querySelector("input")!, "Ana");
    submitForm(container.querySelector("form")!);
    expect(container.querySelector('[data-prompt="text"]')).toBeNull();
  });

  it("stops listening and leaves no work behind after unmount", () => {
    render(<Live>{() => null}</Live>);
    act(() => root.unmount());
    expect(() => engine.start()).not.toThrow();
    root = createRoot(container);
  });
});
