import { expect, test, type Page } from "@playwright/test";
import { advanceClock, expectScene } from "./helpers.js";

test.use({ baseURL: "http://localhost:4175" });

// Real IndexedDB of the real browser. Every test uses its own database name (and its own browser
// context), so tests never share data.
let counter = 0;
const dbName = () => `e2e-${Date.now()}-${++counter}-${Math.random().toString(36).slice(2, 7)}`;

async function open(page: Page, db: string) {
  await page.goto(`/?clock=manual&db=${db}`);
  await expectScene(page, "intro");
  await expect(page.getByTestId("draft")).toHaveText("sí");
}

const advance = async (page: Page, scene: string) => {
  await page.locator('[data-control="advance"]').click();
  await expectScene(page, scene);
};

/** Plays the real story up to the first checkpoint (autosave happens there). */
async function toCheckpointOne(page: Page, name = "Ana") {
  await advance(page, "ask-name");
  await page.getByLabel("¿Cómo te llamas?").fill(name);
  await page.keyboard.press("Enter");
  await expectScene(page, "greeting");
  await advance(page, "choice-one");
  await page.getByRole("button", { name: "Bosque" }).click();
  await expectScene(page, "reflex");
  await advanceClock(page, 500);
  await page.keyboard.press("Space");
  await expectScene(page, "animate");
  await advanceClock(page, 1300);
  await expectScene(page, "checkpoint-one");
}

const items = (page: Page) => page.getByTestId("save-item");
const saved = async (page: Page, count = 1) => {
  await expect(items(page)).toHaveCount(count);
  await expect(page.getByTestId("pending")).toHaveText("0");
};
const readDownload = async (page: Page, click: () => Promise<void>) => {
  const [download] = await Promise.all([page.waitForEvent("download"), click()]);
  const stream = (await download.createReadStream()) as unknown as AsyncIterable<Uint8Array>;
  const decoder = new TextDecoder();
  let content = "";
  for await (const chunk of stream) content += decoder.decode(chunk, { stream: true });
  return { fileName: download.suggestedFilename(), content };
};
// Playwright needs a Node Buffer; the e2e tsconfig has no Node typings, so reach it through globalThis.
const nodeBuffer = (globalThis as unknown as { Buffer: { from(text: string, encoding: string): never } }).Buffer;
const upload = (page: Page, name: string, text: string) =>
  page.getByTestId("import-file").setInputFiles({ name, mimeType: "application/json", buffer: nodeBuffer.from(text, "utf8") });

test("starts with an empty draft and no saves", async ({ page }) => {
  await open(page, dbName());
  await expect(page.getByTestId("no-saves")).toBeVisible();
  await expect(page.getByTestId("revision")).toHaveText("—");
  await expect(page.getByTestId("corrupt-section")).toHaveCount(0);
});

test("autosaves at the first checkpoint and shows the confirmed state", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page);
  await saved(page);
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-status", "saved");
  await expect(page.getByTestId("draft")).toHaveText("no");
  await expect(page.getByTestId("revision")).toHaveText("1");
  await expect(page.getByTestId("save-scene")).toHaveText("checkpoint-one");
  await expect(page.getByTestId("save-name")).toHaveText("Partida 1");
});

test("manual save raises the revision; saving mid-animation is refused without writing", async ({ page }) => {
  await open(page, dbName());
  await advance(page, "ask-name");
  await page.getByLabel("¿Cómo te llamas?").fill("Ana");
  await page.keyboard.press("Enter");
  await expectScene(page, "greeting");
  await advance(page, "choice-one");
  await page.getByRole("button", { name: "Bosque" }).click();
  await expectScene(page, "reflex");
  await advanceClock(page, 500);
  await page.keyboard.press("Space");
  await expectScene(page, "animate");
  await page.getByTestId("save-now").click();
  await expect(page.getByTestId("message")).toContainText("unstable");
  await expect(page.getByTestId("no-saves")).toBeVisible();
  await advanceClock(page, 1300);
  await expectScene(page, "checkpoint-one");
  await saved(page);
  await page.getByTestId("save-now").click();
  await expect(page.getByTestId("revision")).toHaveText("2");
  await expect(page.getByTestId("message")).toContainText("guardada");
});

