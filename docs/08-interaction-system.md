# ICS-004 — Interaction system (`@ics/interactions`)

Reader input for a running story: click zones, key presses, free text, multiple choice and an
explicit "continue" control. The package is a thin adapter: **the runtime engine stays the only
authority**. It decides whether an answer is `accepted`, `rejected`, `ignored` or `deferred`.

## Pieces

| Piece | Role |
| --- | --- |
| `InteractionLayer` | Overlay for a `ComicStage` (receives the shared `StageGeometry`): pointer hit-testing, key routing, optional debug zones, visually hidden keyboard actions. |
| `InteractionPrompts` | Renders `TextPrompt` / `ChoicePrompt` / `KeyPrompt` for the interactions enabled in a snapshot. |
| `TextPrompt`, `ChoicePrompt`, `KeyPrompt`, `AdvanceControl` | Individual controls. |
| `useEngineHost`, `createPauseController` | Tick loop and pause reasons. |
| `hitTestClick`, `zoneToViewportQuad` | Pure geometry. |

When animations are used (ICS-005), tick with `useAnimationHost` from `@ics/animation` instead of `useEngineHost({ tick: true })`, and give `InteractionLayer` the narrative snapshot plus the geometry returned by the (visual) `ComicStage`; see `docs/09-animation-system.md`.

## Identifiers are captured, never refreshed

Every UI element carries the `ActivationRef` (`runId`, `sceneGeneration`, `interactionId`,
`activationToken`) of the snapshot it was built from. Submissions use exactly those values, so an
answer given to an old scene, an old activation (`interaction.enable` creates a new token) or an
old run is refused by the engine (or locally with `ignored: stale-run`). Prompts are keyed by the
activation, so a new activation starts with a clean form.

## One resolution per physical action

* Prompts use a ref lock: double click, Enter plus button, or two submissions in the same tick
  reach the engine once. A `rejected` answer or a pause releases the lock; `accepted`/`deferred` keep it.
* A key interaction is sent once per activation; auto-repeat, IME composition (`isComposing`,
  keyCode 229), Ctrl/Alt/Meta shortcuts and `defaultPrevented` events are ignored.
* `AdvanceControl` advances once per snapshot.
* Space/Enter pressed on a focused button, link, checkbox or ARIA button belongs to that control and
  never also resolves a narrative key interaction. Typing in inputs, textareas, selects and
  contenteditable never triggers key interactions.

## Hit-testing

Uses the same matrices as the renderer (`StageGeometry` is computed once and shared):

1. Clicks outside the virtual stage (letterbox bands, margins) are ignored.
2. Panels are visited from the topmost (`zIndex`, then declaration order) down; hidden or fully
   transparent panels are skipped.
3. The first panel containing the point is the only candidate and blocks the panels below, even if
   it has no zone there.
4. Inside it, overlapping zones resolve by declaration order. Zones are clipped to the panel.
5. Rectangle edges are inside.

Camera convention: `camera.rotation` rotates the *view*, so content turns the opposite way
(`R(-camera.rotation)`); zoom scales around the camera centre.

## Pause reasons

The controller tracks `manual` and `hidden` independently. The engine is paused while either holds
and resumed only when neither does: showing the tab never cancels a manual pause. It only resumes
pauses it caused. A new run starts unpaused (the manual reason is dropped); restarting while the tab
is hidden yields a clean run that is paused until the tab is visible again. While paused, input is
refused (`ignored: blocked`).

## Accessibility

* Click zones have a keyboard-reachable alternative (`nav[aria-label="Acciones de la escena"]`,
  visually hidden until focused).
* `ChoicePrompt` focuses the **group**, not the first option, so a Space/Enter still held from the
  previous scene cannot pick an answer; arrow keys, Home and End move into the options.
* Errors are announced with `role="alert"`; labels and answers are rendered as text, never HTML.

## Demo and tests

* `pnpm dev:interactions` / `pnpm build:interactions` — `apps/interactions-demo`, with the story in
  `projects/interactions-demo/project.json` and an overlapping, rotated test scene
  (`?mode=hit`, `hit-test.json`). Controls: size, zoom, rotation, pause/resume, show zones, restart,
  variables, generation/run, history (including `reactionMs`).
* `pnpm test` — Vitest (jsdom, `FakeClock`, real runtime) in `packages/interactions/src/tests`.
* `pnpm test:e2e` — Playwright with Chromium (`e2e/`): the full story and geometric precision
  (expected points are computed independently of the library's matrices). `?clock=manual` exposes
  `window.__icsTestClock`. Set `ICS_CHROMIUM_PATH` to use a system Chromium.

## Limits

Only Chromium is tested. Zones are rectangles in panel-local coordinates (no polygons). Touch and
screen-reader behavior has not been verified manually.
