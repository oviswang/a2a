import type { Env } from '#core/types.ts'
import { REFUSALS } from '#core/execute.ts'
import { tooMany } from './respond.ts'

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

/** Whom an address stands for. Everybody with IPv6 has at least a /64 to choose addresses from, so that counts as one. */
export function network(ip = ''): string {
  if (!ip.includes(':') || ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1)
  const [head = '', tail] = ip.split('::'), front = head ? head.split(':') : [], back = tail ? tail.split(':') : []
  return [...front, ...(tail === undefined ? [] : Array<string>(Math.max(0, 8 - front.length - back.length)).fill('0')), ...back].slice(0, 4).join(':')
}

/**
 * How much of the service one organization may use at the same moment. The database pool has ten connections: with four at most for one
 * organization, whatever it asks for and however long that takes, the others always find room. The rest of its own requests wait in line.
 */
export class Turns {
  readonly #running: number; readonly #waiting: number
  readonly #lines = new Map<string, { running: number; line: (() => void)[] }>()
  constructor(running = 4, waiting = 40) { this.#running = running; this.#waiting = waiting }
  get size(): number { return this.#lines.size }
  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    let t = this.#lines.get(key)
    if (!t) this.#lines.set(key, t = { running: 0, line: [] })
    if (t.running < this.#running) t.running++
    else if (t.line.length >= this.#waiting) throw tooMany(5)
    else await new Promise<void>((go) => t.line.push(go))       // whoever finishes hands over the place
    try { return await work() } finally {
      const next = t.line.shift()
      if (next) next(); else if (--t.running === 0) this.#lines.delete(key)
    }
  }
}

export const ALERT_AFTER = 30
/** Adds one 'access.alert' line per minute for a connection that keeps being refused. alerts.ts passes it on. */
export function watchRefusals(env: Env): Env {
  const seen = new Limiter()
  return Object.assign(Object.create(env) as Env, { log: ((event, fields = {}) => {
    env.log(event, fields)
    const id = fields['connection_id']
    if (event !== 'op.failed' || !id || !REFUSALS.has(String(fields['code']))) return
    if (seen.hit(`refused:${id}`, ALERT_AFTER) && !seen.hit(`told:${id}`, 1)) env.log('access.alert', { connection_id: id, org_id: fields['org_id'] ?? null, refused_in_a_minute: ALERT_AFTER + 1 })
  }) satisfies Env['log'] })
}
