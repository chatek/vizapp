/** Bounded insertion-ordered cache for deterministic renders. */

export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(private readonly limit: number) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    if (this.limit === 0) return;
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }
}

/** Fixed-window per-IP limiter; the window closes on the first request of each minute. */
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; windowStart: number }>();

  constructor(
    private readonly limitPerMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns true when the request is allowed. */
  take(key: string): boolean {
    if (this.limitPerMinute <= 0) return true;
    const now = this.now();
    const windowStart = Math.floor(now / 60_000) * 60_000;
    const bucket = this.buckets.get(key);
    if (bucket === undefined || bucket.windowStart !== windowStart) {
      this.buckets.set(key, { count: 1, windowStart });
      if (this.buckets.size > 10_000) this.sweep(windowStart);
      return true;
    }
    if (bucket.count >= this.limitPerMinute) return false;
    bucket.count++;
    return true;
  }

  private sweep(windowStart: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.windowStart !== windowStart) this.buckets.delete(key);
    }
  }
}
