// The workspace intentionally does not include Node type declarations.
// @ts-expect-error Node's fs API is available in Vitest's runtime.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateProject } from "./index.js";
import { createEngine, FakeClock, type RuntimeCommand } from "../../runtime/src/index.js";
import fixture from "../../../projects/audio-demo/project.json";

describe("audio demo fixture", () => {
  it("passes project validation and contains playable local WAV assets", () => {
    const result = validateProject(fixture);
    expect(result.diagnostics).toEqual([]);
    expect(result.valid).toBe(true);
    for (const asset of fixture.assets) {
      const bytes = readFileSync(new URL(`../../../projects/audio-demo/${asset.path}`, import.meta.url));
      if (asset.kind === "audio") {
        expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
        expect(bytes.toString("ascii", 8, 12)).toBe("WAVE");
        expect(bytes.readUInt16LE(20)).toBe(1);
        expect(bytes.readUInt16LE(22)).toBe(1);
        expect(bytes.readUInt32LE(24)).toBe(16000);
        expect(bytes.readUInt16LE(34)).toBe(16);
        expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
        expect(bytes.some((byte: number, index: number) => index >= 44 && byte !== 0)).toBe(true);
      }
    }
  });

  it("runs voice completion, effects, and scene/story audio lifetimes", () => {
    const validated = validateProject(fixture);
    if (!validated.project) throw new Error("Invalid fixture");
    const engine = createEngine(validated.project, { clock: new FakeClock() });
    const commands: RuntimeCommand[] = [];
    engine.onCommand((command) => commands.push(command));
    engine.start();

    const voice = commands.find((command) => command.type === "audio.play" && command.playbackId === "pier-voice");
    if (!voice || voice.type !== "audio.play") throw new Error("Missing voice command");
    expect(engine.send({ type: "audio.finished", playbackId: voice.playbackId, token: voice.token })).toEqual({ status: "accepted" });
    expect(engine.getSnapshot().variables["voice-finished"]).toBe(true);
    expect(commands).toContainEqual(expect.objectContaining({ type: "audio.play", playbackId: "pier-chime", channel: "effects" }));

    engine.send({ type: "advance" });
    expect(engine.getSnapshot().sceneId).toBe("lantern");
    expect(commands).toContainEqual(expect.objectContaining({ type: "audio.stop", playbackId: "pier-ambience" }));
    expect(engine.getSnapshot().activePlayback.map((playback) => playback.playbackId)).toEqual(expect.arrayContaining(["story-music", "lantern-chime"]));
    expect(engine.getSnapshot().activePlayback.map((playback) => playback.playbackId)).not.toContain("pier-ambience");
    engine.send({ type: "advance" });
    expect(engine.getSnapshot().status).toBe("ended");
  });

  it("ignores voice completion after an early transition", () => {
    const validated = validateProject(fixture);
    if (!validated.project) throw new Error("Invalid fixture");
    const engine = createEngine(validated.project, { clock: new FakeClock() });
    engine.start();
    const voice = engine.getSnapshot().activePlayback.find((playback) => playback.playbackId === "pier-voice");
    if (!voice) throw new Error("Missing voice playback");
    engine.send({ type: "advance" });
    expect(engine.send({ type: "audio.finished", playbackId: voice.playbackId, token: voice.token }).status).toBe("ignored");
    expect(engine.getSnapshot().variables["voice-finished"]).toBe(false);
  });
});
