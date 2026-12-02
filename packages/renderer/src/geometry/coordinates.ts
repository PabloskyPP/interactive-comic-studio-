import type { Camera, Transform } from "@ics/schema";
import type { VirtualViewport } from "../types.js";
import {
  cameraMatrix,
  invertMatrix,
  multiplyMatrices,
  panelMatrix,
  scaleMatrix,
  transformPoint,
  translationMatrix,
  type Matrix3,
  type Point,
} from "./matrices.js";

export type ClientRect = { left: number; top: number };

export function viewportMatrix(viewport: VirtualViewport): Matrix3 {
  return multiplyMatrices(
    translationMatrix(viewport.offsetX, viewport.offsetY),
    scaleMatrix(viewport.scale),
  );
}

export function clientToViewport(point: Point, rect: ClientRect): Point {
  return { x: point.x - rect.left, y: point.y - rect.top };
}

export function viewportToStage(point: Point, viewport: VirtualViewport): Point | undefined {
  const inverse = invertMatrix(viewportMatrix(viewport));
  return inverse ? transformPoint(inverse, point) : undefined;
}

export function stageToViewport(point: Point, viewport: VirtualViewport): Point {
  return transformPoint(viewportMatrix(viewport), point);
}

export function clientToStage(
  point: Point,
  rect: ClientRect,
  viewport: VirtualViewport,
): Point | undefined {
  return viewportToStage(clientToViewport(point, rect), viewport);
}

export function panelToViewportMatrix(
  transform: Transform,
  panelWidth: number,
  panelHeight: number,
  camera: Camera,
  stageWidth: number,
  stageHeight: number,
  viewport: VirtualViewport,
): Matrix3 {
  return multiplyMatrices(
    multiplyMatrices(
      viewportMatrix(viewport),
      cameraMatrix(camera, stageWidth, stageHeight),
    ),
    panelMatrix(transform, panelWidth, panelHeight),
  );
}

export function viewportToPanel(
  point: Point,
  transform: Transform,
  panelWidth: number,
  panelHeight: number,
  camera: Camera,
  stageWidth: number,
  stageHeight: number,
  viewport: VirtualViewport,
): Point | undefined {
  const inverse = invertMatrix(
    panelToViewportMatrix(
      transform,
      panelWidth,
      panelHeight,
      camera,
      stageWidth,
      stageHeight,
      viewport,
    ),
  );
  return inverse ? transformPoint(inverse, point) : undefined;
}

export function clientToPanel(
  point: Point,
  rect: ClientRect,
  transform: Transform,
  panelWidth: number,
  panelHeight: number,
  camera: Camera,
  stageWidth: number,
  stageHeight: number,
  viewport: VirtualViewport,
): Point | undefined {
  return viewportToPanel(
    clientToViewport(point, rect),
    transform,
    panelWidth,
    panelHeight,
    camera,
    stageWidth,
    stageHeight,
    viewport,
  );
}

export function panelToClient(
  point: Point,
  rect: ClientRect,
  transform: Transform,
  panelWidth: number,
  panelHeight: number,
  camera: Camera,
  stageWidth: number,
  stageHeight: number,
  viewport: VirtualViewport,
): Point {
  const viewportPoint = transformPoint(
    panelToViewportMatrix(
      transform,
      panelWidth,
      panelHeight,
      camera,
      stageWidth,
      stageHeight,
      viewport,
    ),
    point,
  );
  return { x: viewportPoint.x + rect.left, y: viewportPoint.y + rect.top };
}
