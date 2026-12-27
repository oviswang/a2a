import type { Env } from '#core/types.ts'
import { AppError, BUSY } from '#core/errors.ts'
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

/** Connections to the database. The work below may hold eight of them at most; signing in, tokens, /readyz and the sweeps share the rest. */
export const CONNECTIONS = 12
/**
 * How much of the service may be in use at the same moment: four things at a time for one person, four for one organization, whatever they
 * ask for and however long that takes, and eight in all. The rest waits in line, and is told to come back when the line is long or slow.
 */
export class Turns {
  readonly #o: { each: number; all: number; line: number; waitMs: number }; readonly #refused: (key: string) => void
  readonly #places = new Map<string, { running: number; line: (() => void)[] }>()
  /** `refused` hears for whom there was no place: a key, or 'all'. */
  constructor(refused: (key: string) => void = () => {}, o: { each?: number; all?: number; line?: number; waitMs?: number } = {}) { this.#refused = refused; this.#o = { each: 4, all: 8, line: 40, waitMs: 20_000, ...o } }
  get size(): number { return this.#places.size }
  /** Name the person before the organization: whoever waits for the second place keeps the first, and that should only cost them. `latest`: when to stop waiting, if that is sooner. */
  async run<T>(keys: readonly string[], work: () => Promise<T>, latest = Infinity): Promise<T> {
    const held: string[] = [], until = Math.min(Date.now() + this.#o.waitMs, latest)
    try {
      for (const k of [...keys, 'all']) { await this.#take(k, until); held.push(k) }
      return await work()
    } finally { for (const k of held.reverse()) this.#free(k) }
  }
  async #take(key: string, until: number): Promise<void> {
    const most = key === 'all' ? this.#o.all : this.#o.each
    let p = this.#places.get(key)
    if (!p) this.#places.set(key, p = { running: 0, line: [] })
    if (p.running < most) { p.running++; return }
    const { line } = p
    if (line.length >= this.#o.line * (key === 'all' ? 3 : 1)) { this.#refused(key); throw tooMany(5) }
    await new Promise<void>((go, no) => {                        // whoever finishes hands over the place
      const mine = () => { clearTimeout(timer); go() }
      const timer = setTimeout(() => { line.splice(line.indexOf(mine), 1); this.#refused(key); no(new AppError('UNAVAILABLE', BUSY)) }, Math.max(0, until - Date.now()))
      line.push(mine)
    })
  }
  #free(key: string): void {
    const p = this.#places.get(key)!, next = p.line.shift()
    if (next) next(); else if (--p.running === 0) this.#places.delete(key)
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
