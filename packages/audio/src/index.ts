export type {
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
  BackendPlayOptions,
  ResourceResolver,
} from "./types.js";

export { createAudioController, type AudioControllerOptions } from "./core/audio-controller.js";
export {
  createAssetResourceResolver,
  type AssetResourceResolverOptions,
} from "./core/resource-resolver.js";
export { createWebAudioBackend, type WebAudioBackendOptions } from "./adapters/web-audio-backend.js";
export { useAudioHost, type AudioHostHandle, type AudioHostOptions } from "./adapters/runtime-adapter.js";
