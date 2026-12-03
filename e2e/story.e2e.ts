import { expect, test, type Page } from "@playwright/test";
import {
  advanceClock,
  clickStage,
  expectScene,
  setVisibility,
  stagePoint,
  variables,
} from "./helpers.js";

const KEY_ZONE = { x: 245, y: 510 };
const DOOR_ZONE = { x: 970, y: 400 };

async function toRoom(page: Page, name = "Ana") {
  await page.goto("/?clock=manual");
  await expectScene(page, "intro");
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "ask-name");
  await page.getByLabel("¿Cómo te llamas?").fill(name);
  await page.keyboard.press("Enter");
  await expectScene(page, "greeting");
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "room");
}

async function toReflex(page: Page) {
  await toRoom(page);
  await clickStage(page, KEY_ZONE.x, KEY_ZONE.y);
  await expect.poll(async () => (await variables(page)).hasKey).toBe(true);
  await clickStage(page, DOOR_ZONE.x, DOOR_ZONE.y);
  await expectScene(page, "reflex");
}

test("full story: name, personalised bubble, locked door, key, reflex, choice, ending", async ({ page }) => {
  await page.goto("/?clock=manual");
  await expectScene(page, "intro");

  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "ask-name");

  // An empty answer is refused locally and keeps the scene.
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(page.getByRole("alert")).toContainText("Escribe una respuesta");
  await expectScene(page, "ask-name");

  await page.getByLabel("¿Cómo te llamas?").fill("Ana");
  await page.keyboard.press("Enter");
  await expectScene(page, "greeting");
  await expect(page.getByTestId("comic-stage")).toContainText("Hola, Ana");
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "room");

  // The door is locked without the key: hint, same scene, and the door can be tried again.
  await clickStage(page, DOOR_ZONE.x, DOOR_ZONE.y);
  await expect(page.getByTestId("comic-stage")).toContainText("cerrada");
  await expectScene(page, "room");
  await expect(page.locator('[data-activation="door"]')).toBeVisible();

  // Clicking empty space does nothing.
  const historyBefore = await page.getByTestId("history").locator("li").count();
  await clickStage(page, 640, 650);
  expect(await page.getByTestId("history").locator("li").count()).toBe(historyBefore);

  await clickStage(page, KEY_ZONE.x, KEY_ZONE.y);
  await expect(page.getByTestId("comic-stage")).toContainText("Tienes la llave");
  await clickStage(page, DOOR_ZONE.x, DOOR_ZONE.y);
  await expectScene(page, "reflex");

  await advanceClock(page, 500);
  await page.keyboard.press("Space");
  await expectScene(page, "decision");
  await expect(page.getByTestId("history")).toContainText("reactionMs=500");
  expect((await variables(page)).speed).toBe("rápidos");

  await page.getByRole("button", { name: "Abrir de golpe" }).click();
  await expectScene(page, "ending-brave");
  await expect(page.getByTestId("status")).toHaveText("ended");
  await expect(page.getByTestId("comic-stage")).toContainText("Ana abrió la puerta de golpe");
  expect((await variables(page)).ending).toBe("brave");
});

test("a slow reaction takes the slow route", async ({ page }) => {
  await toReflex(page);
  await advanceClock(page, 2000);
  await page.keyboard.press("Space");
  await expectScene(page, "decision");
  expect((await variables(page)).speed).toBe("lentos");
  await page.getByRole("button", { name: "Esperar" }).click();
  await expectScene(page, "ending-careful");
});

test("a timeout takes the timeout route with no reactionMs", async ({ page }) => {
  await toReflex(page);
  await advanceClock(page, 3001);
  await expectScene(page, "decision");
  expect((await variables(page)).speed).toBe("agotados");
  await expect(page.getByTestId("history")).toContainText("react: timeout");
  await expect(page.locator('[data-history="react"]')).toHaveText("react: timeout");
});

test("Space resolves the key interaction once, however often it is pressed", async ({ page }) => {
  await toReflex(page);
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await page.keyboard.press("Space");
  await expectScene(page, "decision");
  await expect(page.getByTestId("history").locator('[data-history="react"]')).toHaveCount(1);
});

