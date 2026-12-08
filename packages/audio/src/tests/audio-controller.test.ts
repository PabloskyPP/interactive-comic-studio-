// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEngine, type NarrativeEngine } from "@ics/runtime";
import { validateProject, type Asset, type Project } from "@ics/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import runtimeDemo from "../../../../projects/runtime-demo/project.json";
import { createAssetResourceResolver } from "../core/resource-resolver.js";
import { createAudioController } from "../core/audio-controller.js";
import { useAudioHost } from "../adapters/runtime-adapter.js";
import { createWebAudioBackend } from "../adapters/web-audio-backend.js";
import type {
  AudioBackend,
  AudioHandle,
  AudioResource,
  AudioResourceSource,
  BackendPlayOptions,
} from "../types.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const audioAssets: Asset[] = [
  { id: "music", kind: "audio", path: "audio/music.wav", mime: "audio/wav" },
  { id: "music-alt", kind: "audio", path: "audio/music-alt.wav", mime: "audio/wav" },
  { id: "ambience", kind: "audio", path: "audio/ambience.wav", mime: "audio/wav" },
  { id: "voice", kind: "audio", path: "audio/voice.wav", mime: "audio/wav" },
  { id: "sfx", kind: "audio", path: "audio/sfx.wav", mime: "audio/wav" },
];

function makeProject(): Project {
  const project = structuredClone(runtimeDemo) as unknown as Project;
  project.assets.push(...structuredClone(audioAssets));
  project.variables.push({ id: "audioFlag", type: "boolean", initial: false });
  const [opening, ending] = project.scenes;
  if (!opening || !ending) throw new Error("Runtime fixture needs two scenes.");
  for (const scene of project.scenes) scene.rules = [];
  opening.rules = [
    {
      id: "audio-on-enter",
      trigger: { type: "scene.enter" },
      actions: [
        {
          type: "audio.play",
          assetId: "music",
          playbackId: "story-music",
          channel: "music",
          loop: true,
          scope: "story",
          volume: 0.6,
        },
        {
          type: "audio.play",
          assetId: "ambience",
          playbackId: "scene-ambience",
          channel: "ambience",
          loop: true,
          scope: "scene",
          volume: 0.4,
        },
        {
          type: "audio.play",
          assetId: "voice",
          playbackId: "story-voice",
          channel: "voice",
          loop: false,
          scope: "scene",
          volume: 0.8,
        },
      ],
    },
    {
      id: "voice-done",
      trigger: { type: "audio.finished", playbackId: "story-voice" },
      actions: [{ type: "variable.set", variableId: "audioFlag", value: { kind: "literal", value: true } }],
    },
    {
      id: "next-scene",
      trigger: { type: "advance" },
      actions: [{ type: "scene.goto", sceneId: ending.id }],
    },
  ];
  ending.rules = [
    { id: "end-story", trigger: { type: "advance" }, actions: [{ type: "story.end" }] },
  ];
  const validation = validateProject(project);
  if (!validation.valid || !validation.project) {
    throw new Error(`Invalid audio fixture: ${validation.diagnostics.map(({ message }) => message).join("; ")}`);
  }
  return validation.project;
}

type FakeHandle = {
  options: BackendPlayOptions;
  resource: AudioResource;
  volume: number;
  position: number;
  stopped: boolean;
  fades: { volume: number; durationMs: number }[];
};

