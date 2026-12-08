import type { EngineSnapshot, NarrativeEngine, RuntimeCommand } from "@ics/runtime";
import type { Asset } from "@ics/schema";
import { createWebAudioBackend } from "../adapters/web-audio-backend.js";
import { createAssetResourceResolver } from "./resource-resolver.js";
import type {
  AudioBackend,
  AudioChannel,
  AudioContextState,
  AudioController,
  AudioDiagnostic,
  AudioHandle,
  AudioPlayRequest,
  AudioPlaybackSnapshot,
  AudioPlaybackStatus,
  AudioResource,
  AudioResourceSource,
  AudioSnapshot,
  ResourceResolver,
} from "../types.js";

export type AudioControllerOptions = {
  assets: readonly Asset[];
  backend?: AudioBackend;
  resolver?: ResourceResolver;
  baseUrl?: string | URL;
  allowedOrigins?: string[];
  volume?: number;
  muted?: boolean;
  channelVolumes?: Partial<Record<AudioChannel, number>>;
  channelMuted?: Partial<Record<AudioChannel, boolean>>;
  maxConcurrentEffects?: number;
  onDiagnostic?: (diagnostic: AudioDiagnostic) => void;
};

type RuntimePlayCommand = Extract<RuntimeCommand, { type: "audio.play" }>;
type PlayCommand = RuntimePlayCommand;
type AssetLoad = {
  refs: number;
  abort: AbortController;
  promise: Promise<AudioResource>;
  resource?: AudioResource;
};
type Playback = {
  command: PlayCommand;
  runtimeManaged: boolean;
  handle?: AudioHandle;
  assetLoad: AssetLoad;
  status: AudioPlaybackStatus;
  gainScale: number;
  pendingFadeMs?: number;
  createdOrder: number;
  releasedLoad: boolean;
};
type FinishedState = { status: AudioPlaybackStatus; positionSeconds: number };

const CHANNELS: readonly AudioChannel[] = ["music", "ambience", "effects", "voice"];
const MAX_FINISHED_STATES = 128;
const clampVolume = (volume: number): number => {
  if (!Number.isFinite(volume)) throw new RangeError("Volume must be a finite number.");
  return Math.max(0, Math.min(1, volume));
};

