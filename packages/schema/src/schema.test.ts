import { describe, expect, it } from "vitest";
import demoProject from "../../../projects/demo/project.json";
import { validateProject, type Project } from "./index.js";

const demo = demoProject as unknown as Project;
const clone = <T>(value: T): T => structuredClone(value);
const codes = (value: unknown): string[] => validateProject(value).diagnostics.map(({ code }) => code);

describe("validateProject", () => {
  it("accepts the normalized demo project with explicit alternative endings", () => {
    const result = validateProject(demo);
    expect(result.valid).toBe(true);
    expect(result.diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(result.project?.scenes.filter((scene) => scene.rules.some((rule) =>
      rule.actions.some((action) => action.type === "story.end"),
    ))).toHaveLength(2);
  });

  it("rejects duplicate IDs in a collection", () => {
    const project = clone(demo);
    project.assets.push({ ...project.assets[0]! });
    expect(codes(project)).toContain("id.duplicate");
  });

  it("rejects broken references", () => {
    const project = clone(demo);
    project.scenes[0]!.instances[0]!.panelId = "missing-panel";
    expect(codes(project)).toContain("reference.panel");
  });

  it("rejects variable assignments with an incompatible type", () => {
    const project = clone(demo);
    project.variables.push({ id: "visits", type: "number", initial: 0 });
    project.scenes[0]!.rules[0]!.actions[0] = {
      type: "variable.set",
      variableId: "visits",
      value: { kind: "literal", value: "many" },
    };
    expect(codes(project)).toContain("type.variable-set");
  });

  it("rejects unknown object properties structurally", () => {
    const project = clone(demo);
    (project.scenes[0] as unknown as Record<string, unknown>).unexpected = true;
    expect(codes(project).some((code) => code.startsWith("structure."))).toBe(true);
  });

  it("rejects invalid ranges", () => {
    const project = clone(demo);
    project.scenes[0]!.instances[0]!.transform.opacity = 1.5;
    expect(codes(project).some((code) => code.startsWith("structure."))).toBe(true);
  });

  it("rejects actions after a terminal transition", () => {
    const project = clone(demo);
    project.scenes[1]!.rules[0]!.actions.push({ type: "checkpoint.save" });
    expect(codes(project)).toContain("action.after-transition");
  });

  it("rejects malformed or invalidly targeted animation tracks", () => {
    const project = clone(demo);
    project.animations.push({
      id: "fade",
      sceneId: "opening",
      durationMs: 1000,
      tracks: [{
        target: { kind: "panel", instanceId: "missing-instance", property: "opacity" },
        keyframes: [
          { atMs: 0, value: 0, easing: "linear" },
          { atMs: 1001, value: 1, easing: "linear" },
        ],
      }],
    });
    expect(codes(project)).toContain("reference.instance");
    expect(codes(project)).toContain("animation.keyframe-range");
  });

  it("tells apart animation targets whose identifiers contain separators and still flags true duplicates", () => {
    const project = clone(demo);
    const layer = (id: string) => ({ ...clone(project.panels[0]!.layers[0]!), id });
    project.panels.push(
      { ...clone(project.panels[0]!), id: "sep-p1", layers: [layer("b:c")], bubbles: [] },
      { ...clone(project.panels[0]!), id: "sep-p2", layers: [layer("c")], bubbles: [] },
    );
    const scene = project.scenes.find(({ id }) => id === "opening")!;
    const base = clone(scene.instances[0]!);
    scene.instances.push({ ...base, id: "a", panelId: "sep-p1" }, { ...base, id: "a:b", panelId: "sep-p2" });
    const track = (instanceId: string, layerId: string) => ({
      target: { kind: "layer" as const, instanceId, layerId, property: "opacity" as const },
      keyframes: [
        { atMs: 0, value: 0, easing: "linear" as const },
        { atMs: 100, value: 1, easing: "linear" as const },
      ],
    });
    project.animations.push({ id: "sep", sceneId: "opening", durationMs: 100, tracks: [track("a", "b:c"), track("a:b", "c")] });
    expect(codes(project)).not.toContain("animation.duplicate-track");
    project.animations[project.animations.length - 1]!.tracks.push(track("a", "b:c"));
    expect(codes(project)).toContain("animation.duplicate-track");
  });

  it("rejects event fields unavailable for a trigger", () => {
    const project = clone(demo);
    project.scenes[0]!.rules[0]!.when = {
      op: "eq",
      left: { kind: "eventField", field: "reactionMs" },
      right: { kind: "literal", value: "quick" },
    };
    expect(codes(project)).toContain("type.comparison");
    project.scenes[0]!.rules[0]!.trigger = { type: "scene.enter" };
    expect(codes(project)).toContain("event-field.unavailable");
  });

  it("rejects unsafe relative paths", () => {
    const project = clone(demo);
    project.assets[0]!.path = "../private/image.png";
    expect(codes(project)).toContain("path.unsafe");
    project.assets[0]!.path = "%2e%2e/private/image.png";
    expect(codes(project)).toContain("path.unsafe");
  });

  it("rejects unknown schema versions structurally", () => {
    const project = clone(demo);
    (project.manifest as unknown as { schemaVersion: string }).schemaVersion = "0.2.0";
    expect(codes(project).some((code) => code.startsWith("structure."))).toBe(true);
  });

  it("limits deeply nested imported conditions before schema parsing", () => {
    const project = clone(demo);
    let condition: unknown = {
      op: "eq",
      left: { kind: "literal", value: true },
      right: { kind: "literal", value: true },
    };
    for (let depth = 0; depth < 70; depth += 1) {
      condition = { op: "not", item: condition };
    }
    (project.scenes[0]!.rules[0] as unknown as { when: unknown }).when = condition;
    expect(codes(project)).toContain("structure.depth-limit");
  });
});

describe("scalar text variables in bubbles", () => {
  const withText = (text: string, variables: Project["variables"]) => {
    const project = clone(demo);
    project.variables.push(...variables);
    project.panels[0]!.bubbles[0] = { ...project.panels[0]!.bubbles[0]!, id: "scalar-bubble", text } as never;
    return project;
  };
  const scalars: Project["variables"] = [
    { id: "vstr", type: "string", initial: "" },
    { id: "vnum", type: "number", initial: 0 },
    { id: "vbool", type: "boolean", initial: false },
  ];

  it("accepts string, number and boolean variables in markers, including zero, false and empty strings", () => {
    const result = validateProject(withText("{{vstr}} {{vnum}} {{vbool}}", scalars));
    expect(result.diagnostics.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("still rejects references to missing variables", () => {
    expect(codes(withText("{{vnum}} {{ghost}}", scalars))).toContain("reference.text-variable");
    expect(codes(withText("{{vnum}}", scalars))).not.toContain("type.text-variable");
  });
});