class FakeBackend implements AudioBackend {
  loads: { source: AudioResourceSource; signal?: AbortSignal }[] = [];
  handles: FakeHandle[] = [];
  released: AudioResource[] = [];
  resumeCount = 0;
  pauseCount = 0;
  unlockCount = 0;
  disposeCount = 0;
  suspended = true;
  keepSuspendedOnUnlock = false;
  async unlock(): Promise<void> {
    this.unlockCount++;
    if (!this.keepSuspendedOnUnlock) this.suspended = false;
  }
  async load(source: AudioResourceSource, _asset: Asset, signal?: AbortSignal): Promise<AudioResource> {
    this.loads.push({ source, ...(signal ? { signal } : {}) });
    return source;
  }
  play(resource: AudioResource, options: BackendPlayOptions): AudioHandle {
    const handle: FakeHandle = {
      options,
      resource,
      volume: options.volume,
      position: 0,
      stopped: false,
      fades: [],
    };
    this.handles.push(handle);
    return handle;
  }
  setGain(handle: AudioHandle, gain: number): void {
    (handle as FakeHandle).volume = gain;
  }
  fade(handle: AudioHandle, volume: number, durationMs: number): void {
    const voice = handle as FakeHandle;
    voice.fades.push({ volume, durationMs });
    voice.volume = volume;
  }
  getPosition(handle: AudioHandle): number {
    return (handle as FakeHandle).position;
  }
  getState() {
    return this.suspended ? ("suspended" as const) : ("running" as const);
  }
  stop(handle: AudioHandle): void {
    (handle as FakeHandle).stopped = true;
  }
  release(resource: AudioResource): void {
    this.released.push(resource);
  }
  async pause(): Promise<void> {
    this.pauseCount++;
    this.suspended = true;
  }
  async resume(): Promise<void> {
    this.resumeCount++;
    this.suspended = false;
  }
  async dispose(): Promise<void> {
    this.disposeCount++;
  }
  end(handle: FakeHandle): void {
    if (handle.stopped) return;
    handle.position = 2.5;
    handle.options.onEnded();
  }
  lateEnd(handle: FakeHandle): void {
    handle.position = 2.5;
    handle.options.onEnded();
  }
}

const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

type Rig = { project: Project; engine: NarrativeEngine; backend: FakeBackend; controller: ReturnType<typeof createAudioController> };
function rig(options: { maxConcurrentEffects?: number } = {}): Rig {
  const project = makeProject();
  const engine = createEngine(project);
  const backend = new FakeBackend();
  const controller = createAudioController(engine, {
    assets: project.assets,
    backend,
    ...options,
  });
  controller.start();
  engine.start();
  return { project, engine, backend, controller };
}

async function waitForPlaybacks(r: Rig, count = 3): Promise<void> {
  await vi.waitFor(() => {
    expect(r.controller.getSnapshot().playbacks.filter(({ status }) => status !== "loading")).toHaveLength(count);
  });
}

