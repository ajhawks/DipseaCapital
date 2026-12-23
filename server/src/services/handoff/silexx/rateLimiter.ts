/**
 * Client-side rolling-window limiter for the documented 200 calls/min per
 * service (p18). It never waits: a call with no free slot is refused before
 * anything is sent, so a CreateOrder can't be delayed into a confusing state.
 */
export class RollingWindowLimiter {
  private readonly stamps = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Take a slot for `service`. Returns false (and takes nothing) when the window is full. */
  tryAcquire(service: string): boolean {
    const t = this.now();
    const recent = (this.stamps.get(service) ?? []).filter((s) => t - s < this.windowMs);
    if (recent.length >= this.limit) {
      this.stamps.set(service, recent);
      return false;
    }
    recent.push(t);
    this.stamps.set(service, recent);
    return true;
  }
}
