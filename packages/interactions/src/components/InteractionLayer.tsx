import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import type { StageGeometry } from "@ics/renderer";
import type { EngineSnapshot, NarrativeEngine } from "@ics/runtime";
import type { Project } from "@ics/schema";
import { useKeyInteractions } from "../adapters/keyboard-adapter.js";
import { clientPoint, isPrimaryActivation } from "../adapters/pointer-adapter.js";
import {
  activationKey,
  getEnabledInteractions,
  isInputBlocked,
  submitActivation,
} from "../adapters/runtime-adapter.js";
import { hitTestClick, toClickZones, zoneToViewportQuad } from "../geometry/hit-testing.js";
import type { ClickInteraction, EnabledInteraction, InteractionOutcome } from "../types.js";

export type InteractionLayerProps = {
  engine: NarrativeEngine;
  project: Project;
  /** The snapshot the stage is rendered from. Activation identifiers are captured from it. */
  snapshot: EngineSnapshot;
  /** Geometry received from `ComicStage`'s children function: the same one used to draw. */
  geometry: StageGeometry;
  /** Route physical key presses to the enabled key interactions. Default true. */
  keyboard?: boolean;
  keyboardTarget?: EventTarget;
  /** Draw the click zones (debug aid). Never captures the pointer. */
  debug?: { showZones?: boolean; showLabels?: boolean };
  className?: string;
  style?: CSSProperties;
  onResult?: (outcome: InteractionOutcome) => void;
};

const fill: CSSProperties = { position: "absolute", inset: 0 };

const visuallyHidden: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

/**
 * Transparent layer laid over `ComicStage`. It turns primary pointer presses into at most one
 * click interaction using the renderer's own geometry, routes key presses, shows a pointer cursor
 * over live zones, optionally draws the zones, and exposes every enabled click zone as a
 * keyboard-reachable button (`<nav aria-label="Acciones de la escena">`).
 */
export function InteractionLayer({
  engine,
  project,
  snapshot,
  geometry,
  keyboard = true,
  keyboardTarget,
  debug,
  className,
  style,
  onResult,
}: InteractionLayerProps) {
  const root = useRef<HTMLDivElement>(null);
  const sent = useRef(new Set<string>());
  const [hover, setHover] = useState(false);
  const blocked = isInputBlocked(snapshot);
  const enabled = useMemo(() => getEnabledInteractions(project, snapshot), [project, snapshot]);
  const zones = useMemo(() => toClickZones(enabled), [enabled]);

  useKeyInteractions({
    engine,
    project,
    snapshot,
    enabled: keyboard,
    ...(keyboardTarget ? { target: keyboardTarget } : {}),
    ...(onResult ? { onResult } : {}),
  });

  const resolveAt = (event: { clientX: number; clientY: number }) => {
    const element = root.current;
    if (!element || blocked) return undefined;
    const rect = element.getBoundingClientRect();
    return hitTestClick(clientPoint(event), rect, geometry, zones);
  };

  const fire = (entry: EnabledInteraction) => {
    const key = activationKey(entry.activation);
    if (sent.current.has(key)) return;
    const result = submitActivation(engine, entry.activation);
    if (result.status === "accepted" || result.status === "deferred") sent.current.add(key);
    onResult?.({ activation: entry.activation, result });
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!isPrimaryActivation(event)) return;
    const hit = resolveAt(event);
    if (!hit) return;
    const entry = enabled.find(({ interaction }) => interaction.id === hit.interactionId);
    if (entry) fire(entry);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const over = !!resolveAt(event);
    if (over !== hover) setHover(over);
  };

  const clickEntries = enabled.filter(
    (entry): entry is EnabledInteraction<ClickInteraction> => entry.interaction.type === "click",
  );

  return (
    <div className={className} style={{ ...fill, pointerEvents: "none", ...style }} data-layer="interactions">
      <div
        ref={root}
        style={{ ...fill, pointerEvents: "auto", cursor: hover && !blocked ? "pointer" : "default", touchAction: "manipulation" }}
        data-role="pointer-layer"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(false)}
      />
      {debug?.showZones ? (
        <svg
          style={{ ...fill, width: "100%", height: "100%", pointerEvents: "none" }}
          aria-hidden="true"
          data-role="debug-zones"
        >
          {zones.map((zone) => {
            const quad = zoneToViewportQuad(zone, geometry);
            if (!quad) return null;
            const label = clickEntries.find(({ interaction }) => interaction.id === zone.interactionId)?.interaction.label;
            return (
              <g key={zone.interactionId} data-zone-id={zone.interactionId}>
                <polygon
                  points={quad.map((point) => `${point.x},${point.y}`).join(" ")}
                  fill="rgba(255, 64, 129, 0.25)"
                  stroke="#ff4081"
                  strokeWidth={2}
                />
                {debug.showLabels && quad[0] ? (
                  <text x={quad[0].x + 4} y={quad[0].y + 14} fill="#fff" stroke="#000" strokeWidth={0.5} fontSize={12}>
                    {label ?? zone.interactionId}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      {clickEntries.length > 0 ? (
        <nav aria-label="Acciones de la escena" style={{ ...fill, pointerEvents: "none" }} data-role="accessible-actions">
          {clickEntries.map((entry) => (
            <button
              key={activationKey(entry.activation)}
              type="button"
              style={visuallyHidden}
              data-action-id={entry.interaction.id}
              aria-disabled={blocked || undefined}
              onFocus={(event) => {
                Object.assign(event.currentTarget.style, {
                  position: "absolute",
                  left: "8px",
                  bottom: "8px",
                  width: "auto",
                  height: "auto",
                  margin: "0",
                  overflow: "visible",
                  clip: "auto",
                  pointerEvents: "auto",
                });
              }}
              onBlur={(event) => {
                Object.assign(event.currentTarget.style, {
                  position: "absolute",
                  left: "",
                  bottom: "",
                  width: "1px",
                  height: "1px",
                  margin: "-1px",
                  overflow: "hidden",
                  clip: "rect(0 0 0 0)",
                  pointerEvents: "",
                });
              }}
              onClick={() => {
                if (!blocked) fire(entry);
              }}
            >
              {entry.interaction.label}
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
