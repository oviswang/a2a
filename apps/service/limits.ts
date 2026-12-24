/** Fixed one-minute windows, counted in this process. Behind N processes the effective limit is N times as high. */
export class Limiter {
  readonly #windows = new Map<string, { start: number; used: number }>()
  /** Seconds to wait, or 0 when the request may proceed. */
  hit(key: string, perMinute: number, now = Date.now()): number {
    let w = this.#windows.get(key)
    if (!w || now - w.start >= 60_000) {
      if (this.#windows.size > 50_000) for (const [k, v] of this.#windows) if (now - v.start >= 60_000) this.#windows.delete(k)
      this.#windows.set(key, w = { start: now, used: 0 })
    }
    return ++w.used > perMinute ? Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000)) : 0
  }
}