function isSafeResolvedSource(source: AudioResourceSource): boolean {
  if (source instanceof ArrayBuffer || (typeof Blob !== "undefined" && source instanceof Blob)) return true;
  const url = source instanceof URL ? source.href : source;
  if (typeof url !== "string" || /[\u0000-\u0020\u007f-\u009f\\]/.test(url) || url.startsWith("//")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (scheme !== undefined && !["http", "https", "blob"].includes(scheme)) return false;
  if (scheme === undefined && (url.startsWith("/") || url.split(/[/?#]/).some((part) => part === ".." || part === "."))) {
    return false;
  }
  return true;
}

/**
 * Adapts runtime audio commands to an injected output backend. It has no browser dependencies:
 * the same controller can run against a fake backend in tests or Web Audio in the browser.
 */
export function createAudioController(engine: NarrativeEngine, options: AudioControllerOptions): AudioController {
  const assets = new Map(options.assets.map((asset) => [asset.id, asset]));
  const resolver: ResourceResolver =
    options.resolver ??
    createAssetResourceResolver({
      assets: options.assets,
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
      ...(options.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {}),
    });
  const backend = options.backend ?? createWebAudioBackend();
  const channelVolumes: Record<AudioChannel, number> = {
    music: 1,
    ambience: 1,
    effects: 1,
    voice: 1,
    ...options.channelVolumes,
  };
  const channelMuted: Record<AudioChannel, boolean> = {
    music: false,
    ambience: false,
    effects: false,
    voice: false,
    ...options.channelMuted,
  };
  for (const channel of CHANNELS) channelVolumes[channel] = clampVolume(channelVolumes[channel]);
  const maxEffects = Math.max(0, Math.floor(options.maxConcurrentEffects ?? 8));
  let masterVolume = clampVolume(options.volume ?? 1);
  let muted = options.muted ?? false;
  let runtimePaused = false;
  let hidden = false;
  let started = false;
  let disposed = false;
  let sequence = 0;
  let unsubscribe: (() => void) | undefined;
  let pauseQueue: Promise<void> = Promise.resolve();
  let desiredPaused = false;
  let unlocked = false;
  const loadRecords = new Map<string, AssetLoad>();
  const playbacks = new Map<string, Playback>();
  const reconnectCommands = new Map<string, RuntimePlayCommand>();
  const finished = new Map<string, FinishedState>();
  const listeners = new Set<(snapshot: AudioSnapshot) => void>();
  const diagnosticListeners = new Set<(diagnostic: AudioDiagnostic) => void>();
  if (options.onDiagnostic) diagnosticListeners.add(options.onDiagnostic);

  const currentPauseState = (): boolean => runtimePaused || hidden;
  const contextState = (): AudioContextState => backend.getState();
  const visibleStatus = (status: AudioPlaybackStatus): AudioPlaybackStatus => {
    if (status !== "playing") return status;
    if (currentPauseState()) return "paused";
    return unlocked && contextState() === "running" ? "playing" : "blocked";
  };
  const getPosition = (playback: Playback): number => {
    if (!playback.handle) return 0;
    try {
      return Math.max(0, backend.getPosition(playback.handle));
    } catch {
      return 0;
    }
  };
  const effectiveGain = (playback: Playback): number =>
    muted || channelMuted[playback.command.channel]
      ? 0
      : playback.command.volume * masterVolume * channelVolumes[playback.command.channel] * playback.gainScale;
  const playbackSnapshot = (playback: Playback): AudioPlaybackSnapshot => ({
    playbackId: playback.command.playbackId,
    token: playback.command.token,
    assetId: playback.command.assetId,
    channel: playback.command.channel,
    scope: playback.command.scope,
    loop: playback.command.loop,
    status: visibleStatus(playback.status),
    positionSeconds: getPosition(playback),
  });
  const getSnapshot = (): AudioSnapshot => ({
    started,
    disposed,
    muted,
    volume: masterVolume,
    channelMuted: { ...channelMuted },
    channelVolumes: { ...channelVolumes },
    paused: runtimePaused,
    hidden,
    unlocked,
    contextState: contextState(),
    playbacks: [...playbacks.values()].map(playbackSnapshot),
  });
  const notify = (): void => {
    const state = getSnapshot();
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // A subscriber is isolated from runtime command processing.
      }
    }
  };
  const report = (diagnostic: AudioDiagnostic): void => {
    for (const listener of [...diagnosticListeners]) {
      try {
        listener(diagnostic);
      } catch {
        // Diagnostics must not break playback or the runtime.
      }
    }
  };
  const syncPause = (): void => {
    if (!unlocked) return;
    desiredPaused = currentPauseState();
    pauseQueue = pauseQueue
      .then(async () => {
        const shouldPause = desiredPaused;
        if (shouldPause) await backend.pause();
        else await backend.resume();
        if (desiredPaused !== shouldPause) syncPause();
      })
      .catch((error: unknown) => {
        report({
          code: "audio.backend-failed",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  };
  const setGain = (playback: Playback): void => {
    if (!playback.handle) return;
    try {
      backend.setGain(playback.handle, effectiveGain(playback));
    } catch (error) {
      report({
        code: "audio.backend-failed",
        message: error instanceof Error ? error.message : String(error),
        command: playback.command,
      });
    }
  };
  const recordFinished = (playbackId: string, value: FinishedState): void => {
    finished.delete(playbackId);
    finished.set(playbackId, value);
    while (finished.size > MAX_FINISHED_STATES) finished.delete(finished.keys().next().value!);
  };
  const releaseLoad = (assetId: string, record: AssetLoad): void => {
    record.refs -= 1;
    if (record.refs > 0) return;
    if (record.resource !== undefined) {
      return;
    } else {
      if (loadRecords.get(assetId) === record) loadRecords.delete(assetId);
      record.abort.abort();
    }
  };
  const finishPlayback = (
    playbackId: string,
    token?: number,
    status: AudioPlaybackStatus = "finished",
  ): void => {
    const playback = playbacks.get(playbackId);
    if (!playback || (token !== undefined && playback.command.token !== token)) return;
    const positionSeconds = getPosition(playback);
    playbacks.delete(playbackId);
    if (playback.handle && status !== "finished") {
      try {
        backend.stop(playback.handle);
      } catch (error) {
        report({
          code: "audio.backend-failed",
          message: error instanceof Error ? error.message : String(error),
          command: playback.command,
        });
      }
    }
    if (!playback.releasedLoad) {
      playback.releasedLoad = true;
      releaseLoad(playback.command.assetId, playback.assetLoad);
    }
    playback.status = status;
    recordFinished(playbackId, { status, positionSeconds });
    notify();
  };

  const getLoad = (assetId: string): AssetLoad => {
    const existing = loadRecords.get(assetId);
    if (existing) {
      existing.refs += 1;
      return existing;
    }
    const asset = assets.get(assetId);
    if (!asset || asset.kind !== "audio") {
      const error = new Error(`No audio asset "${assetId}" was supplied to the controller.`);
      report({ code: "audio.asset-missing", message: error.message });
      throw error;
    }
    const abort = new AbortController();
    const record = { refs: 1, abort, promise: Promise.resolve(undefined as never) } as AssetLoad;
    record.promise = Promise.resolve()
      .then(() => resolver.resolve(asset))
      .then((source) => {
        if (!isSafeResolvedSource(source)) throw new TypeError(`Resolver returned an unsafe URL for "${assetId}".`);
        return backend.load(source, asset, abort.signal);
      })
      .then((resource) => {
        if (abort.signal.aborted || loadRecords.get(assetId) !== record || record.refs === 0) {
          backend.release(resource);
          throw new DOMException("Audio load cancelled.", "AbortError");
        }
        record.resource = resource;
        return resource;
      })
      .catch((error: unknown) => {
        if (loadRecords.get(assetId) === record) loadRecords.delete(assetId);
        throw error;
      });
    loadRecords.set(assetId, record);
    return record;
  };

  const playbackIsCurrent = (playback: Playback): boolean =>
    started && !disposed && playbacks.get(playback.command.playbackId) === playback;
  const beginPlayback = (playback: Playback): void => {
    playback.assetLoad.promise
      .then((resource) => {
        if (!playbackIsCurrent(playback)) return;
        const initialGain = effectiveGain(playback) * (playback.pendingFadeMs !== undefined ? 0 : 1);
        const handle = backend.play(resource, {
          loop: playback.command.loop,
          volume: initialGain,
          onEnded: () => {
            if (playbackIsCurrent(playback)) {
              finishPlayback(playback.command.playbackId, playback.command.token, "finished");
              if (playback.runtimeManaged) {
                engine.send({
                  type: "audio.finished",
                  playbackId: playback.command.playbackId,
                  token: playback.command.token,
                });
              }
            }
          },
        });
        if (!playbackIsCurrent(playback)) {
          backend.stop(handle);
          return;
        }
        playback.handle = handle;
        playback.status = "playing";
        if (playback.pendingFadeMs !== undefined) {
          backend.fade(handle, effectiveGain(playback), playback.pendingFadeMs);
          delete playback.pendingFadeMs;
        }
        if (currentPauseState()) syncPause();
        notify();
      })
      .catch((error: unknown) => {
        if (!playbackIsCurrent(playback)) return;
        const status: AudioPlaybackStatus =
          typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError"
            ? "stopped"
            : "failed";
        if (playback.runtimeManaged && status === "failed") {
          if (!playback.releasedLoad) {
            playback.releasedLoad = true;
            releaseLoad(playback.command.assetId, playback.assetLoad);
          }
          playback.status = "failed";
          notify();
        } else {
          finishPlayback(playback.command.playbackId, playback.command.token, status);
        }
        if (status === "failed") {
          report({
            code: "audio.load-failed",
            message: error instanceof Error ? error.message : String(error),
            command: playback.command,
          });
        }
      });
  };

  const activeEffects = (): Playback[] =>
    [...playbacks.values()]
      .filter(({ command }) => command.channel === "effects")
      .sort((a, b) => a.createdOrder - b.createdOrder);
  const enforceEffectLimit = (): void => {
    if (maxEffects === 0) throw new RangeError("Simultaneous effects are disabled (maxConcurrentEffects is 0).");
    while (activeEffects().length >= maxEffects) {
      const oldest = activeEffects()[0];
      if (!oldest) return;
      finishPlayback(oldest.command.playbackId, oldest.command.token, "stopped");
    }
  };
  const begin = (command: PlayCommand, runtimeManaged: boolean): string => {
    if (disposed) throw new Error("Audio controller is disposed.");
    if (command.channel === "effects") enforceEffectLimit();
    const previous = playbacks.get(command.playbackId);
    if (previous) finishPlayback(command.playbackId, previous.command.token, "stopped");
    const assetLoad = getLoad(command.assetId);
    const playback: Playback = {
      command,
      runtimeManaged,
      assetLoad,
      status: "loading",
      gainScale: 1,
      createdOrder: ++sequence,
      releasedLoad: false,
    };
    playbacks.set(command.playbackId, playback);
    finished.delete(command.playbackId);
    notify();
    beginPlayback(playback);
    return command.playbackId;
  };
  const manualToken = (): number => ++sequence;
  const newManualId = (): string => {
    let id: string;
    do {
      id = `manual-audio-${manualToken()}`;
    } while (playbacks.has(id));
    return id;
  };
  const restoreReconcile = (state: EngineSnapshot): void => {
    const active = new Map(state.activePlayback.map((item) => [item.playbackId, item.token]));
    for (const [id, playback] of playbacks) {
      if (active.get(id) !== playback.command.token) finishPlayback(id, playback.command.token, "stopped");
    }
    for (const [id, command] of reconnectCommands) {
      if (active.get(id) === command.token) {
        reconnectCommands.delete(id);
        try {
          begin(command, true);
        } catch (error) {
          report({
            code: "audio.play-failed",
            message: error instanceof Error ? error.message : String(error),
            command,
          });
        }
      } else {
        reconnectCommands.delete(id);
      }
    }
  };
  const handleCommand = (command: RuntimeCommand): void => {
    if (!started || disposed) return;
    switch (command.type) {
      case "audio.play":
        try {
          begin(command, true);
        } catch (error) {
          report({
            code: "audio.play-failed",
            message: error instanceof Error ? error.message : String(error),
            command,
          });
        }
        break;
      case "audio.stop":
        finishPlayback(command.playbackId, command.token, "stopped");
        break;
      case "runtime.paused":
        runtimePaused = true;
        syncPause();
        notify();
        break;
      case "runtime.resumed":
        runtimePaused = false;
        syncPause();
        notify();
        break;
      case "scene.entered":
        for (const [id, playback] of [...playbacks]) {
          if (playback.command.scope === "scene") finishPlayback(id, playback.command.token, "stopped");
        }
        break;
      case "scene.restored":
        reconnectCommands.clear();
        for (const [id, playback] of [...playbacks]) finishPlayback(id, playback.command.token, "stopped");
        break;
      case "story.ended":
        reconnectCommands.clear();
        for (const [id, playback] of [...playbacks]) finishPlayback(id, playback.command.token, "stopped");
        break;
      default:
        break;
    }
  };

  const controller: AudioController = {
    start() {
      if (started || disposed) return;
      started = true;
      unsubscribe = engine.onCommand(handleCommand);
      runtimePaused = engine.getSnapshot().paused;
      restoreReconcile(engine.getSnapshot());
      syncPause();
      notify();
    },
    stop() {
      if (!started) return;
      started = false;
      for (const [playbackId, playback] of [...playbacks]) {
        if (playback.runtimeManaged) reconnectCommands.set(playbackId, playback.command);
        finishPlayback(playbackId, playback.command.token, "stopped");
      }
      unsubscribe?.();
      unsubscribe = undefined;
      runtimePaused = false;
      hidden = false;
      syncPause();
      notify();
    },
    dispose() {
      if (disposed) return;
      controller.stop();
      disposed = true;
      reconnectCommands.clear();
      for (const [assetId, record] of loadRecords) {
        record.abort.abort();
        if (record.resource !== undefined) backend.release(record.resource);
        loadRecords.delete(assetId);
      }
      listeners.clear();
      diagnosticListeners.clear();
      try {
        void Promise.resolve(backend.dispose()).catch((error: unknown) =>
          report({ code: "audio.backend-failed", message: error instanceof Error ? error.message : String(error) }),
        );
      } catch (error) {
        report({ code: "audio.backend-failed", message: error instanceof Error ? error.message : String(error) });
      }
    },
    unlock() {
      if (disposed) return Promise.reject(new Error("Audio controller is disposed."));
      // Call the backend immediately in the same JavaScript turn as the user gesture.
      const unlocking = backend.unlock();
      return Promise.resolve(unlocking).then(() => {
        unlocked = contextState() === "running";
        if (!unlocked) {
          const error = new Error("Audio output remains suspended; call unlock() again from a user gesture.");
          report({ code: "audio.backend-failed", message: error.message });
          throw error;
        }
        if (currentPauseState()) syncPause();
        notify();
      });
    },
    play(request: AudioPlayRequest) {
      if (!started) throw new Error("Start the audio controller before playing audio.");
      const playbackId = request.playbackId ?? newManualId();
      const asset = assets.get(request.assetId);
      if (!asset || asset.kind !== "audio") throw new Error(`Unknown audio asset "${request.assetId}".`);
      return begin(
        {
          type: "audio.play",
          assetId: request.assetId,
          playbackId,
          token: manualToken(),
          channel: request.channel ?? "effects",
          loop: request.loop ?? false,
          scope: request.scope ?? "scene",
          volume: clampVolume(request.volume ?? 1),
        },
        false,
      );
    },
    stopPlayback(playbackId) {
      const playback = playbacks.get(playbackId);
      if (playback) finishPlayback(playbackId, playback.command.token, "stopped");
    },
    stopChannel(channel) {
      for (const [id, playback] of [...playbacks]) {
        if (playback.command.channel === channel) finishPlayback(id, playback.command.token, "stopped");
      }
    },
    fade(playbackId, to, durationMs) {
      const playback = playbacks.get(playbackId);
      if (!playback) return;
      const target = clampVolume(to);
      if (!Number.isFinite(durationMs) || durationMs < 0) throw new RangeError("Fade duration must be non-negative.");
      playback.gainScale = target;
      if (playback.handle) backend.fade(playback.handle, effectiveGain(playback), durationMs);
      else playback.pendingFadeMs = durationMs;
      notify();
    },
    crossfade(fromPlaybackId, toPlaybackId, durationMs) {
      controller.fade(fromPlaybackId, 0, durationMs);
      controller.fade(toPlaybackId, 1, durationMs);
    },
    setMuted(value) {
      muted = value;
      for (const playback of playbacks.values()) setGain(playback);
      notify();
    },
    setVolume(value) {
      masterVolume = clampVolume(value);
      for (const playback of playbacks.values()) setGain(playback);
      notify();
    },
    setChannelMuted(channel, value) {
      channelMuted[channel] = value;
      for (const playback of playbacks.values()) {
        if (playback.command.channel === channel) setGain(playback);
      }
      notify();
    },
    setChannelVolume(channel, value) {
      channelVolumes[channel] = clampVolume(value);
      for (const playback of playbacks.values()) {
        if (playback.command.channel === channel) setGain(playback);
      }
      notify();
    },
    getPlaybackStatus(playbackId) {
      const playback = playbacks.get(playbackId);
      if (playback) return visibleStatus(playback.status);
      return finished.get(playbackId)?.status;
    },
    getPosition(playbackId) {
      const playback = playbacks.get(playbackId);
      return playback ? getPosition(playback) : finished.get(playbackId)?.positionSeconds;
    },
    releaseResources(assetId) {
      for (const [id, record] of loadRecords) {
        if (assetId !== undefined && id !== assetId) continue;
        if (record.refs === 0) {
          record.abort.abort();
          if (record.resource !== undefined) backend.release(record.resource);
          loadRecords.delete(id);
        }
      }
    },
    setHidden(value) {
      if (hidden === value || disposed) return;
      hidden = value;
      syncPause();
      notify();
    },
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return controller;
}

export type { AudioDiagnostic, AudioPlaybackSnapshot, AudioPlaybackStatus };
