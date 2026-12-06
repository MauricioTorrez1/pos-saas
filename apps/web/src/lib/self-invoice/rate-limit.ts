/**
 * Counts requests per visitor in fixed windows (rate limiting) for the public portal (ADR 0089). The panel is the
 * only part that sees the visitor's address, so the limit per address lives here; the core adds its own limits per
 * ticket code and the bot challenge. It is in memory: enough for one panel instance, and bounded so a flood of
 * addresses cannot exhaust it.
 */
export class FixedWindowLimiter {
  readonly #allowance: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  readonly #now: () => number;
  readonly #windows = new Map<string, { start: number; count: number }>();

  /**
   * @param allowance requests allowed per key in each window
   * @param windowMs length of a window in milliseconds
   * @param now where the time comes from; tests pass their own
   * @param maxKeys most keys kept at once
   */
  constructor(allowance: number, windowMs: number, now: () => number = Date.now, maxKeys = 10_000) {
    this.#allowance = allowance;
    this.#windowMs = windowMs;
    this.#now = now;
    this.#maxKeys = maxKeys;
  }

  /**
   * Counts one request of a key.
   *
   * @param key who asks, usually the address of the visitor
   * @returns whether the request is within the allowance
   */
  tryAcquire(key: string): boolean {
    const now = this.#now();
    const current = this.#windows.get(key);
    if (current !== undefined && now - current.start < this.#windowMs) {
      current.count += 1;
      return current.count <= this.#allowance;
    }
    if (current === undefined && this.#windows.size >= this.#maxKeys) {
      for (const [other, window] of this.#windows) {
        if (now - window.start >= this.#windowMs) {
          this.#windows.delete(other);
        }
      }
      if (this.#windows.size >= this.#maxKeys) {
        return false;
      }
    }
    this.#windows.set(key, { start: now, count: 1 });
    return true;
  }
}

/**
 * The address of the visitor, as the proxy in front of the panel reports it. Only the first address of
 * `x-forwarded-for` is the visitor's; the rest are proxies.
 *
 * @param headers the headers of the request
 * @returns the address, or `unknown` when no proxy reported one
 */
export function visitorAddress(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || headers.get('x-real-ip')?.trim() || 'unknown';
}
