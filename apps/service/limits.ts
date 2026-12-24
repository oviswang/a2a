import type { Env } from '#core/types.ts'
import { REFUSALS } from '#core/execute.ts'

const WINDOW = 60_000, MAX_KEYS = 50_000
/** Fixed one-minute windows, counted in this process. Behind N processes the effective limit is N times as high. */
export class Limiter {
  /** Oldest window first: a new window always goes to the end, so expired ones are found without a scan. */
  readonly #windows = new Map<string, { start: number; used: number }>()
  get size(): number { return this.#windows.size }
  /** Counts `n` requests. Returns the seconds to wait, or 0 when they may proceed. */
  hit(key: string, perMinute: number, now = Date.now(), n = 1): number {
    let w = this.#windows.get(key)
    if (!w || now - w.start >= WINDOW) {
      this.#windows.delete(key)
      for (const [k, v] of this.#windows) { if (now - v.start < WINDOW && this.#windows.size < MAX_KEYS) break; this.#windows.delete(k) }
      this.#windows.set(key, w = { start: now, used: 0 })
    }
    w.used += n
    return w.used > perMinute ? this.#left(w.start, now) : 0
  }
  /** Seconds to wait if the limit is already used up. Counts nothing and stores nothing. */
  full(key: string, perMinute: number, now = Date.now()): number {
    const w = this.#windows.get(key)
    return w && now - w.start < WINDOW && w.used >= perMinute ? this.#left(w.start, now) : 0
  }
  #left(start: number, now: number): number { return Math.max(1, Math.ceil((start + WINDOW - now) / 1000)) }
}

export const ALERT_AFTER = 30
/** Adds one 'access.alert' line per minute for a connection that keeps being refused. Something outside has to watch the log for it. */
export function watchRefusals(env: Env): Env {
  const seen = new Limiter()
  return Object.assign(Object.create(env) as Env, { log: ((event, fields = {}) => {
    env.log(event, fields)
    const id = fields['connection_id']
    if (event !== 'op.failed' || !id || !REFUSALS.has(String(fields['code']))) return
    if (seen.hit(`refused:${id}`, ALERT_AFTER) && !seen.hit(`told:${id}`, 1)) env.log('access.alert', { connection_id: id, org_id: fields['org_id'] ?? null, refused_in_a_minute: ALERT_AFTER + 1 })
  }) satisfies Env['log'] })
}
