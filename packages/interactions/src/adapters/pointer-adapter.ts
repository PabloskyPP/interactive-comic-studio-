import type { Point } from "../types.js";

/** Only the primary button of the primary pointer activates; secondary buttons and extra touches do not. */
export function isPrimaryActivation(event: { button: number; isPrimary?: boolean }): boolean {
  return event.button === 0 && event.isPrimary !== false;
}

export function clientPoint(event: { clientX: number; clientY: number }): Point {
  return { x: event.clientX, y: event.clientY };
}
