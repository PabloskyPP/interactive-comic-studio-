import { expect, test } from "@playwright/test";
import { setVisibility } from "./helpers.js";

test.use({ baseURL: "http://localhost:4176" });

test("reports unlock failure without starting the story and allows retry", async ({ page }) => {
  await page.addInitScript(() => {
    const OriginalAudioContext = AudioContext;
    let first = true;
    window.AudioContext = class extends OriginalAudioContext {
      constructor(options?: AudioContextOptions) {
        if (first) {
          first = false;
          throw new Error("Audio permission denied");
        }
        super(options);
      }
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByRole("alert")).toContainText("Audio permission denied");
  await expect(page.getByTestId("story-status")).toHaveText("idle");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByTestId("scene")).toHaveText("pier");
  await expect(page.getByTestId("audio-context")).toHaveText("running");
});

test("starts real audio on a gesture, completes the voice cue, and carries story music between scenes", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByText(/No recorded human voice is included/)).toBeVisible();
  const musicResponse = page.waitForResponse((response) => response.url().endsWith("/assets/music.wav") && response.status() === 200);
  const voiceResponse = page.waitForResponse((response) => response.url().endsWith("/assets/voice-placeholder.wav") && response.status() === 200);
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await Promise.all([musicResponse, voiceResponse]);
  await expect(page.getByTestId("scene")).toHaveText("pier");
  await expect.poll(() => page.locator("figure img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId("voice-finished")).toHaveText("Voice cue completed: yes", { timeout: 10_000 });
  const playbacks = page.getByTestId("playbacks");
  await expect(playbacks.locator('[data-playback-id="story-music"]')).toContainText("playing");
  await expect(playbacks.locator('[data-playback-id="pier-ambience"]')).toContainText("playing");
  await page.getByRole("button", { name: "Continue story" }).click();
  await expect(page.getByTestId("scene")).toHaveText("lantern");
  await expect(playbacks.locator('[data-playback-id="pier-ambience"]')).toHaveCount(0);
  await expect(playbacks.locator('[data-playback-id="story-music"]')).toContainText("playing");
  await page.getByRole("button", { name: "Continue story" }).click();
  await expect(page.getByTestId("story-status")).toHaveText("ended");
  expect(errors).toEqual([]);
});

test("pause freezes the voice cue and resume completes it", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByTestId("story-status")).toHaveText("paused");
  await page.waitForTimeout(1200);
  await expect(page.getByTestId("voice-finished")).toHaveText("Voice cue completed: no");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByTestId("voice-finished")).toHaveText("Voice cue completed: yes", { timeout: 10_000 });
});

test("an early scene change prevents a late voice completion", async ({ page }) => {
  let releaseVoice!: () => void;
  const held = new Promise<void>((resolve) => { releaseVoice = resolve; });
  await page.route("**/assets/voice-placeholder.wav", async (route) => {
    await held;
    await route.continue().catch(() => undefined);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByTestId("scene")).toHaveText("pier");
  await page.getByRole("button", { name: "Continue story" }).click();
  await expect(page.getByTestId("scene")).toHaveText("lantern");
  releaseVoice();
  await page.waitForTimeout(1200);
  await expect(page.getByTestId("voice-finished")).toHaveText("Voice cue completed: no");
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="pier-voice"]')).toHaveCount(0);
});

test("mixer settings are independent and individual sounds can play, fade and stop", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await page.getByRole("slider", { name: "music volume" }).fill("0.3");
  await page.getByRole("checkbox", { name: "Mute ambience" }).check();
  await expect(page.getByRole("slider", { name: "music volume" })).toHaveValue("0.3");
  await expect(page.getByRole("slider", { name: "voice volume" })).toHaveValue("1");
  await expect(page.getByRole("checkbox", { name: "Mute music" })).not.toBeChecked();
  await page.getByRole("button", { name: "Play Music A", exact: true }).click();
  await expect(page.getByTestId("sample-music-a-status")).toHaveText("playing");
  await page.getByRole("button", { name: "Crossfade Music A to Music B" }).click();
  await expect(page.getByTestId("sample-music-b-status")).toHaveText("playing");
  await page.getByRole("button", { name: "Fade Music A", exact: true }).click();
  await page.getByRole("button", { name: "Stop Music A" }).click();
  await expect(page.getByTestId("sample-music-a-status")).toHaveText("stopped");
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="story-music"]')).toContainText("playing");
});

test("crossfade waits for the incoming music and starts it silent before ramping up", async ({ page }) => {
  await page.addInitScript(() => {
    const observed = { initial: [] as number[], ramps: [] as number[] };
    Object.assign(window, { __audioGains: observed });
    const connect = GainNode.prototype.connect;
    GainNode.prototype.connect = function (this: GainNode, ...args: Parameters<typeof connect>) {
      observed.initial.push(this.gain.value);
      return connect.apply(this, args);
    } as typeof connect;
    const ramp = AudioParam.prototype.linearRampToValueAtTime;
    AudioParam.prototype.linearRampToValueAtTime = function (value, endTime) {
      observed.ramps.push(value);
      return ramp.call(this, value, endTime);
    };
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/assets/music-alt.wav", async (route) => {
    await held;
    await route.continue().catch(() => undefined);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByTestId("voice-finished")).toHaveText("Voice cue completed: yes", { timeout: 10_000 });
  await page.getByRole("button", { name: "Play Music A" }).click();
  await expect(page.getByTestId("sample-music-a-status")).toHaveText("playing");
  await page.getByRole("button", { name: "Crossfade Music A to Music B" }).click();
  await expect(page.getByTestId("sample-music-b-status")).toHaveText("loading");
  await expect(page.getByTestId("sample-music-a-status")).toHaveText("playing");
  release();
  await expect(page.getByTestId("sample-music-b-status")).toHaveText("playing");
  const gains = await page.evaluate(() => (window as unknown as { __audioGains: { initial: number[]; ramps: number[] } }).__audioGains);
  expect(gains.initial.at(-1)).toBe(0);
  expect(gains.ramps).toContain(0);
  expect(gains.ramps).toContain(1);
});

test("hidden tab suspends audio and load errors are visible", async ({ page }) => {
  await page.route("**/assets/ambience.wav", (route) => route.abort());
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await setVisibility(page, "hidden");
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="story-music"]')).toContainText("paused");
  await setVisibility(page, "visible");
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="story-music"]')).toContainText("playing");
});

test("overlapping effects have distinct handles and restart does not duplicate story playback", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByTestId("voice-finished")).toHaveText("Voice cue completed: yes", { timeout: 10_000 });
  await page.getByRole("button", { name: "Play overlapping chime" }).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
    button.click();
  });
  const effects = page.getByTestId("playbacks").locator('[data-playback-id^="effect-"]');
  await expect(effects).toHaveCount(3);
  await page.getByRole("button", { name: "Stop overlapping chimes" }).click();
  await expect(effects).toHaveCount(0);
  await page.getByRole("button", { name: "Restart story" }).click();
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="story-music"]')).toHaveCount(1);
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="pier-ambience"]')).toHaveCount(1);
});

test("page teardown closes the Web Audio context", async ({ page }) => {
  await page.addInitScript(() => {
    const close = AudioContext.prototype.close;
    AudioContext.prototype.close = function () {
      sessionStorage.setItem("audio-context-closed", "yes");
      return close.call(this);
    };
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable audio and start" }).click();
  await expect(page.getByTestId("playbacks").locator('[data-playback-id="story-music"]')).toContainText("playing");
  await page.reload();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("audio-context-closed"))).toBe("yes");
});
