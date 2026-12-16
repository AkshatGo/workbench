/** Fixed-window counter per key. In memory: enough for one instance; put a shared store in front before scaling out. */
export class RateLimiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(
    private max: number,
    private windowMs: number,
    private now: () => number = Date.now,
  ) {}

  take(key: string): boolean {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || h.until <= t) {
      if (this.hits.size > 50_000) this.sweep(t);
      this.hits.set(key, { n: 1, until: t + this.windowMs });
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }

  private sweep(t: number): void {
    for (const [k, h] of this.hits) if (h.until <= t) this.hits.delete(k);
  }
}
