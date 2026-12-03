import type { AnimationClip, Camera, Checkpoint, PanelInstance, Scalar } from "@ics/schema";

export type RuntimeStatus = "idle" | "running" | "ended" | "faulted";

export type LayerOverride = Checkpoint["layerOverrides"][number];
export type HistoryEntry = Checkpoint["history"][number];

export type RuntimeDiagnostic = {
  severity: "error" | "warning";
  code: string;
  message: string;
  sceneId?: string;
  ruleId?: string;
};

export type ActiveInteraction = {
  interactionId: string;
  /** Unique per activation; a re-enabled interaction receives a new token. */
  activationToken: number;
  enabledAtMs: number;
  /** Active-play deadline (only for key interactions with timeoutMs). */
  deadlineMs?: number;
};

export type EngineSnapshot = {
  runId: string;
  status: RuntimeStatus;
  sceneId: string | undefined;
  /** Increments on every scene entry/restore; late external events carry the old value. */
  sceneGeneration: number;
  paused: boolean;
  activePlayMs: number;
  variables: Record<string, Scalar>;
  instances: PanelInstance[];
  camera: Camera;
  layerOverrides: LayerOverride[];
  enabledInteractions: ActiveInteraction[];
  consumedInteractionIds: string[];
  consumedRuleIds: string[];
  history: HistoryEntry[];
  pendingTimers: { timerId: string; deadlineMs: number }[];
  activeAnimations: { clipId: string; token: number }[];
  activePlayback: { playbackId: string; token: number; scope: "scene" | "story"; channel: string }[];
  diagnostics: RuntimeDiagnostic[];
  /** True when a checkpoint could be created right now. */
  stable: boolean;
};

/** Typed requests for adapters. The engine never touches browser APIs itself. */
export type AnimationTarget = AnimationClip["tracks"][number]["target"];

export type RuntimeCommand =
  | { type: "scene.entered"; sceneId: string; generation: number }
  | { type: "scene.restored"; sceneId: string; generation: number }
  /** `atMs` is the logical (`activePlayMs`) instant at which the playback starts; adapters must use it as the clip origin. */
  | { type: "animation.play"; clipId: string; token: number; generation: number; atMs: number }
  | { type: "animation.cancel"; clipId: string; token: number }
  /** The playback keeps running but no longer owns these tracks. */
  | { type: "animation.cancelTracks"; clipId: string; token: number; targets: AnimationTarget[] }
  | { type: "runtime.paused" }
  | { type: "runtime.resumed" }
  | {
      type: "audio.play";
      assetId: string;
      playbackId: string;
      token: number;
      channel: "music" | "ambience" | "effects" | "voice";
      loop: boolean;
      scope: "scene" | "story";
      volume: number;
    }
  | { type: "audio.stop"; playbackId: string; token: number }
  | { type: "checkpoint.created"; checkpoint: Checkpoint }
  | { type: "story.ended" };

export type SubmitInput = {
  interactionId: string;
  /** Optional guards: a mismatch means the input belongs to a previous scene/activation. */
  sceneGeneration?: number;
  activationToken?: number;
  /** Physical key code (key interactions); validated when present. */
  code?: string;
  /** Text typed or option ID chosen. */
  value?: unknown;
};

export type ExternalEvent =
  | { type: "advance"; sceneGeneration?: number }
  | { type: "animation.finished"; clipId: string; token: number }
  | { type: "audio.finished"; playbackId: string; token: number };

export type SendResult =
  | { status: "accepted" }
  /** Valid but not yet applied: paused completions, or calls made from a listener. */
  | { status: "deferred"; reason: string }
  | { status: "ignored"; reason: string }
  | { status: "rejected"; reason: string };

export type CheckpointResult =
  | { ok: true; checkpoint: Checkpoint }
  | { ok: false; reason: string };

export type RestoreResult = { ok: true } | { ok: false; reason: string; details: string[] };