describe("audio runtime adapter", () => {
  it("shares loads and supports channel mixing, fades, status, and position", async () => {
    const r = rig();
    expect(r.backend.resumeCount).toBe(0);
    expect(r.controller.getSnapshot()).toMatchObject({
      unlocked: false,
      contextState: "suspended",
      channelMuted: { music: false, ambience: false, effects: false, voice: false },
    });

    const copyId = r.controller.play({
      assetId: "music",
      playbackId: "music-crossfade-copy",
      channel: "music",
      loop: true,
    });
    await r.controller.unlock();
    await waitForPlaybacks(r, 4);
    expect(r.backend.loads.filter(({ source }) => source === "audio/music.wav")).toHaveLength(1);
    expect(r.controller.getSnapshot().unlocked).toBe(true);
    expect(r.controller.getPlaybackStatus("story-music")).toBe("playing");

    r.controller.setVolume(0.5);
    r.controller.setChannelMuted("music", true);
    expect(r.backend.handles.filter(({ resource }) => resource === "audio/music.wav").map(({ volume }) => volume)).toEqual([0, 0]);
    r.controller.setChannelMuted("music", false);
    r.controller.setChannelVolume("music", 0.4);
    const storyMusic = r.backend.handles.find(({ resource }) => resource === "audio/music.wav")!;
    const copy = r.backend.handles.filter(({ resource }) => resource === "audio/music.wav")[1]!;
    expect(storyMusic.volume).toBeCloseTo(0.12);

    r.controller.fade("story-music", 0.25, 400);
    r.controller.crossfade("story-music", copyId, 600);
    expect(storyMusic.fades.map(({ volume, durationMs }) => [volume, durationMs])).toEqual([
      [0.03, 400],
      [0, 600],
    ]);
    expect(copy.fades.at(-1)).toMatchObject({ volume: 0.2, durationMs: 600 });
    copy.position = 1.75;
    expect(r.controller.getPosition(copyId)).toBe(1.75);
    expect(r.controller.getPlaybackStatus(copyId)).toBe("playing");
    r.controller.stopPlayback(copyId);
    expect(r.controller.getPlaybackStatus(copyId)).toBe("stopped");
    r.controller.stopPlayback("story-music");
    r.controller.releaseResources("music");
    expect(r.backend.released).toContain("audio/music.wav");
    r.controller.dispose();
  });

  it("does not synthesize narrative completion when a runtime playback is stopped or replaced", async () => {
    const r = rig();
    await r.controller.unlock();
    await waitForPlaybacks(r);
    const voice = r.backend.handles.find(({ resource }) => resource === "audio/voice.wav")!;
    const lateEnd = voice.options.onEnded;

    r.controller.stopPlayback("story-voice");
    expect(r.controller.getPlaybackStatus("story-voice")).toBe("stopped");
    lateEnd();
    await settle();
    expect(r.engine.getSnapshot().variables.audioFlag).toBe(false);
    r.controller.dispose();

    const replaced = rig();
    await replaced.controller.unlock();
    await waitForPlaybacks(replaced);
    const old = replaced.backend.handles.find(({ resource }) => resource === "audio/voice.wav")!;
    const lateOldEnd = old.options.onEnded;
    replaced.controller.play({
      assetId: "voice",
      playbackId: "story-voice",
      channel: "voice",
      scope: "scene",
    });
    await settle();
    lateOldEnd();
    expect(replaced.engine.getSnapshot().variables.audioFlag).toBe(false);
    replaced.controller.stopPlayback("story-voice");
    replaced.controller.dispose();
  });

  it("sends token-safe completion only on natural end and ignores late old-scene completion", async () => {
    const r = rig();
    await r.controller.unlock();
    await waitForPlaybacks(r);
    const voice = r.backend.handles.find(({ resource }) => resource === "audio/voice.wav")!;
    r.backend.end(voice);
    expect(r.engine.getSnapshot().variables.audioFlag).toBe(true);
    expect(r.controller.getPlaybackStatus("story-voice")).toBe("finished");

    const next = rig();
    await next.controller.unlock();
    await waitForPlaybacks(next);
    const oldVoice = next.backend.handles.find(({ resource }) => resource === "audio/voice.wav")!;
    next.engine.send({ type: "advance", sceneGeneration: next.engine.getSnapshot().sceneGeneration });
    expect(next.engine.getSnapshot().sceneId).toBe("ending-a");
    next.backend.lateEnd(oldVoice);
    expect(next.engine.getSnapshot().variables.audioFlag).toBe(false);
    expect(next.controller.getSnapshot().playbacks.some(({ playbackId }) => playbackId === "scene-ambience")).toBe(false);
    next.controller.dispose();
    r.controller.dispose();
  });

  it("reconnects after restart without accepting a late completion from the old voice", async () => {
    const r = rig();
    await r.controller.unlock();
    await waitForPlaybacks(r);
    const oldVoice = r.backend.handles.find(({ resource }) => resource === "audio/voice.wav")!;
    const oldCompletion = oldVoice.options.onEnded;
    r.controller.stop();
    expect(r.controller.getSnapshot().playbacks).toHaveLength(0);
    expect(r.engine.getSnapshot().activePlayback).toHaveLength(3);

    r.controller.start();
    await waitForPlaybacks(r);
    oldCompletion();
    expect(r.engine.getSnapshot().variables.audioFlag).toBe(false);
    const newVoice = r.backend.handles.filter(({ resource }) => resource === "audio/voice.wav").at(-1)!;
    expect(newVoice).not.toBe(oldVoice);
    r.backend.end(newVoice);
    expect(r.engine.getSnapshot().variables.audioFlag).toBe(true);
    r.controller.dispose();
  });

  it("stops scene-scoped manual audio on scene entry and all manual audio on restore/end", async () => {
    const r = rig();
    await r.controller.unlock();
    await waitForPlaybacks(r);
    r.backend.end(r.backend.handles.find(({ resource }) => resource === "audio/voice.wav")!);
    const sceneId = r.controller.play({ assetId: "sfx", playbackId: "manual-scene", channel: "effects" });
    const storyId = r.controller.play({
      assetId: "music-alt",
      playbackId: "manual-story",
      channel: "music",
      loop: true,
      scope: "story",
    });
    await settle();
    r.engine.send({ type: "advance", sceneGeneration: r.engine.getSnapshot().sceneGeneration });
    expect(r.controller.getPlaybackStatus(sceneId)).toBe("stopped");
    await vi.waitFor(() => expect(r.controller.getPlaybackStatus(storyId)).toBe("playing"));

    const checkpointResult = r.engine.createCheckpoint();
    expect(checkpointResult.ok).toBe(true);
    if (checkpointResult.ok) {
      const save = r.engine.createSaveGame(checkpointResult.checkpoint, {
        saveId: "restore-audio",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      expect(r.engine.restoreSaveGame(save).ok).toBe(true);
      expect(r.controller.getPlaybackStatus(storyId)).toBe("stopped");
    }

    const afterRestoreStory = r.controller.play({
      assetId: "music-alt",
      playbackId: "manual-story-after-restore",
      channel: "music",
      loop: true,
      scope: "story",
    });
    await vi.waitFor(() => expect(r.controller.getPlaybackStatus(afterRestoreStory)).toBe("playing"));
    const ending = r.engine.getSnapshot();
    r.engine.send({ type: "advance", sceneGeneration: ending.sceneGeneration });
    expect(r.engine.getSnapshot().status).toBe("ended");
    expect(r.controller.getPlaybackStatus(afterRestoreStory)).toBe("stopped");
    expect(r.controller.getSnapshot().playbacks).toHaveLength(0);
    r.controller.dispose();
  });

  it("bounds effects, cancels orphaned loads, frees cached assets, and rejects unsafe resolved paths", async () => {
    const r = rig({ maxConcurrentEffects: 2 });
    await r.controller.unlock();
    await waitForPlaybacks(r);
    const first = r.controller.play({ assetId: "sfx", playbackId: "effect-1" });
    r.controller.play({ assetId: "sfx", playbackId: "effect-2" });
    r.controller.play({ assetId: "sfx", playbackId: "effect-3" });
    await settle();
    expect(r.controller.getSnapshot().playbacks.filter(({ channel }) => channel === "effects")).toHaveLength(2);
    expect(r.controller.getPlaybackStatus(first)).toBe("stopped");
    r.controller.stopChannel("effects");
    expect(r.controller.getSnapshot().playbacks.filter(({ channel }) => channel === "effects")).toHaveLength(0);
    expect(r.engine.getSnapshot().variables.audioFlag).toBe(false);

    const other = new FakeBackend();
    const abortController = createAudioController(r.engine, {
      assets: r.project.assets,
      backend: other,
      resolver: { resolve: (asset) => asset.path },
    });
    abortController.start();
    const pendingId = abortController.play({ assetId: "sfx", playbackId: "pending-load" });
    abortController.stopPlayback(pendingId);
    await settle();
    expect(other.loads[0]?.signal?.aborted).toBe(true);

    let resolveShared!: (source: AudioResourceSource) => void;
    const sharedBackend = new FakeBackend();
    const sharedController = createAudioController(r.engine, {
      assets: r.project.assets,
      backend: sharedBackend,
      resolver: {
        resolve: () => new Promise<AudioResourceSource>((resolve) => {
          resolveShared = resolve;
        }),
      },
    });
    sharedController.start();
    sharedController.play({ assetId: "sfx", playbackId: "shared-one" });
    sharedController.play({ assetId: "sfx", playbackId: "shared-two" });
    await settle();
    expect(resolveShared).toBeTypeOf("function");
    sharedController.stopPlayback("shared-one");
    resolveShared("audio/sfx.wav");
    await vi.waitFor(() => expect(sharedController.getPlaybackStatus("shared-two")).toBe("blocked"));
    expect(sharedBackend.loads).toHaveLength(1);
    expect(sharedBackend.loads[0]?.signal?.aborted).toBe(false);

    const unsafe = new FakeBackend();
    const diagnostics: string[] = [];
    const unsafeController = createAudioController(r.engine, {
      assets: r.project.assets,
      backend: unsafe,
      resolver: { resolve: () => "../outside.wav" },
      onDiagnostic: ({ code }) => diagnostics.push(code),
    });
    unsafeController.start();
    const unsafeId = unsafeController.play({ assetId: "sfx", playbackId: "unsafe" });
    await vi.waitFor(() => expect(unsafeController.getPlaybackStatus(unsafeId)).toBe("failed"));
    expect(unsafe.loads).toHaveLength(0);
    expect(diagnostics).toContain("audio.load-failed");
    unsafeController.dispose();
    sharedController.dispose();
    abortController.dispose();
    r.controller.dispose();
  });

  it("preserves a subscriber retry while consumers of the previous shared load fail", async () => {
    const project = makeProject();
    const engine = createEngine(project);
    const backend = new FakeBackend();
    let rejectFirst!: (error: Error) => void;
    const load = vi.spyOn(backend, "load").mockImplementationOnce(
      () => new Promise<AudioResource>((_resolve, reject) => {
        rejectFirst = reject;
      }),
    );
    const controller = createAudioController(engine, { assets: project.assets, backend });
    controller.start();
    await controller.unlock();
    controller.play({ assetId: "sfx", playbackId: "failed-one" });
    controller.play({ assetId: "sfx", playbackId: "failed-two" });
    let retried = false;
    const unsubscribe = controller.subscribe(() => {
      if (!retried && controller.getPlaybackStatus("failed-one") === "failed") {
        retried = true;
        controller.play({ assetId: "sfx", playbackId: "retry" });
      }
    });
    try {
      await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      rejectFirst(new Error("First shared load failed."));
      await vi.waitFor(() => {
        expect(controller.getPlaybackStatus("failed-two")).toBe("failed");
        expect(controller.getPlaybackStatus("retry")).toBe("playing");
      });
      expect(load).toHaveBeenCalledTimes(2);
      expect(backend.handles).toHaveLength(1);
      expect(backend.released).toHaveLength(0);
    } finally {
      unsubscribe();
      controller.dispose();
    }
  });

  it("keeps runtime pause and tab visibility as independent reasons", async () => {
    const r = rig();
    await r.controller.unlock();
    await waitForPlaybacks(r);
    r.engine.pause();
    await settle();
    expect(r.controller.getSnapshot().paused).toBe(true);
    expect(r.backend.suspended).toBe(true);
    r.controller.setHidden(true);
    r.engine.resume();
    await settle();
    expect(r.controller.getSnapshot()).toMatchObject({ paused: false, hidden: true });
    expect(r.backend.suspended).toBe(true);
    r.controller.setHidden(false);
    await settle();
    expect(r.backend.suspended).toBe(false);
    r.controller.dispose();
  });

  it("reports blocked playback and rejects unlock when the context stays suspended", async () => {
    const project = makeProject();
    const engine = createEngine(project);
    const backend = new FakeBackend();
    backend.keepSuspendedOnUnlock = true;
    const diagnostics: string[] = [];
    const controller = createAudioController(engine, {
      assets: project.assets,
      backend,
      onDiagnostic: ({ code }) => diagnostics.push(code),
    });
    controller.start();
    engine.start();
    await vi.waitFor(() => expect(controller.getPlaybackStatus("story-music")).toBe("blocked"));
    expect(controller.getSnapshot()).toMatchObject({ unlocked: false, contextState: "suspended" });
    await expect(controller.unlock()).rejects.toThrow("remains suspended");
    expect(diagnostics).toContain("audio.backend-failed");
    expect(controller.getPlaybackStatus("story-music")).toBe("blocked");
    controller.dispose();
  });
});

class FakeVisibilityDocument {
  visibilityState: DocumentVisibilityState = "visible";
  private listeners = new Map<EventListenerOrEventListenerObject, EventListener>();
  addEventListener(_type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.set(
      listener,
      typeof listener === "function" ? listener : (event) => listener.handleEvent(event),
    );
  }
  removeEventListener(_type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.delete(listener);
  }
  hide(): void {
    this.visibilityState = "hidden";
    for (const listener of this.listeners.values()) listener(new Event("visibilitychange"));
  }
}

describe("audio React host", () => {
  it("is StrictMode-safe, pauses on visibility, and never unlocks or disposes automatically", async () => {
    const project = makeProject();
    const engine = createEngine(project);
    const backend = new FakeBackend();
    const controller = createAudioController(engine, { assets: project.assets, backend });
    const visibility = new FakeVisibilityDocument();
    let unlock: (() => Promise<void>) | undefined;
    const Harness = () => {
      unlock = useAudioHost(controller, {
        document: visibility as unknown as Document,
      }).unlock;
      return null;
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root: Root = createRoot(container);
    act(() => root.render(createElement(StrictMode, null, createElement(Harness))));
    expect(controller.getSnapshot().started).toBe(true);
    expect(backend.unlockCount).toBe(0);
    expect(backend.disposeCount).toBe(0);
    await act(async () => {
      await unlock?.();
    });
    act(() => visibility.hide());
    await settle();
    expect(controller.getSnapshot().hidden).toBe(true);
    expect(backend.suspended).toBe(true);
    act(() => root.unmount());
    expect(backend.disposeCount).toBe(0);
    expect(controller.getSnapshot().disposed).toBe(false);
    container.remove();
    controller.dispose();
    expect(backend.disposeCount).toBe(1);
  });
});

describe("Web Audio backend and resolver", () => {
  it("uses scheduled fades, overrides automation for volume changes, and cleans up ended nodes", async () => {
    const parameter = () => ({
      value: 1,
      cancelScheduledValues: vi.fn(),
      setValueAtTime: vi.fn(function (this: { value: number }, value: number) {
        this.value = value;
      }),
      linearRampToValueAtTime: vi.fn(),
    });
    const source = {
      buffer: null,
      loop: false,
      onended: null as (() => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const gain = { gain: parameter(), connect: vi.fn(), disconnect: vi.fn() };
    const compressor = {
      threshold: parameter(),
      knee: parameter(),
      ratio: parameter(),
      attack: parameter(),
      release: parameter(),
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const context = {
      state: "suspended",
      currentTime: 0,
      destination: {},
      resume: vi.fn(async () => {
        context.state = "running";
      }),
      suspend: vi.fn(async () => {
        context.state = "suspended";
      }),
      close: vi.fn(async () => {
        context.state = "closed";
      }),
      decodeAudioData: vi.fn(async () => ({ duration: 10 })),
      createBufferSource: vi.fn(() => source),
      createGain: vi.fn(() => gain),
      createDynamicsCompressor: vi.fn(() => compressor),
    };
    const backend = createWebAudioBackend({
      createContext: () => context as unknown as AudioContext,
      fetch: vi.fn(),
    });
    const unlocking = backend.unlock();
    expect(context.resume).toHaveBeenCalledTimes(1);
    await unlocking;
    const asset = audioAssets[0]!;
    const resource = await backend.load(new ArrayBuffer(8), asset);
    const onEnded = vi.fn();
    const handle = backend.play(resource, { loop: false, volume: 1, onEnded });
    backend.fade(handle, 0.2, 400);
    expect(gain.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.2, 0.4);
    backend.setGain(handle, 0);
    expect(gain.gain.cancelScheduledValues).toHaveBeenCalledWith(0);
    expect(gain.gain.setValueAtTime).toHaveBeenCalledWith(0, 0);
    expect(compressor.ratio.value).toBe(12);
    expect(source.connect).toHaveBeenCalledWith(gain);
    expect(gain.connect).toHaveBeenCalledWith(compressor);

    context.currentTime = 1.5;
    await backend.pause();
    expect(backend.getState()).toBe("suspended");
    await backend.resume();
    expect(backend.getState()).toBe("running");
    source.onended?.();
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(backend.getPosition(handle)).toBe(1.5);
    expect(source.disconnect).toHaveBeenCalledTimes(1);
    expect(gain.disconnect).toHaveBeenCalledTimes(1);
    await backend.dispose();
    expect(compressor.disconnect).toHaveBeenCalledTimes(1);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it("rejects unsafe and unregistered asset paths before URL construction", () => {
    const resolver = createAssetResourceResolver({
      assets: audioAssets,
      baseUrl: "https://cdn.example.test/comic/",
    });
    expect(resolver.resolve(audioAssets[0]!).toString()).toBe("https://cdn.example.test/comic/audio/music.wav");
    expect(() => resolver.resolve({ ...audioAssets[0]!, path: "../outside.wav" })).toThrow();
    expect(() => resolver.resolve({ ...audioAssets[0]!, path: "https://evil.example/audio.wav" })).toThrow();
    expect(
      () =>
        createAssetResourceResolver({
          baseUrl: "javascript:alert(1)",
        }),
    ).toThrow();
  });

  it("reports failed fetch/decode and refuses an unlock that remains suspended", async () => {
    const asset = audioAssets[0]!;
    const fetchFailure = createWebAudioBackend({
      fetch: vi.fn(async () => new Response(null, { status: 404 })),
    });
    await expect(fetchFailure.load("https://cdn.example.test/missing.wav", asset)).rejects.toThrow("404");

    const decodeFailure = createWebAudioBackend({
      createContext: () =>
        ({
          decodeAudioData: vi.fn().mockRejectedValue(new Error("bad audio bytes")),
        }) as unknown as AudioContext,
    });
    await expect(decodeFailure.load(new ArrayBuffer(8), asset)).rejects.toThrow("bad audio bytes");

    const blockedContext = {
      state: "suspended",
      resume: vi.fn(async () => undefined),
    };
    const blocked = createWebAudioBackend({
      createContext: () => blockedContext as unknown as AudioContext,
    });
    await expect(blocked.unlock()).rejects.toThrow("remains suspended");
  });
});
