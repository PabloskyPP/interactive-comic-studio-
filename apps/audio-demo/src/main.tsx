import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createEngine } from "@ics/runtime";
import { validateProject } from "@ics/schema";
import {
  createAssetResourceResolver,
  createAudioController,
  createWebAudioBackend,
  useAudioHost,
  type AudioChannel,
} from "@ics/audio";
import projectData from "../../../projects/audio-demo/project.json";

const validation = validateProject(projectData);
if (!validation.valid || !validation.project) {
  throw new Error(`Invalid demo project: ${validation.diagnostics.map(({ message }) => message).join("; ")}`);
}
const project = validation.project;
const engine = createEngine(project);
const assetUrl = (path: string) => new URL(path, window.location.origin + "/").href;
const controller = createAudioController(engine, {
  assets: project.assets,
  backend: createWebAudioBackend(),
  resolver: createAssetResourceResolver({ baseUrl: window.location.origin + "/" }),
  onDiagnostic: (diagnostic) => {
    window.dispatchEvent(new CustomEvent("audio-demo-error", { detail: diagnostic.message }));
  },
});
const channels: AudioChannel[] = ["music", "ambience", "effects", "voice"];
const samples = [
  { id: "music-a", assetId: "music", label: "Music A", channel: "music", loop: true },
  { id: "music-b", assetId: "music-alt", label: "Music B", channel: "music", loop: true },
  { id: "ambience", assetId: "ambience", label: "Ambience", channel: "ambience", loop: true },
  { id: "chime", assetId: "chime", label: "Chime", channel: "effects", loop: false },
  { id: "voice-placeholder", assetId: "voice-placeholder", label: "Voice-channel tone", channel: "voice", loop: false },
] as const;

