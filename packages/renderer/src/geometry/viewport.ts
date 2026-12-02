import type { VirtualViewport } from "../types.js";

export function containViewport(
  containerWidth: number,
  containerHeight: number,
  stageWidth: number,
  stageHeight: number,
  margin = 0,
): VirtualViewport {
  const width = Number.isFinite(containerWidth) ? Math.max(0, containerWidth) : 0;
  const height = Number.isFinite(containerHeight) ? Math.max(0, containerHeight) : 0;
  const inset = Number.isFinite(margin) ? Math.max(0, margin) : 0;
  const availableWidth = Math.max(0, width - inset * 2);
  const availableHeight = Math.max(0, height - inset * 2);
  if (
    !Number.isFinite(stageWidth) ||
    !Number.isFinite(stageHeight) ||
    !Number.isFinite(availableWidth) ||
    !Number.isFinite(availableHeight) ||
    stageWidth <= 0 ||
    stageHeight <= 0 ||
    availableWidth === 0 ||
    availableHeight === 0
  ) {
    return { offsetX: width / 2, offsetY: height / 2, scale: 0, width, height };
  }
  const scale = Math.min(availableWidth / stageWidth, availableHeight / stageHeight);
  return {
    offsetX: inset + (availableWidth - stageWidth * scale) / 2,
    offsetY: inset + (availableHeight - stageHeight * scale) / 2,
    scale,
    width,
    height,
  };
}