test("saves survive a reload and Continuar restores the story state", async ({ page }) => {
  const db = dbName();
  await open(page, db);
  await toCheckpointOne(page, "Lucía");
  await saved(page);
  await page.reload();
  await expectScene(page, "intro");
  await expect(items(page)).toHaveCount(1);
  await page.getByTestId("continue").click();
  await expectScene(page, "checkpoint-one");
  await expect(page.getByTestId("var-name")).toHaveText("Lucía");
  await expect(page.getByTestId("var-path")).toHaveText("forest");
  await expect(page.getByTestId("draft")).toHaveText("no");
  // The restored story keeps going from where it was.
  await advance(page, "choice-two");
});

test("Cargar restores an older save into the running story", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page, "Ana");
  await saved(page);
  await page.getByTestId("new-game").click();
  await expectScene(page, "intro");
  await expect(page.getByTestId("draft")).toHaveText("sí");
  await page.getByTestId("load").first().click();
  await expectScene(page, "checkpoint-one");
  await expect(page.getByTestId("var-name")).toHaveText("Ana");
  await expect(page.getByTestId("active-name")).toHaveText("Partida 1");
});

test("a new game writes to its own save and leaves the previous one intact", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page);
  await saved(page);
  await page.getByTestId("new-name").fill("Segunda");
  await page.getByTestId("new-game").click();
  await expectScene(page, "intro");
  await toCheckpointOne(page, "Beto");
  await saved(page, 2);
  await expect(page.getByTestId("save-name")).toHaveText(["Segunda", "Partida 1"]);
});

test("rename, duplicate and delete (with confirmation)", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page);
  await saved(page);

  await page.getByTestId("rename").click();
  await page.getByTestId("rename-input").fill("Mi aventura");
  await page.getByTestId("rename-confirm").click();
  await expect(page.getByTestId("save-name")).toHaveText("Mi aventura");

  await page.getByTestId("duplicate").click();
  await expect(items(page)).toHaveCount(2);
  await expect(page.getByTestId("save-name")).toContainText(["Mi aventura", "Mi aventura (copia)"].map((s) => s.slice(0, 10)));

  // Cancelling keeps everything; confirming removes only that save.
  await items(page).first().getByTestId("delete").click();
  await items(page).first().getByTestId("delete-cancel").click();
  await expect(items(page)).toHaveCount(2);
  await items(page).first().getByTestId("delete").click();
  await items(page).first().getByTestId("delete-confirm").click();
  await expect(items(page)).toHaveCount(1);
});

test("export downloads a safe .ics-save.json containing only the save", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page, "Ana");
  await saved(page);
  const file = await readDownload(page, () => page.getByTestId("export").click());
  expect(file.fileName).toMatch(/^Partida-1-[A-Za-z0-9]+\.ics-save\.json$/);
  const parsed = JSON.parse(file.content);
  expect(Object.keys(parsed).sort()).toEqual(["displayName", "exportVersion", "format", "save"]);
  expect(parsed.save.projectId).toBe("storage-demo");
  await expect(page.getByTestId("last-export")).toHaveText(file.fileName);
});

test("import: new save, then conflict choices copy / cancel / replace", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page, "Ana");
  await saved(page);
  const file = await readDownload(page, () => page.getByTestId("export").click());

  // Deleting the save makes the file import as a brand new one.
  await page.getByTestId("delete").click();
  await page.getByTestId("delete-confirm").click();
  await expect(page.getByTestId("no-saves")).toBeVisible();
  // A save deleted in this session is not resurrected by an import (a late autosave could race it): reload first.
  await upload(page, file.fileName, file.content);
  await expect(page.getByTestId("message")).toContainText("conflict");
  await page.reload();
  await expect(page.getByTestId("no-saves")).toBeVisible();
  await upload(page, file.fileName, file.content);
  await expect(page.getByTestId("message")).toContainText("creada");
  await expect(items(page)).toHaveCount(1);

  // Same identity again: the reader chooses.
  await upload(page, file.fileName, file.content);
  await expect(page.getByTestId("import-conflict")).toBeVisible();
  await page.getByTestId("import-cancel").click();
  await expect(page.getByTestId("message")).toContainText("cancelada");
  await expect(items(page)).toHaveCount(1);

  await upload(page, file.fileName, file.content);
  await page.getByTestId("import-copy").click();
  await expect(items(page)).toHaveCount(2);

  await upload(page, file.fileName, file.content);
  await page.getByTestId("import-replace").click();
  await expect(page.getByTestId("message")).toContainText("reemplazada");
  await expect(items(page)).toHaveCount(2);
});

