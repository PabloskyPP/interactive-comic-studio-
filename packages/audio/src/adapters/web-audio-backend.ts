import type { Asset } from "@ics/schema";
import type {
  AudioBackend,
  AudioHandle,
  AudioResource,
  AudioResourceSource,
  BackendPlayOptions,
} from "../types.js";

type WebAudioContext = AudioContext;
type WebAudioBuffer = AudioBuffer;

export type WebAudioBackendOptions = {
  /** Allows deterministic tests and custom AudioContext implementations. */
  createContext?: () => WebAudioContext;
  fetch?: typeof fetch;
};

type WebAudioHandle = {
  source: AudioBufferSourceNode;
  gain: GainNode;
  stopped: boolean;
  startAt: number;
  offset: number;
  duration: number;
  loop: boolean;
};

function defaultContext(): WebAudioContext {
  const AudioContextConstructor =
    globalThis.AudioContext ??
    (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextConstructor) throw new Error("Web Audio is not available in this environment.");
  return new AudioContextConstructor();
}

async function toArrayBuffer(
  source: AudioResourceSource,
  fetcher: typeof fetch | undefined,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return source;
  if (typeof Blob !== "undefined" && source instanceof Blob) return source.arrayBuffer();
  if (!fetcher) throw new Error("fetch is not available to load the audio resource.");
  const request = source instanceof URL ? source.href : (source as string);
  const response = await fetcher(request, signal ? { signal } : undefined);
  if (!response.ok) throw new Error(`Unable to load audio resource (${response.status}).`);
  return response.arrayBuffer();
}

/**
 * Web Audio implementation. Context creation is lazy so importing this package is safe in Node,
 * SSR, and test environments without browser globals.
 */
export function createWebAudioBackend(options: WebAudioBackendOptions = {}): AudioBackend {
  const fetcher = options.fetch ?? globalThis.fetch?.bind(globalThis);
  let context: WebAudioContext | undefined;
  let output: DynamicsCompressorNode | undefined;
  const handles = new Set<WebAudioHandle>();
  const getContext = (): WebAudioContext => {
    if (!context) context = (options.createContext ?? defaultContext)();
    return context;
  };
  const getOutput = (): DynamicsCompressorNode => {
    if (!output) {
      const current = getContext();
      const compressor = current.createDynamicsCompressor();
      compressor.threshold.value = -12;
      compressor.knee.value = 6;
      compressor.ratio.value = 12;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.25;
      compressor.connect(current.destination);
      output = compressor;
    }
    return output;
  };

  return {
    async unlock() {
      const current = getContext();
      // This call is intentionally made synchronously in the gesture's call stack.
      if (current.state !== "running") await current.resume();
      if (current.state !== "running") throw new Error("AudioContext remains suspended after unlock.");
    },
    async load(source: AudioResourceSource, _asset: Asset, signal?: AbortSignal): Promise<AudioResource> {
      const bytes = await toArrayBuffer(source, fetcher, signal);
      if (signal?.aborted) throw new DOMException("Audio load cancelled.", "AbortError");
      const buffer = (await getContext().decodeAudioData(bytes.slice(0))) as WebAudioBuffer;
      if (signal?.aborted) throw new DOMException("Audio load cancelled.", "AbortError");
      return buffer;
    },
    play(resource: AudioResource, playOptions: BackendPlayOptions): AudioHandle {
      const current = getContext();
      const source = current.createBufferSource();
      const gain = current.createGain();
      const buffer = resource as WebAudioBuffer;
      source.buffer = buffer;
      source.loop = playOptions.loop;
      gain.gain.value = playOptions.volume;
      source.connect(gain);
      gain.connect(getOutput());
      const handle: WebAudioHandle = {
        source,
        gain,
        stopped: false,
        startAt: current.currentTime,
        offset: 0,
        duration: buffer.duration,
        loop: playOptions.loop,
      };
      handles.add(handle);
      source.onended = () => {
        handles.delete(handle);
        if (handle.stopped) return;
        handle.offset = Math.min(Math.max(0, current.currentTime - handle.startAt), handle.duration);
        handle.stopped = true;
        source.disconnect();
        gain.disconnect();
        playOptions.onEnded();
      };
      source.start();
      return handle;
    },
    setGain(handle: AudioHandle, volume: number) {
      const voice = handle as WebAudioHandle;
      if (voice.stopped) return;
      const now = getContext().currentTime;
      const parameter = voice.gain.gain;
      parameter.cancelScheduledValues(now);
      parameter.setValueAtTime(volume, now);
    },
    fade(handle: AudioHandle, volume: number, durationMs: number) {
      const voice = handle as WebAudioHandle;
      if (voice.stopped) return;
      const now = getContext().currentTime;
      const parameter = voice.gain.gain;
      parameter.cancelScheduledValues(now);
      parameter.setValueAtTime(parameter.value, now);
      parameter.linearRampToValueAtTime(volume, now + durationMs / 1000);
    },
    getPosition(handle: AudioHandle) {
      const voice = handle as WebAudioHandle;
      if (voice.stopped) return voice.offset;
      const elapsed = Math.max(0, getContext().currentTime - voice.startAt);
      const position = voice.offset + elapsed;
      return voice.loop && voice.duration > 0 ? position % voice.duration : Math.min(position, voice.duration);
    },
    getState() {
      return context?.state ?? "unavailable";
    },
    stop(handle: AudioHandle) {
      const voice = handle as WebAudioHandle;
      if (voice.stopped) return;
      voice.stopped = true;
      voice.source.onended = null;
      handles.delete(voice);
      try {
        voice.source.stop();
      } catch {
        // A source can finish between checking its state and calling stop().
      }
      voice.source.disconnect();
      voice.gain.disconnect();
    },
    release(_resource: AudioResource) {
      // AudioBuffer has no explicit disposal API; removing references releases it for collection.
    },
    async pause() {
      if (context?.state === "running") await context.suspend();
    },
    async resume() {
      if (context?.state === "suspended") await context.resume();
    },
    async dispose() {
      for (const handle of [...handles]) {
        handle.stopped = true;
        handle.source.onended = null;
        try {
          handle.source.stop();
        } catch {
          // A source can finish between checking its state and calling stop().
        }
        handle.source.disconnect();
        handle.gain.disconnect();
        handles.delete(handle);
      }
      output?.disconnect();
      output = undefined;
      if (context && context.state !== "closed") await context.close();
      context = undefined;
    },
  };
}
