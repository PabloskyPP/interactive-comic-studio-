import { validateProject } from "@ics/schema";
import { expect, it } from "vitest";
import demo from "../../../../projects/animation-demo/project.json";

it("the demo project is valid and has six animated sequences", () => {
  const result = validateProject(demo);
  expect(result.diagnostics.map((d) => d.message)).toEqual([]);
  expect(result.valid).toBe(true);
  expect(result.project?.scenes).toHaveLength(6);
  expect(new Set(result.project?.animations.map((a) => a.sceneId)).size).toBe(6);
});
