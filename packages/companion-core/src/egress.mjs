/**
 * The only file here that can reach the network. Every request is listed for the person by name,
 * field and size; never by content. `times` counts repeats. One origin is allowed: the service the person connected to.
 */
export class Offline extends Error { constructor() { super('offline'); this.code = 'OFFLINE' } }
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export function serviceUrl(value) {
  const u = new URL(value)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) throw new Error('service must use https')
  return u
}

export class Egress {
  constructor({ resource, fetch = globalThis.fetch, timeoutMs = 20_000 }) {
    this.resource = serviceUrl(resource); this.fetch = fetch; this.timeoutMs = timeoutMs
    this.sent = []
  }
  async #once(url, init) {
    const u = serviceUrl(url)
    try {
      const res = await this.fetch(u, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) })
      const text = await res.text()
      return { status: res.status, headers: res.headers, body: text ? tryJson(text) : null }
    } catch { throw new Offline() }                              // the cause could name hosts or paths
  }
  /** @param {{what: string, org?: string|null, fields?: string[]}} label what the person sees in the list */
  async send(url, init, label, retries = 0) {
    const at = new Date().toISOString(), bytes = Buffer.byteLength(init?.body ?? '')
    const again = (entry, now) => Object.assign(entry, { at: now, bytes: entry.bytes + bytes, times: (entry.times ?? 1) + 1 })
    let entry = this.sent.at(-1)
    // Waiting for the person asks the same question every second. One line with a count, so the rest stays readable.
    if (label.what === 'context_status' && entry?.what === label.what) again(entry, at)
    else this.sent = [...this.sent, entry = { at, what: label.what, org: label.org ?? null, fields: label.fields ?? [], bytes }].slice(-100)
    for (let i = 0; ; i++) {
      if (i) again(entry, new Date().toISOString())
      try {
        const r = await this.#once(url, init)
        if (r.status !== 503 || i >= retries) return r
      } catch (e) { if (i >= retries) throw e }
      await new Promise((r) => setTimeout(r, 200 * 3 ** i))
    }
  }
}
const tryJson = (t) => { try { return JSON.parse(t) } catch { return null } }
