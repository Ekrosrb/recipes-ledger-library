// In-memory rate limits, per function instance (D38 §2.6). Nothing is stored anywhere else.

/** `perMinute` calls a minute, in a bucket that holds one minute of calls. */
export class CallLimiter {
  readonly #perMinute: number;
  #tokens: number;
  #at: number | undefined;

  constructor(perMinute: number) {
    this.#perMinute = perMinute;
    this.#tokens = perMinute;
  }

  take(nowMs: number): boolean {
    if (this.#at !== undefined) {
      const refill = ((nowMs - this.#at) * this.#perMinute) / 60_000;
      if (refill > 0) this.#tokens = Math.min(this.#perMinute, this.#tokens + refill);
    }
    this.#at = nowMs;
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }
}

/** At most `max` hits per key in `windowMs`. Remembers the `keys` most recently used keys. */
export class KeyLimiter {
  readonly #max: number;
  readonly #windowMs: number;
  readonly #keys: number;
  readonly #hits = new Map<string, number[]>();

  constructor(max: number, windowMs: number, keys: number) {
    this.#max = max;
    this.#windowMs = windowMs;
    this.#keys = keys;
  }

  get size(): number {
    return this.#hits.size;
  }

  hit(key: string, nowMs: number): boolean {
    const recent = (this.#hits.get(key) ?? []).filter((t) => nowMs - t < this.#windowMs);
    this.#hits.delete(key);
    const allowed = recent.length < this.#max;
    if (allowed) recent.push(nowMs);
    this.#hits.set(key, recent);
    if (this.#hits.size > this.#keys) this.#hits.delete(this.#hits.keys().next().value as string);
    return allowed;
  }
}

export interface Limits {
  /** health and session, all callers together */
  calls: CallLimiter;
  /** sessions per uid */
  perUid: KeyLimiter;
}

export const newLimits = (): Limits => ({
  calls: new CallLimiter(30),
  perUid: new KeyLimiter(6, 10 * 60_000, 1000),
});
