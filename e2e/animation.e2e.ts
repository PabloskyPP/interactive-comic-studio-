import { expect, test, type Page } from "@playwright/test";
import { advanceClock, expectScene, setVisibility } from "./helpers.js";

test.use({ baseURL: "http://localhost:4174" });

const text = async (page: Page, id: string) => (await page.getByTestId(id).textContent()) ?? "";
const num = async (page: Page, id: string) => Number(await text(page, id));
const near = (page: Page, id: string, expected: number, digits = 1) =>
  expect.poll(() => num(page, id)).toBeCloseTo(expected, digits);

async function open(page: Page, scene = "move") {
  await page.goto("/?clock=manual");
  await expectScene(page, "move");
  const order = ["move", "fade", "scale", "camera", "overlap", "hotspot"];
  for (const next of order.slice(1, order.indexOf(scene) + 1)) {
    await page.locator('[data-control="advance"]').click();
    await expectScene(page, next);
  }
}

async function cardCenter(page: Page, id: string) {
  const box = await page.locator(`[data-instance-id="${id}"]`).first().boundingBox();
  if (!box) throw new Error("card not rendered");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("projects the first frame and keeps the narrative snapshot untouched", async ({ page }) => {
  await open(page);
  await near(page, "visual-x", 100);
  await advanceClock(page, 750);
  await near(page, "visual-x", 540, 0);
  expect(await num(page, "narrative-x")).toBe(100);
  await expect(page.getByTestId("playbacks").locator("li")).toHaveCount(1);
});

test("interpolates opacity, size, rotation and the camera", async ({ page }) => {
  await open(page, "fade");
  await advanceClock(page, 750);
  await near(page, "visual-opacity", 0.75, 1);
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "scale");
  await advanceClock(page, 1200);
  await near(page, "visual-width", 280, 0);
  await near(page, "visual-rotation", 180, 0);
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "camera");
  await advanceClock(page, 1200);
  await near(page, "visual-zoom", 1.4, 1);
  expect(await num(page, "narrative-zoom")).toBe(1);
});

test("pause freezes the animation and resume continues it", async ({ page }) => {
  await open(page);
  await advanceClock(page, 400);
  await page.getByTestId("pause").click();
  await expect(page.getByTestId("paused")).toBeVisible();
  const frozen = await text(page, "visual-x");
  const logical = await text(page, "active-ms");
  await advanceClock(page, 1000);
  await page.waitForTimeout(100);
  expect(await text(page, "visual-x")).toBe(frozen);
  expect(await text(page, "active-ms")).toBe(logical);
  await page.getByTestId("resume").click();
  await advanceClock(page, 350);
  await expect.poll(() => num(page, "visual-x")).toBeGreaterThan(Number(frozen));
});

test("a hidden page pauses the logical time", async ({ page }) => {
  await open(page);
  await advanceClock(page, 300);
  await setVisibility(page, "hidden");
  await expect(page.getByTestId("paused")).toBeVisible();
  const logical = await text(page, "active-ms");
  await advanceClock(page, 800);
  await page.waitForTimeout(100);
  expect(await text(page, "active-ms")).toBe(logical);
  await setVisibility(page, "visible");
  await expect(page.getByTestId("paused")).toHaveCount(0);
});

test("changing scene cancels the previous playback", async ({ page }) => {
  await open(page);
  await advanceClock(page, 500);
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, "fade");
  const items = page.getByTestId("playbacks").locator("li");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveAttribute("data-clip", "fade-card");
});

test("restarting discards the old playback and starts a new run", async ({ page }) => {
  await open(page);
  await advanceClock(page, 900);
  const run = await text(page, "run");
  await page.getByTestId("restart").click();
  await expect.poll(() => text(page, "run")).not.toBe(run);
  await expectScene(page, "move");
  const items = page.getByTestId("playbacks").locator("li");
  await expect(items).toHaveCount(1);
  await advanceClock(page, 100);
  await expect.poll(() => num(page, "visual-x")).toBeLessThan(200);
});

test("overlapping clips keep only the tracks they still own", async ({ page }) => {
  await open(page, "overlap");
  await advanceClock(page, 1000);
  await expect(page.getByTestId("playbacks").locator("li")).toHaveCount(1);
  const point = await cardCenter(page, "overlap-card");
  await page.mouse.click(point.x, point.y);
  const items = page.getByTestId("playbacks").locator("li");
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "overlap-a" })).toContainText("pistas 1");
  await expect(items.filter({ hasText: "overlap-b" })).toContainText("pistas 1");
});

test("the hotspot follows the animated card and the narrative resolves at the end", async ({ page }) => {
  await open(page, "hotspot");
  await advanceClock(page, 2000);
  await near(page, "visual-x", 540, 0);
  const moved = await cardCenter(page, "hotspot-card");
  // The card's initial position is no longer hot...
  const stage = await page.locator('[data-virtual-stage="true"]').boundingBox();
  await page.mouse.click(stage!.x + 5, moved.y);
  expect(await text(page, "last-hit")).toBe("");
  // ...while its current position is.
  await page.mouse.click(moved.x, moved.y);
  await expect(page.getByTestId("last-hit")).toHaveText("hit");
  await advanceClock(page, 2500);
  await expect(page.getByTestId("ended")).toBeVisible();
  expect(await num(page, "narrative-x")).toBe(980);
});

test("the independent preview cursor does not touch playback or the engine", async ({ page }) => {
  await open(page);
  await advanceClock(page, 300);
  const logical = await text(page, "active-ms");
  await page.getByTestId("preview-range").fill("1500");
  await expect.poll(() => num(page, "preview-x")).toBeCloseTo(980, 0);
  expect(await text(page, "active-ms")).toBe(logical);
  await expect(page.getByTestId("playbacks").locator("li")).toHaveCount(1);
});

test("the animated layout survives viewport size changes", async ({ page }) => {
  await open(page);
  await advanceClock(page, 750);
  await page.getByTestId("size").selectOption("480x700");
  await near(page, "visual-x", 540, 0);
  await expect(page.locator('[data-instance-id="move-card"]').first()).toBeVisible();
});