function Demo() {
  useAudioHost(controller, { pauseWhenHidden: true });
  const [story, setStory] = useState(() => engine.getSnapshot());
  const [audio, setAudio] = useState(() => controller.getSnapshot());
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const mounted = useRef(false);
  const effectSequence = useRef(0);
  const cancelCrossfade = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    mounted.current = true;
    const unsubscribeEngine = engine.subscribe(setStory);
    const unsubscribeAudio = controller.subscribe(setAudio);
    setStory(engine.getSnapshot());
    setAudio(controller.getSnapshot());
    const onError = (event: Event) => setError((event as CustomEvent<string>).detail);
    window.addEventListener("audio-demo-error", onError);
    return () => {
      mounted.current = false;
      cancelCrossfade.current?.();
      cancelCrossfade.current = undefined;
      unsubscribeEngine();
      unsubscribeAudio();
      window.removeEventListener("audio-demo-error", onError);
    };
  }, []);

  const enableAudio = (startStory: boolean) => {
    setError("");
    setStarting(true);
    let unlocking: Promise<void>;
    try {
      // Call unlock in the gesture handler, before awaiting anything.
      unlocking = controller.unlock();
    } catch (reason) {
      setError(`Could not enable audio: ${reason instanceof Error ? reason.message : String(reason)}`);
      setStarting(false);
      return;
    }
    void unlocking.then(() => {
      if (mounted.current && startStory) engine.start();
    }).catch((reason: unknown) => {
      if (mounted.current) setError(`Could not enable audio: ${reason instanceof Error ? reason.message : String(reason)}`);
    }).finally(() => {
      if (mounted.current) setStarting(false);
    });
  };
  const run = (action: () => void) => {
    try {
      setError("");
      action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const crossfadeMusic = () => run(() => {
    cancelCrossfade.current?.();
    controller.stopPlayback("sample-music-b");
    controller.play({ assetId: "music-alt", playbackId: "sample-music-b", channel: "music", loop: true });
    // Set the target before decoding completes; the backend starts the new track silent.
    controller.fade("sample-music-b", 0, 0);
    const unsubscribe = controller.subscribe(() => {
      const status = controller.getPlaybackStatus("sample-music-b");
      if (status === "loading" || status === "paused" || status === "blocked") return;
      unsubscribe();
      cancelCrossfade.current = undefined;
      if (status === "playing" && controller.getPlaybackStatus("sample-music-a") === "playing") {
        controller.crossfade("sample-music-a", "sample-music-b", 1000);
      } else {
        setError("Could not crossfade: both music tracks must be available and playing.");
      }
    });
    cancelCrossfade.current = unsubscribe;
  });
  const scene = project.scenes.find((item) => item.id === story.sceneId);
  const panel = project.panels.find((item) => item.id === scene?.instances[0]?.panelId);
  const image = project.assets.find((item) => item.id === panel?.layers[0]?.assetId);

  return (
    <main>
      <header>
        <h1>{project.manifest.title}</h1>
        <p>Explore a short story and its independent audio mixer.</p>
        <p><strong>Voice limitation:</strong> No recorded human voice is included. The voice channel uses a non-speech tone; the story text below is the narration.</p>
      </header>

      <section aria-labelledby="story-heading">
        <h2 id="story-heading">Story</h2>
        <div className="story-actions">
          <button type="button" onClick={() => enableAudio(true)} disabled={starting}>{story.status === "idle" ? "Enable audio and start" : "Restart story"}</button>
          {story.status !== "idle" && <button type="button" onClick={() => enableAudio(false)} disabled={starting}>Enable audio again</button>}
          <button type="button" onClick={() => engine.pause()} disabled={story.status !== "running" || story.paused}>Pause</button>
          <button type="button" onClick={() => engine.resume()} disabled={story.status !== "running" || !story.paused}>Resume</button>
          <button type="button" onClick={() => engine.send({ type: "advance", sceneGeneration: story.sceneGeneration })} disabled={story.status !== "running" || story.paused}>Continue story</button>
        </div>
        <p role="status">Scene: <span data-testid="scene">{story.sceneId ?? "not started"}</span> · <span data-testid="story-status">{story.paused ? "paused" : story.status}</span></p>
        <p data-testid="voice-finished">Voice cue completed: {story.variables["voice-finished"] ? "yes" : "no"}</p>
        {panel && image && (
          <figure>
            <img src={assetUrl(image.path)} alt={story.sceneId === "pier" ? "A pier in the fog" : "A glowing lantern"} />
            <figcaption>{panel.bubbles.map((bubble) => bubble.text).join(" ")}</figcaption>
          </figure>
        )}
        {story.status === "ended" && <p>The end.</p>}
      </section>

      <section aria-labelledby="mixer-heading">
        <h2 id="mixer-heading">Mixer</h2>
        <label className="slider">Master volume <output>{Math.round(audio.volume * 100)}%</output>
          <input type="range" min="0" max="1" step="0.05" value={audio.volume} onChange={(event) => controller.setVolume(Number(event.target.value))} />
        </label>
        <label><input type="checkbox" checked={audio.muted} onChange={(event) => controller.setMuted(event.target.checked)} /> Mute all</label>
        <div className="channels">
          {channels.map((channel) => (
            <fieldset key={channel}>
              <legend>{channel}</legend>
              <label className="slider">Volume <output>{Math.round(audio.channelVolumes[channel] * 100)}%</output>
                <input aria-label={`${channel} volume`} type="range" min="0" max="1" step="0.05" value={audio.channelVolumes[channel]} onChange={(event) => controller.setChannelVolume(channel, Number(event.target.value))} />
              </label>
              <label><input aria-label={`Mute ${channel}`} type="checkbox" checked={audio.channelMuted[channel]} onChange={(event) => controller.setChannelMuted(channel, event.target.checked)} /> Mute {channel}</label>
            </fieldset>
          ))}
        </div>
      </section>

      <section aria-labelledby="samples-heading">
        <h2 id="samples-heading">Individual sounds</h2>
        <p>Play or stop a sample independently of the story. Fade lowers its volume over one second. Music A and B are separate tracks.</p>
        <ul className="samples">
          {samples.map((sample) => {
            const id = `sample-${sample.id}`;
            const status = controller.getPlaybackStatus(id);
            return (
              <li key={id}>
                <strong>{sample.label}</strong> <span data-testid={`${id}-status`}>{status ?? "not played"}</span>
                <div>
                  <button type="button" disabled={story.status === "idle"} onClick={() => run(() => { controller.play({ ...sample, playbackId: id }); })}>Play {sample.label}</button>
                  <button type="button" onClick={() => run(() => controller.stopPlayback(id))}>Stop {sample.label}</button>
                  <button type="button" onClick={() => run(() => controller.fade(id, 0, 1000))}>Fade {sample.label}</button>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="story-actions">
          <button type="button" disabled={controller.getPlaybackStatus("sample-music-a") !== "playing"} onClick={crossfadeMusic}>Crossfade Music A to Music B</button>
          <button type="button" disabled={story.status === "idle"} onClick={() => run(() => { controller.play({ assetId: "chime", playbackId: `effect-${++effectSequence.current}`, channel: "effects" }); })}>Play overlapping chime</button>
          <button type="button" onClick={() => run(() => {
            audio.playbacks.filter((playback) => playback.playbackId.startsWith("effect-")).forEach((playback) => controller.stopPlayback(playback.playbackId));
          })}>Stop overlapping chimes</button>
        </div>
      </section>

      <section aria-labelledby="playback-heading">
        <h2 id="playback-heading">Playback status</h2>
        <p>Audio context: <span data-testid="audio-context">{audio.contextState}</span> · {audio.unlocked ? "unlocked" : "locked"}</p>
        <ul data-testid="playbacks">
          {audio.playbacks.map((playback) => <li key={`${playback.playbackId}-${playback.token}`} data-playback-id={playback.playbackId}>{playback.playbackId} · {playback.channel} · {playback.scope} · {playback.status}</li>)}
        </ul>
      </section>
      {error && <p role="alert">{error}</p>}
      <style>{`
        * { box-sizing: border-box; }
        body { margin: 0; background: #101d2d; color: #f5f7fb; font: 16px/1.5 system-ui, sans-serif; }
        main { max-width: 1000px; margin: auto; padding: 1.5rem; display: grid; gap: 1rem; }
        section { background: #1b2c40; padding: 1rem; border-radius: .6rem; }
        h1, h2 { margin: 0 0 .5rem; }
        p { margin: .5rem 0; }
        button { padding: .5rem .75rem; background: #e8f4ff; color: #102035; border: 0; border-radius: .3rem; font: inherit; cursor: pointer; }
        button:disabled { opacity: .5; cursor: not-allowed; }
        :focus-visible { outline: 3px solid #ffdc72; outline-offset: 3px; }
        .story-actions, .samples li div { display: flex; flex-wrap: wrap; gap: .5rem; }
        figure { margin: 1rem 0 0; max-width: 800px; }
        figure img { display: block; width: 100%; height: auto; border-radius: .3rem; }
        figcaption { padding: .5rem 0; font-size: 1.1rem; }
        .channels { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: .5rem; margin-top: .75rem; }
        fieldset { border: 1px solid #8295a9; border-radius: .3rem; }
        legend { text-transform: capitalize; }
        .slider { display: grid; gap: .25rem; max-width: 250px; }
        input[type=range] { width: 100%; }
        .samples { padding: 0; list-style: none; display: grid; gap: .75rem; }
        .samples li div { margin-top: .25rem; }
        [role=alert] { padding: .75rem; background: #6b2020; }
      `}</style>
    </main>
  );
}

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) controller.dispose();
});
createRoot(document.getElementById("root")!).render(<StrictMode><Demo /></StrictMode>);
