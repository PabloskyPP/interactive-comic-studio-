import { expect, test, type Page } from "@playwright/test";
import { box, clickStage, panelPoint, setRange, stagePoint, variables } from "./helpers.js";

const A = { width: 400, height: 300, rotation: 0 };
const B = { width: 400, height: 300, rotation: 20 };

type View = { size: string; zoom: number; rotation: number };
const VIEWS: View[] = [
  { size: "960x540", zoom: 1, rotation: 0 },
  { size: "1100x400", zoom: 1, rotation: 0 },
  { size: "480x700", zoom: 1, rotation: 0 },
  { size: "960x540", zoom: 1.5, rotation: 20 },
  { size: "640x640", zoom: 0.8, rotation: -30 },
];

async function open(page: Page, view: View) {
  await page.goto("/?mode=hit");
  await page.getByTestId("size").selectOption(view.size);
  await setRange(page, "zoom", view.zoom);
  await setRange(page, "rotation", view.rotation);
  await expect(page.getByTestId("zoom-value")).toHaveText(view.zoom.toFixed(2));
  // Let the renderer lay out with the new size and camera.
  await page.waitForTimeout(150);
}

async function hits(page: Page): Promise<{ hits: number; lastHit: string }> {
  const vars = await variables(page);
  return { hits: Number(vars.hits), lastHit: String(vars.lastHit) };
}

async function click(page: Page, point: { x: number; y: number }, expected: string | undefined) {
  const before = await hits(page);
  await page.mouse.click(point.x, point.y);
  if (expected === undefined) {
    await page.waitForTimeout(120);
    expect(await hits(page)).toEqual(before);
  } else {
    await expect.poll(async () => (await hits(page)).lastHit).toBe(expected);
    expect((await hits(page)).hits).toBe(before.hits + 1);
  }
}

for (const view of VIEWS) {
  test.describe(`overlap at ${view.size}, zoom ${view.zoom}, rotation ${view.rotation}`, () => {
    test.beforeEach(async ({ page }) => open(page, view));
    const camera = { zoom: view.zoom, rotation: view.rotation };

    test("topmost transformed panel wins, its zone fires", async ({ page }) => {
      await click(page, await panelPoint(page, "b-view", { x: 350, y: 50 }, B, camera), "zone-b-corner");
    });

    test("a panel without a zone at that point blocks the panel below", async ({ page }) => {
      await click(page, await panelPoint(page, "b-view", { x: 100, y: 100 }, B, camera), undefined);
    });

    test("overlapping zones of one panel resolve by declaration order", async ({ page }) => {
      await click(page, await panelPoint(page, "a-view", { x: 200, y: 150 }, A, camera), "zone-a-wide");
    });

    test("uncovered part of the lower panel still fires", async ({ page }) => {
      await click(page, await panelPoint(page, "a-view", { x: 30, y: 250 }, A, camera), "zone-a-wide");
    });

    test("just outside the rotated panel edge does not fire its zone", async ({ page }) => {
      // 10 local px beyond the right edge of B's corner zone: nothing of B is there; A and the backdrop may be.
      const outside = await panelPoint(page, "b-view", { x: 410, y: 50 }, B, camera);
      const before = await hits(page);
      await page.mouse.click(outside.x, outside.y);
      await page.waitForTimeout(120);
      expect((await hits(page)).lastHit).not.toBe("zone-b-corner");
      expect((await hits(page)).hits).toBeGreaterThanOrEqual(before.hits);
    });

    test("letterbox bands and margins never fire", async ({ page }) => {
      const stage = await box(page, '[data-virtual-stage="true"]');
      const wrap = await box(page, '[data-testid="comic-stage"]');
      const before = await hits(page);
      const outside = [
        { x: stage.x - 4, y: stage.y + stage.height / 2 },
        { x: stage.x + stage.width + 4, y: stage.y + stage.height / 2 },
        { x: stage.x + stage.width / 2, y: stage.y - 4 },
        { x: stage.x + stage.width / 2, y: stage.y + stage.height + 4 },
      ].filter((point) => point.x > wrap.x && point.x < wrap.x + wrap.width && point.y > wrap.y && point.y < wrap.y + wrap.height);
      for (const point of outside) await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(120);
      expect(await hits(page)).toEqual(before);
    });
  });
}

test("backdrop zone fires where nothing covers it (identity camera)", async ({ page }) => {
  await open(page, VIEWS[0]!);
  await clickStage(page, 1150, 100);
  await expect.poll(async () => (await hits(page)).lastHit).toBe("zone-backdrop");
});

test("cursor is a pointer over a live zone and the default elsewhere", async ({ page }) => {
  await open(page, VIEWS[0]!);
  const layer = page.locator('[data-role="pointer-layer"]');
  const over = await stagePoint(page, 1150, 100);
  await page.mouse.move(over.x, over.y);
  await expect(layer).toHaveCSS("cursor", "pointer");
  const stage = await box(page, '[data-virtual-stage="true"]');
  await page.mouse.move(stage.x - 3, stage.y - 3);
  await expect(layer).toHaveCSS("cursor", "default");
});

test("debug zones are drawn but never capture the pointer", async ({ page }) => {
  await open(page, VIEWS[0]!);
  await page.getByTestId("zones").check();
  await expect(page.locator('[data-role="debug-zones"] polygon').first()).toBeVisible();
  // Checking the box scrolls the page; bring the stage back into view before clicking.
  await page.locator('[data-virtual-stage="true"]').scrollIntoViewIfNeeded();
  const before = await hits(page);
  await clickStage(page, 1150, 100);
  await expect.poll(async () => (await hits(page)).hits).toBe(before.hits + 1);
});

test("a click zone is reachable and activatable from the keyboard", async ({ page }) => {
  await open(page, VIEWS[0]!);
  const action = page.locator('[data-action-id="zone-backdrop"]');
  await action.focus();
  await expect(action).toBeVisible();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await hits(page)).lastHit).toBe("zone-backdrop");
});
