# ICS-005 — Animation system (`@ics/animation`)

Keyframe animation for a running story. The package is an **adapter** of the runtime: the engine
stays the only authority over *which* clips play and *when they finish*; `@ics/animation` only
computes interpolated values and tells the engine when a clip's duration has elapsed.

No new schema properties were added. Clips, tracks, keyframes and targets are exactly the ones of
`docs/03-data-model.md`.

## Architecture

```
engine ──commands──▶ AnimationController ──values──▶ projectVisualSnapshot ──▶ ComicStage
   ▲                       │ frame(): tick + update                             (visual snapshot)
   └──── animation.finished┘                       narrative snapshot ─────────▶ InteractionLayer
```

| Piece | Role |
| --- | --- |
| `evaluateTrack`, `evaluateClip` | Pure math. No clocks, no engine, no side effects. Usable by an editor for any cursor. |
| `createAnimationController(engine, project, { scheduler? })` | Follows `animation.play/cancel/cancelTracks`, evaluates playbacks, sends `animation.finished` once. |
| `projectVisualSnapshot(narrative, values)` | Returns a NEW snapshot with the animated values applied. |
| `previewClip(narrative, clip, timeMs)` | Editor preview: evaluate + project, without an engine. |
| `useAnimatedSnapshot(controller)` | `useSyncExternalStore` over the published view `{ narrative, visual, values }`. |
| `useAnimationHost(controller, { pauseWhenHidden? })` | React host: starts/stops the controller's single frame loop and reuses `createPauseController`. The frame scheduler is a controller option (`createAnimationController(engine, project, { scheduler })`), not a hook option. |

## Formats and evaluation

- Animable targets: panel `x y width height rotation opacity`, layer `opacity`, camera
  `x y zoom rotation`.
- Easings: `linear`, `easeIn`, `easeOut`, `easeInOut`. The easing of the **destination** keyframe
  governs the segment that ends at it. The exact keyframe value is returned at keyframe times;
  before 0 the first value, after the last keyframe the last value is kept.
- Invariants checked at runtime: first keyframe at 0 ms, strictly increasing finite times, finite
  values, known easing, no keyframe beyond the clip duration, one track per target. Invalid tracks
  are skipped and reported as diagnostics (`controller.getDiagnostics()`); `evaluateTrack` throws
  `RangeError`.
- Domain: opacity is clamped to [0, 1]. Sizes and zoom are strictly positive in the schema, so valid
  keyframe values (however small) are returned exactly as the runtime consolidates them; interpolation
  is a convex combination clamped to its segment, so it never overshoots or overflows to a non-finite
  value. Rotation is interpolated numerically (no shortest arc: 0 → 360 turns once).
- Track identity is a JSON tuple in `trackKey` (animation) and in the runtime's internal ownership
  keys (and the schema's duplicate-track check compares the whole target), so ids containing
  separators never collide.

## Logical clock and frame order

The only time source is the runtime's `activePlayMs`, which is frozen while paused. The controller
never reads `Date.now`, `performance.now` or `requestAnimationFrame` timestamps for animation math.
`animation.play` carries `atMs` (see below) and a playback's elapsed time is
`activePlayMs - atMs`, so a clip started in a later frame still begins at 0.

Each frame of the single loop does: `engine.tick()` → reconcile with the engine snapshot →
notify completed clips → publish the view. Completions are notified ordered by their finish instant
(then start order), re-reading the snapshot before each one. Because `engine.tick()` fires timers
first, a timer and a clip that expire in the same frame resolve timer-first.

## Ownership, cancellation, pause

The runtime owns track ownership: before a new `animation.play` it emits `animation.cancelTracks`
for the tracks it takes over. The controller mirrors it, so two overlapping clips keep only the
properties they still own, and a clip that lost every track keeps running until its duration but
projects nothing. `animation.cancel`, `scene.entered`, `scene.restored` and `story.ended` clear
the matching playbacks. Playbacks are keyed by `(clipId, token)` and bound to `runId` and
`sceneGeneration`, so a stale playback can never finish a newer run.

`animation.finished` is sent once per playback. `accepted` clears it; `ignored`/`rejected` drop it
(the runtime no longer expects it); `deferred` (paused or reentrant) marks it as sent, never resends
it, and keeps the final projection until the runtime consolidates it or drops it (scene change,
restart, cancellation). The runtime applies the final values of the tracks the clip still owns
to the **narrative** snapshot on `animation.finished`.

## Visual vs narrative snapshot

The narrative snapshot never changes while animating. `view.visual` is derived from it and must be
given to `ComicStage`. `InteractionLayer` takes `view.narrative` (what interactions exist) plus the
**same geometry** the stage returns, so hotspots follow the animated panels. Never pass the visual
snapshot to checkpoints or back to the engine. Checkpoints keep their semantics: they are not
stable while animations are active, so they are not saved mid-animation.

```tsx
const controller = createAnimationController(engine, project); // BEFORE engine.start()
engine.start();

function Reader() {
  const view = useAnimatedSnapshot(controller);
  useAnimationHost(controller); // instead of useEngineHost({ tick: true })
  return (
    <ComicStage project={project} snapshot={view.visual} resolveAsset={resolve}>
      {(geometry) => <InteractionLayer engine={engine} project={project} snapshot={view.narrative} geometry={geometry} />}
    </ComicStage>
  );
}
```

Use exactly one tick loop per game: either `useAnimationHost` or `useEngineHost({ tick: true })`,
never both. Start/stop are idempotent, so React StrictMode double effects are safe.
`controller.dispose()` unsubscribes and never sends `animation.finished`.

## Late attachment

A controller created after `engine.start()` cannot know the start instant of clips already active.
They are exposed in `controller.getUnmanaged()`, are not projected and are never finished by the
controller. Install the controller before starting the engine.

## Runtime change: `atMs`

The `animation.play` command gained `atMs: number`, the `activePlayMs` at which the engine started
the playback. It is the only change to `@ics/runtime` (plus the tests that assert the command shape).
Without it an adapter could not recover the exact logical start instant when frames are coarse.

## Editor preview

`previewClip(narrative, clip, timeMs)` and `evaluateClip(clip, timeMs)` are pure and independent of
any running playback; they never send anything to an engine.

## Demo and verification

```powershell
pnpm dev:animation      # six sequences: move, fade, scale/rotate, camera, overlap, hotspot
pnpm build:animation
pnpm test               # math, projection, controller, integration (Vitest)
pnpm test:e2e           # Playwright; the demo accepts ?clock=manual with window.__icsTestClock
```

Windows without a global Corepack: see the README section "Para ejecutar programa en local", e.g.
`& "$env:LOCALAPPDATA\ics-tools\node_modules\.bin\corepack.cmd" pnpm --filter animation-demo dev`.

## Limitations

No Bézier or spring easing, no color/string tracks, no mid-animation saves, no editor UI.
