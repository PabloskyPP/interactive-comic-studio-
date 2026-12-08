import type { RuntimeCommand } from "@ics/runtime";
import type { Asset } from "@ics/schema";

export type AudioResourceSource = string | URL | Blob | ArrayBuffer;
export type AudioResource = unknown;
export type AudioHandle = unknown;
export type AudioChannel = "music" | "ambience" | "effects" | "voice";
export type AudioPlaybackStatus = "loading" | "blocked" | "playing" | "paused" | "stopped" | "failed" | "finished";
export type AudioContextState = "unavailable" | "suspended" | "running" | "closed";

export type BackendPlayOptions = {
  loop: boolean;
  volume: number;
  onEnded(): void;
};

/** Browser-independent audio contract. Audio handles and decoded resources are backend-owned. */
export interface AudioBackend {
  unlock(): Promise<void>;
  load(source: AudioResourceSource, asset: Asset, signal?: AbortSignal): Promise<AudioResource>;
  play(resource: AudioResource, options: BackendPlayOptions): AudioHandle;
  setGain(handle: AudioHandle, gain: number): void;
  fade(handle: AudioHandle, gain: number, durationMs: number): void;
  getPosition(handle: AudioHandle): number;
  getState(): AudioContextState;
  stop(handle: AudioHandle): void;
  release(resource: AudioResource): void;
  pause(): void | Promise<void>;
  resume(): void | Promise<void>;
  dispose(): void | Promise<void>;
}

export interface ResourceResolver {
  resolve(asset: Asset): AudioResourceSource | Promise<AudioResourceSource>;
}

export type AudioPlaybackSnapshot = {
  playbackId: string;
  token: number;
  assetId: string;
  channel: AudioChannel;
  scope: "scene" | "story";
  loop: boolean;
  status: AudioPlaybackStatus;
  positionSeconds: number;
};

export type AudioSnapshot = {
  started: boolean;
  disposed: boolean;
  muted: boolean;
  volume: number;
  channelMuted: Record<AudioChannel, boolean>;
  channelVolumes: Record<AudioChannel, number>;
  paused: boolean;
  hidden: boolean;
  unlocked: boolean;
  contextState: AudioContextState;
  playbacks: AudioPlaybackSnapshot[];
};

export type AudioPlayRequest = {
  assetId: string;
  playbackId?: string;
  channel?: AudioChannel;
  loop?: boolean;
  volume?: number;
  scope?: "scene" | "story";
};

export type AudioController = {
  start(): void;
  stop(): void;
  dispose(): void;
  unlock(): Promise<void>;
  play(request: AudioPlayRequest): string;
  stopPlayback(playbackId: string): void;
  stopChannel(channel: AudioChannel): void;
  fade(playbackId: string, to: number, durationMs: number): void;
  crossfade(fromPlaybackId: string, toPlaybackId: string, durationMs: number): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  setChannelMuted(channel: AudioChannel, muted: boolean): void;
  setChannelVolume(channel: AudioChannel, volume: number): void;
  setHidden(hidden: boolean): void;
  getPlaybackStatus(playbackId: string): AudioPlaybackStatus | undefined;
  getPosition(playbackId: string): number | undefined;
  releaseResources(assetId?: string): void;
  getSnapshot(): AudioSnapshot;
  subscribe(listener: (snapshot: AudioSnapshot) => void): () => void;
};

export type AudioDiagnostic = {
  code: "audio.asset-missing" | "audio.load-failed" | "audio.play-failed" | "audio.backend-failed";
  message: string;
  command?: RuntimeCommand;
};