test("Space on a focused control activates that control, not the narrative key", async ({ page }) => {
  await toReflex(page);
  const checkbox = page.getByTestId("zones");
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  await expectScene(page, "reflex");
  await expect(page.getByTestId("history").locator('[data-history="react"]')).toHaveCount(0);
});

test("the key button of the prompt resolves with the configured code", async ({ page }) => {
  await toReflex(page);
  await page.getByRole("button", { name: "Pulsar" }).click();
  await expectScene(page, "decision");
});

test("typing a space in the name field does not touch key interactions and respects maxLength", async ({ page }) => {
  await page.goto("/?clock=manual");
  await page.locator('[data-control="advance"]').click();
  const field = page.getByLabel("¿Cómo te llamas?");
  await field.fill("Ana María Lopez Garcia");
  await expect(page.getByRole("alert")).toContainText("Máximo 12");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expectScene(page, "ask-name");
  await field.fill("Ana María");
  await page.keyboard.press("Enter");
  await expectScene(page, "greeting");
  expect((await variables(page)).name).toBe("Ana María");
});

test("input during a manual pause is refused and resumes afterwards", async ({ page }) => {
  await toReflex(page);
  await page.getByTestId("pause").click();
  await expect(page.getByTestId("paused-flag")).toHaveText("true");
  await page.keyboard.press("Space");
  await expectScene(page, "reflex");
  await page.getByTestId("resume").click();
  await expect(page.getByTestId("paused-flag")).toHaveText("false");
  // Space on the focused "Reanudar" button would activate the button, so leave the button first.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Space");
  await expectScene(page, "decision");
});

test("hiding then showing the tab does not cancel a manual pause", async ({ page }) => {
  await toReflex(page);
  await page.getByTestId("pause").click();
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await expect(page.getByTestId("paused-flag")).toHaveText("true");
  await page.getByTestId("resume").click();
  await expect(page.getByTestId("paused-flag")).toHaveText("false");
});

test("the tab pauses while hidden and resumes by itself when shown", async ({ page }) => {
  await toReflex(page);
  await setVisibility(page, "hidden");
  await expect(page.getByTestId("paused-flag")).toHaveText("true");
  await setVisibility(page, "visible");
  await expect(page.getByTestId("paused-flag")).toHaveText("false");
});

test("restarting while the tab is hidden starts a clean, paused run", async ({ page }) => {
  await toReflex(page);
  const oldRun = await page.getByTestId("run").textContent();
  await setVisibility(page, "hidden");
  await page.getByTestId("restart").click();
  await expect(page.getByTestId("run")).not.toHaveText(oldRun ?? "");
  await expectScene(page, "intro");
  await expect(page.getByTestId("paused-flag")).toHaveText("true");
  await setVisibility(page, "visible");
  await expect(page.getByTestId("paused-flag")).toHaveText("false");
  expect((await variables(page)).hasKey).toBe(false);
});

test("restart resets the run, the generation and the name", async ({ page }) => {
  await toRoom(page);
  await page.getByTestId("restart").click();
  await expectScene(page, "intro");
  expect((await variables(page)).name).toBe("");
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "ask-name");
  await expect(page.getByLabel("¿Cómo te llamas?")).toHaveValue("");
});

test("the visible advance control can only advance once per scene", async ({ page }) => {
  await page.goto("/?clock=manual");
  const advance = page.locator('[data-control="advance"]');
  await advance.dblclick();
  await expectScene(page, "ask-name");
});

test("clicks in the letterbox bands do nothing while the story is playing", async ({ page }) => {
  await toRoom(page);
  await page.getByTestId("size").selectOption("1100x400");
  await page.waitForTimeout(150);
  const inside = await stagePoint(page, KEY_ZONE.x, KEY_ZONE.y);
  const wrap = await page.getByTestId("comic-stage").boundingBox();
  // Same vertical position, far left: the band, not the stage.
  await page.mouse.click(wrap!.x + 4, inside.y);
  await page.waitForTimeout(120);
  expect((await variables(page)).hasKey).toBe(false);
  await page.mouse.click(inside.x, inside.y);
  await expect.poll(async () => (await variables(page)).hasKey).toBe(true);
});
