/**
 * The only file here that can reach the network. Every request is listed for the person by name,
 * field and size; never by content. `times` counts repeats. One origin is allowed: the service the person connected to.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export class Offline extends Error { constructor() { super('offline'); this.code = 'OFFLINE' } }
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function serviceUrl(value) {
  const u = new URL(value)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) throw new Error('service must use https')
  return u
}

/** One limit for everything a call of the client asks of the service, however many requests that takes. Without one, each try has the time below. */
const clock = new AsyncLocalStorage()
/** @param {{once?: boolean}} o once: no try is repeated */
export const within = (ms, work, { once = false } = {}) => clock.run({ until: Date.now() + ms, once }, work)
/** The person reads and decides as long as they like. */
export async function untimed(asking) {
  const c = clock.getStore(), left = c && c.until - Date.now()
  if (c) c.until = Infinity
  try { return await asking } finally { if (c) c.until = Date.now() + left }
}
/** For work that must not be cut in half: it goes on by itself, and only the waiting for it ends in time. */
export function toTheEnd(work) {
  const c = clock.getStore(), done = clock.run(undefined, work)
  if (!c) return done
  let timer
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Offline()), Math.max(0, c.until - Date.now())) })
  return Promise.race([done, late]).finally(() => clearTimeout(timer))
}

export class Egress {
  constructor({ resource, fetch = globalThis.fetch, timeoutMs = 20_000 }) {
    this.resource = serviceUrl(resource); this.fetch = fetch; this.timeoutMs = timeoutMs
    this.sent = []
  }
  async #once(url, init, left) {
    const u = serviceUrl(url)
    try {
      const res = await this.fetch(u, { ...init, redirect: 'error', signal: AbortSignal.timeout(Math.min(this.timeoutMs, left)) })
      const text = await res.text()
      return { status: res.status, headers: res.headers, body: text ? tryJson(text) : null }
    } catch { throw new Offline() }                              // the cause could name hosts or paths
  }
  /** @param {{what: string, org?: string|null, fields?: string[]}} label what the person sees in the list */
  async send(url, init, label, retries = 0) {
    const c = clock.getStore(), left = () => (c ? c.until - Date.now() : Infinity)
    if (left() <= 0) throw new Offline()                          // too late: it is neither sent nor listed
    const at = new Date().toISOString(), bytes = Buffer.byteLength(init?.body ?? '')
    const again = (entry, now) => Object.assign(entry, { at: now, bytes: entry.bytes + bytes, times: (entry.times ?? 1) + 1 })
    let entry = this.sent.at(-1)
    // Waiting for the person asks the same question every second. One line with a count, so the rest stays readable.
    if (label.what === 'context_status' && entry?.what === label.what) again(entry, at)
    else this.sent = [...this.sent, entry = { at, what: label.what, org: label.org ?? null, fields: label.fields ?? [], bytes }].slice(-100)
    for (let i = 0; ; i++) {
      if (i) again(entry, new Date().toISOString())
      try {
        const r = await this.#once(url, init, left())
        if (r.status !== 503 || r.body?.retryable === false || i >= retries || c?.once) return r
      } catch (e) { if (i >= retries || c?.once) throw e }
      const pause = 200 * 3 ** i
      if (left() <= pause) throw new Offline()
      await new Promise((r) => setTimeout(r, pause))
    }
  }
}
const tryJson = (t) => { try { return JSON.parse(t) } catch { return null } }
