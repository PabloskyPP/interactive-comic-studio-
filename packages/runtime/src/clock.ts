/** Monotonic millisecond clock. Only differences between readings are meaningful. */
export interface Clock {
  now(): number;
}

/** Default clock backed by `performance.now()` (monotonic, unaffected by wall-clock changes). */
export const monotonicClock: Clock = { now: () => performance.now() };

/** Manually driven clock for deterministic tests. */
export class FakeClock implements Clock {
  private current: number;

  constructor(start = 0) {
    this.current = start;
  }

  now(): number {
    return this.current;
  }

  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) throw new RangeError("A monotonic clock cannot move backwards.");
    this.current += ms;
  }
}
