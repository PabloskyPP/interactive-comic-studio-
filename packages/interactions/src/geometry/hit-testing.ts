import {
  clientToPanel,
  clientToStage,
  panelToViewportMatrix,
  stableInstanceOrder,
  transformPoint,
  type StageGeometry,
} from "@ics/renderer";
import type { PanelInstance, Rect } from "@ics/schema";
import type { ClickInteraction, EnabledInteraction, Point } from "../types.js";

/** A currently enabled rectangular click zone, in the local coordinates of its panel instance. */
export type ClickZoneCandidate = {
  interactionId: string;
  instanceId: string;
  zone: Rect;
  /** Declaration order inside the scene; the tie-breaker between overlapping zones. */
  order: number;
};

/** Rectangles are closed: points exactly on an edge are inside. */
export function pointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

/** Intersection of a zone with the local bounds of its panel; `undefined` when empty. */
export function clipRectToBounds(rect: Rect, width: number, height: number): Rect | undefined {
  const left = Math.max(rect.x, 0);
  const top = Math.max(rect.y, 0);
  const right = Math.min(rect.x + rect.width, width);
  const bottom = Math.min(rect.y + rect.height, height);
  if (!(right > left) || !(bottom > top)) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function isInstanceInteractive(instance: PanelInstance): boolean {
  return instance.transform.visible && instance.transform.opacity > 0;
}

/** True when the client point lies inside the virtual stage (not in the letterbox bands/margins). */
export function isInsideVirtualStage(
  client: Point,
  rect: { left: number; top: number },
  geometry: StageGeometry,
): boolean {
  const stage = clientToStage(client, rect, geometry.viewport);
  return !!stage && pointInRect(stage, { x: 0, y: 0, width: geometry.stageWidth, height: geometry.stageHeight });
}

/**
 * Resolves at most one click zone for a client point, using exactly the matrices the renderer
 * uses to draw. Panels are visited from the visually topmost (highest zIndex, then latest
 * declaration) downwards. The first visible panel whose rectangle contains the point is the only
 * candidate: it blocks all panels below it, even if none of its zones contains the point.
 * Inside that panel, overlapping zones are resolved by declaration order (lowest `order` wins).
 */
export function hitTestClick(
  client: Point,
  rect: { left: number; top: number },
  geometry: StageGeometry,
  zones: readonly ClickZoneCandidate[],
): ClickZoneCandidate | undefined {
  if (!isInsideVirtualStage(client, rect, geometry)) return undefined;
  const bottomToTop = stableInstanceOrder(geometry.instances);
  for (let index = bottomToTop.length - 1; index >= 0; index -= 1) {
    const instance = bottomToTop[index];
    if (!instance || !isInstanceInteractive(instance)) continue;
    const size = geometry.panelSizes.get(instance.panelId);
    if (!size) continue;
    const local = clientToPanel(
      client,
      rect,
      instance.transform,
      size.width,
      size.height,
      geometry.camera,
      geometry.stageWidth,
      geometry.stageHeight,
      geometry.viewport,
    );
    if (!local || !pointInRect(local, { x: 0, y: 0, width: size.width, height: size.height })) continue;
    return zones
      .filter((candidate) => candidate.instanceId === instance.id)
      .sort((a, b) => a.order - b.order)
      .find((candidate) => {
        const clipped = clipRectToBounds(candidate.zone, size.width, size.height);
        return !!clipped && pointInRect(local, clipped);
      });
  }
  return undefined;
}

/**
 * Corners (clockwise from top-left) of a zone, clipped to its panel, in container-relative
 * viewport coordinates. Used by the debug overlay; derived from the same matrices as hit-testing.
 */
export function zoneToViewportQuad(candidate: ClickZoneCandidate, geometry: StageGeometry): Point[] | undefined {
  const instance = geometry.instances.find(({ id }) => id === candidate.instanceId);
  if (!instance || !isInstanceInteractive(instance)) return undefined;
  const size = geometry.panelSizes.get(instance.panelId);
  if (!size) return undefined;
  const clipped = clipRectToBounds(candidate.zone, size.width, size.height);
  if (!clipped) return undefined;
  const matrix = panelToViewportMatrix(
    instance.transform,
    size.width,
    size.height,
    geometry.camera,
    geometry.stageWidth,
    geometry.stageHeight,
    geometry.viewport,
  );
  return [
    { x: clipped.x, y: clipped.y },
    { x: clipped.x + clipped.width, y: clipped.y },
    { x: clipped.x + clipped.width, y: clipped.y + clipped.height },
    { x: clipped.x, y: clipped.y + clipped.height },
  ].map((corner) => transformPoint(matrix, corner));
}

/** Click zones of the currently enabled click interactions, in the scene declaration order. */
export function toClickZones(enabled: readonly EnabledInteraction[]): ClickZoneCandidate[] {
  const zones: ClickZoneCandidate[] = [];
  for (const entry of enabled) {
    if (entry.interaction.type !== "click") continue;
    const interaction: ClickInteraction = entry.interaction;
    zones.push({
      interactionId: interaction.id,
      instanceId: interaction.instanceId,
      zone: interaction.zone,
      order: entry.order,
    });
  }
  return zones;
}