test("import refuses invalid, hostile and oversized files without storing anything", async ({ page }) => {
  await open(page, dbName());
  const message = page.getByTestId("message");
  await upload(page, "x.json", "esto no es json");
  await expect(message).toContainText("not-json");
  await upload(page, "x.json", '{"format":"ics-save","exportVersion":1,"displayName":"x","__proto__":{"polluted":1},"save":{}}');
  await expect(message).toContainText("invalid");
  await upload(page, "x.json", "[".repeat(100_000) + "]".repeat(100_000));
  await expect(message).toContainText("invalid");
  await upload(page, "big.json", " ".repeat(11 * 1024 * 1024));
  await expect(message).toContainText("too-large");
  await expect(page.getByTestId("no-saves")).toBeVisible();
});

test("import refuses a valid file with a semantically invalid checkpoint", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page);
  await saved(page);
  const file = await readDownload(page, () => page.getByTestId("export").click());
  const tampered = JSON.parse(file.content);
  tampered.save.checkpoint.sceneId = "no-existe";
  tampered.save.saveId = "tampered";
  await upload(page, "t.json", JSON.stringify(tampered));
  await expect(page.getByTestId("message")).toContainText("invalid");
  await expect(items(page)).toHaveCount(1);
});

test("corrupt records are listed, never loaded, and deleted only after confirmation", async ({ page }) => {
  const db = dbName();
  await open(page, db);
  await toCheckpointOne(page);
  await saved(page);
  await page.evaluate(
    (name) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction("saves", "readwrite");
          tx.objectStore("saves").put({ projectId: "storage-demo", saveId: "broken-1", junk: true });
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    db,
  );
  await page.reload();
  await expect(page.getByTestId("corrupt-item")).toHaveCount(1);
  await expect(items(page)).toHaveCount(1);
  await expect(page.getByTestId("corrupt-item")).toContainText("broken-1");
  // Continuing ignores the corrupt record and uses the healthy save.
  await page.getByTestId("continue").click();
  await expectScene(page, "checkpoint-one");

  await page.getByTestId("corrupt-delete").click();
  await page.getByTestId("corrupt-delete-cancel").click();
  await expect(page.getByTestId("corrupt-item")).toHaveCount(1);
  await page.getByTestId("corrupt-delete").click();
  await page.getByTestId("corrupt-delete-confirm").click();
  await expect(page.getByTestId("corrupt-section")).toHaveCount(0);
  await expect(items(page)).toHaveCount(1);
});

test("a stale tab gets a conflict and can overwrite only after confirming", async ({ page, context }) => {
  const db = dbName();
  await open(page, db);
  await toCheckpointOne(page);
  await saved(page);

  const other = await context.newPage();
  await other.goto(`/?clock=manual&db=${db}`);
  await expect(other.getByTestId("save-item")).toHaveCount(1);
  await other.getByTestId("rename").click();
  await other.getByTestId("rename-input").fill("Desde otra pestaña");
  await other.getByTestId("rename-confirm").click();
  await expect(other.getByTestId("save-name")).toHaveText("Desde otra pestaña");

  await page.getByTestId("save-now").click();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-status", "conflict");
  await expect(page.getByTestId("overwrite")).toBeVisible();
  await page.getByTestId("overwrite").click();
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-status", "saved");
  await other.close();
});

test("preferences persist across reloads and reset leaves saves untouched", async ({ page }) => {
  await open(page, dbName());
  await toCheckpointOne(page);
  await saved(page);
  await page.getByTestId("pref-muted").click();
  await page.getByTestId("pref-language").selectOption("en");
  await page.getByTestId("pref-fullscreen").click();
  // The controls reflect a preference only once it is stored, so waiting for them avoids reloading mid-write.
  await expect(page.getByTestId("pref-muted")).toBeChecked();
  await expect(page.getByTestId("pref-language")).toHaveValue("en");
  await expect(page.getByTestId("pref-fullscreen")).toBeChecked();
  await page.reload();
  await expect(page.getByTestId("pref-muted")).toBeChecked();
  await expect(page.getByTestId("pref-language")).toHaveValue("en");
  await expect(page.getByTestId("pref-fullscreen")).toBeChecked();
  await page.getByTestId("pref-reset").click();
  await expect(page.getByTestId("pref-muted")).not.toBeChecked();
  await expect(page.getByTestId("pref-language")).toHaveValue("es");
  await expect(items(page)).toHaveCount(1);
});

test("persistent storage can be requested and the result is shown", async ({ page }) => {
  await open(page, dbName());
  await page.getByTestId("persist").click();
  await expect(page.getByTestId("persist-result")).not.toHaveText("sin solicitar");
});
