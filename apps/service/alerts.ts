/**
 * Tells the operator's phone what the log alone would keep to itself: the name of the event, how often, when, and the number of the
 * organization. Never anything else. Optional (ALERT_WEBHOOK_URL). What it watches is explained in docs/deploy.md section 九.
 * Nothing here may cost the service anything: sending happens on the side, and a failure is one line in the log.
 */
import { lookup as resolve, type LookupAddress } from 'node:dns'
import { request } from 'node:https'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import type { Env } from '#core/types.ts'

type Fields = Record<string, string | number | boolean | null>
const LAST_ATTEMPT = 5                      // MAX_ATTEMPTS in packages/domain/worker.ts; this file runs without any installed package
/** How often an event has to come within the quiet time before somebody is told, and which of them count. */
const WATCHED: Record<string, { after: number; counts?: (f: Fields) => boolean }> = {
  'service.started': { after: 1 }, 'service.crashed': { after: 1 },
  'access.alert': { after: 1 }, 'export.content_blocked': { after: 1 },
  'op.failed': { after: 1, counts: (f) => f['code'] === 'INTERNAL' }, 'http.failed': { after: 1 }, 'web.failed': { after: 1 }, 'oauth.server_error': { after: 1 },
  'job.failed': { after: 1, counts: (f) => Number(f['attempts']) >= LAST_ATTEMPT }, 'job.loop_failed': { after: 1, counts: (f) => Number(f['failures']) >= 3 }, 'service.busy': { after: 1 }, 'db.idle_error': { after: 3 },
  'closure.due': { after: 1 }, 'report.private': { after: 1 }, 'report.week': { after: 1 }, 'attention.skipped': { after: 3 },
  'login.discovery_failed': { after: 1 }, 'login.failed': { after: 10 }, 'receipt.refused': { after: 20 },
}
const MAX_KEYS = 500, MAX_LINES = 20
const at = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`

interface Counted { event: string; org: string | null; n: number; since: number; last: number; told: number }
export class Alerts {
  readonly #send: (text: string) => Promise<void>; readonly #log: Env['log']; readonly #quietMs: number; readonly #timer: NodeJS.Timeout
  readonly #seen = new Map<string, Counted>()
  #sending: Promise<void> | undefined; #failures = 0; #skip = 0
  constructor(send: (text: string) => Promise<void>, log: Env['log'], everyMs = 20_000, quietMs = 15 * 60_000) {
    this.#send = send; this.#log = log; this.#quietMs = quietMs
    this.#timer = setInterval(() => { if (this.#skip > 0) this.#skip--; else void this.flush() }, everyMs).unref()
  }
  note(event: string, f: Fields = {}, now = Date.now()): void {
    const w = Object.hasOwn(WATCHED, event) ? WATCHED[event]! : undefined
    if (!w || (w.counts && !w.counts(f))) return
    const org = typeof f['org_id'] === 'string' && this.#seen.size < MAX_KEYS ? f['org_id'] : null, key = `${event} ${org ?? ''}`
    let c = this.#seen.get(key)
    if (!c) this.#seen.set(key, c = { event, org, n: 0, since: now, last: now, told: 0 })
    else if (c.n === 0 || (now - c.since > this.#quietMs && c.n < w.after)) { c.n = 0; c.since = now }
    c.n++; c.last = now
  }
  /** Sends what is due in one message. The first of a kind goes at the next round, repetitions are collected until the quiet time is over. */
  flush(now = Date.now()): Promise<void> {
    return this.#sending ??= this.#flush(now).finally(() => { this.#sending = undefined })
  }
  async #flush(now: number): Promise<void> {
    for (const [k, c] of this.#seen) if (now - Math.max(c.last, c.told) > this.#quietMs && c.n < WATCHED[c.event]!.after) this.#seen.delete(k)
    const due = [...this.#seen.values()].filter((c) => c.n >= WATCHED[c.event]!.after && now - c.told >= this.#quietMs).map((c) => ({ c, n: c.n }))
    if (!due.length) return
    const lines = due.slice(0, MAX_LINES).map(({ c, n }) => `${c.event} ×${n}${c.org ? ` · ${c.org}` : ''} · ${at(c.since)}${at(c.last) === at(c.since) ? '' : ` – ${at(c.last)}`}`)
    try {
      await this.#send(['A2A.FUN', ...lines, ...(due.length > MAX_LINES ? [`+${due.length - MAX_LINES}`] : [])].join('\n'))
      this.#failures = 0
      for (const { c, n } of due) { c.n -= n; c.since = c.last; c.told = now }
    } catch (e) {
      // Kept and tried again, less and less often. The receiver being down must not fill the log.
      this.#skip = Math.min(2 ** ++this.#failures, 45)
      this.#log('alert.not_delivered', { code: String((e as { code?: string }).code ?? 'ERROR').slice(0, 40) })
    }
  }
  /** The same Env with every log line noted here as well. */
  watch(env: Env): Env { return Object.assign(Object.create(env) as Env, { log: ((event, fields) => { env.log(event, fields); this.note(event, fields) }) satisfies Env['log'] }) }
  /** Last words before the process ends, but never waits longer than a few seconds for them. */
  async close(waitMs = 5_000): Promise<void> {
    clearInterval(this.#timer)
    let timer!: NodeJS.Timeout
    // What came in during a message that is still on its way, such as the crash itself, goes in one more after it.
    await Promise.race([Promise.resolve(this.#sending).then(() => this.flush()), new Promise((r) => { timer = setTimeout(r, waitMs) })])
    clearTimeout(timer)
  }
}

// Addresses that lead nowhere outside: this machine, private networks, the hosting provider's own services.
const inside = new BlockList()
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) inside.addSubnet(net, bits)
// Of IPv6 only the global range counts, without the parts of it that carry an IPv4 address.
const global6 = new BlockList(); global6.addSubnet('2000::', 3, 'ipv6')
const tunnel6 = new BlockList(); tunnel6.addSubnet('2001::', 23, 'ipv6'); tunnel6.addSubnet('2002::', 16, 'ipv6')
export const isPublic = (address: string): boolean => isIP(address) === 6 ? global6.check(address, 'ipv6') && !tunnel6.check(address, 'ipv6') : isIP(address) === 4 && !inside.check(address, 'ipv4')

/** Resolves a name and hands out public addresses only. The connection uses exactly what was checked here. */
export const publicOnly: LookupFunction = (host, options, done) => {
  resolve(host, { ...options, all: true }, (e, found) => {
    const ok = e ? [] : (found as LookupAddress[]).filter((a) => isPublic(a.address))
    if (!ok.length) return done(e ?? Object.assign(new Error('no public address'), { code: 'NOT_PUBLIC' }), '', 0)
    if (options.all) done(null, ok); else done(null, ok[0]!.address, ok[0]!.family)
  })
}

const NOT_A_NAME = /(^|\.)(example|invalid|test|localhost|local|internal)$|^[^.]*$/
/** Undefined for anything but https to a proper host name. A bare address would skip the check above. */
export function webhookUrl(v: string): URL | undefined {
  const u = URL.parse(v)
  return u && u.protocol === 'https:' && !u.username && !u.password && !isIP(u.hostname) && !u.hostname.startsWith('[') && !NOT_A_NAME.test(u.hostname) ? u : undefined
}
/** ntfy shows the plain body, Discord wants `content`; Slack, Google Chat, Telegram and most others want `text`. */
const bodyFor = (host: string, text: string): { type: string; body: string } => /(^|\.)ntfy\./.test(host) ? { type: 'text/plain; charset=utf-8', body: text }
  : { type: 'application/json', body: JSON.stringify({ [/(^|\.)discord(app)?\.com$/.test(host) ? 'content' : 'text']: text }) }

/** One message to the receiver. No redirect is followed and the answer is not read. An error carries a code and never the address, which is a secret. */
export const webhook = (url: URL, lookup: LookupFunction = publicOnly) => (text: string): Promise<void> => new Promise((done, failed) => {
  const { type, body } = bodyFor(url.hostname, text), stop = (code: string) => failed(Object.assign(new Error('the alert was not delivered'), { code }))
  const req = request(url, { method: 'POST', lookup, signal: AbortSignal.timeout(10_000), headers: { 'content-type': type, 'content-length': Buffer.byteLength(body) } }, (res) => {
    const status = res.statusCode ?? 0; res.on('error', () => {}).destroy()
    if (status >= 200 && status < 300) done(); else stop(`HTTP_${status}`)
  })
  req.on('error', (e) => stop(String((e as NodeJS.ErrnoException).code ?? 'ERROR')))
  req.end(body)
})
