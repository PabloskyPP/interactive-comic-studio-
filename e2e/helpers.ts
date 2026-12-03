import { expect, type Page } from "@playwright/test";

export const STAGE = { width: 1280, height: 720 };

export type Box = { x: number; y: number; width: number; height: number };

export async function box(page: Page, selector: string): Promise<Box> {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`No box for ${selector}`);
  return found;
}

/** Client point of a virtual-stage coordinate (valid while the camera is the identity). */
export async function stagePoint(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const stage = await box(page, '[data-virtual-stage="true"]');
  const scale = stage.width / STAGE.width;
  return { x: stage.x + x * scale, y: stage.y + y * scale };
}

export async function clickStage(page: Page, x: number, y: number): Promise<void> {
  const point = await stagePoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

/**
 * Client point of a point in the local coordinates of a rendered panel instance, computed from the
 * DOM alone: the centre of the element's bounding box (invariant under rotation), plus the local
 * offset from the panel centre, scaled and rotated with plain trigonometry. It deliberately does not
 * use the library's matrix or inverse functions.
 */
export async function panelPoint(
  page: Page,
  instanceId: string,
  local: { x: number; y: number },
  panel: { width: number; height: number; rotation: number },
  camera: { zoom: number; rotation: number },
): Promise<{ x: number; y: number }> {
  const stage = await box(page, '[data-virtual-stage="true"]');
  const element = await box(page, `[data-instance-id="${instanceId}"]`);
  const scale = (stage.width / STAGE.width) * camera.zoom;
  // The documented camera convention: the view rotates by camera.rotation, so content turns the opposite way.
  const angle = ((panel.rotation - camera.rotation) * Math.PI) / 180;
  const dx = (local.x - panel.width / 2) * scale;
  const dy = (local.y - panel.height / 2) * scale;
  return {
    x: element.x + element.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: element.y + element.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

export async function setRange(page: Page, testId: string, value: number): Promise<void> {
  await page.getByTestId(testId).evaluate((element, next) => {
    const input = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, String(next));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

export async function variables(page: Page): Promise<Record<string, string | number | boolean>> {
  return JSON.parse((await page.getByTestId("variables").textContent()) ?? "{}");
}

export async function advanceClock(page: Page, ms: number): Promise<void> {
  await page.evaluate((amount) => window.__icsTestClock?.advance(amount), ms);
}

export async function setVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => next });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => next === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

export async function expectScene(page: Page, scene: string): Promise<void> {
  await expect(page.getByTestId("scene")).toHaveText(scene);
}
