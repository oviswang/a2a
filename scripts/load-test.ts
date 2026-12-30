/**
 * node scripts/load-test.ts [--database=basic-256mb|basic-1gb] [--steps=1,2,4,8,16] [--seconds=20] [--only=export] [--rates=2.2,3]      (make load-test)
 * --rates: only requests that arrive by chance, so many a second and for `seconds` each. To compare one version with another.
 * How much one instance carries, on this machine only: a PostgreSQL and the service of its own, held to about what Render gives them, with
 * made-up organizations and scripted clients. Prints Markdown for reports/load.md. Removes everything it started. Needs Linux; the limits
 * need root and cgroup v1, and without them it says that there were none. It never calls an address that is not this machine.
 */
import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, loadavg, totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { signature } from '#domain/receipts.ts'
import { session as contextOf, visitors, type Tokens } from '#service/testing.ts'
import { complete, LICENSE } from '../tests/complete.ts'
import { freePort, ROOT, runService, settings } from './local-service.ts'
import { migrate } from './migrate.ts'
import { serviceLogin } from './service-login.ts'
import { CONNECTOR, fill, PERSON, TASK, type Size } from './synthetic.ts'

/** The only way an address gets in here. */
export function onlyHere(address: string): string {
  const host = URL.parse(address)?.hostname ?? ''
  if (!/^(127(\.\d{1,3}){3}|localhost|\[::1\])$/.test(host)) throw new Error('the load test only runs against this machine')
  return address
}

export const LIMITS = { p95: 1000, floodP95: 1000 }
/** Requests one person's client makes in a busy minute: a suggestion and a read about every other minute, and a little more now and then. */
export const PER_PERSON_A_MINUTE = 2
const PLANS = { 'basic-256mb': { cpu: 0.1, mb: 256, buffers: '64MB' }, 'basic-1gb': { cpu: 0.5, mb: 1024, buffers: '256MB' } }
const SERVICE = { cpu: 0.5, mb: 512 }
const SIZES: Size[] = [{ org: 'large', people: 40, capabilities: 60, assets: 1020, revisions: 5, receipts: 2000 }, ...['s1', 's2', 's3', 's4'].map((org) => ({ org, people: 10, capabilities: 12, assets: 102, revisions: 5, receipts: 100 }))]
/** Long texts, so that one export comes close to the most a package may hold (64 MiB). Added at the end, or it would weigh on the other steps. */
const THICK: Size = { org: 'thick', people: 4, capabilities: 2, assets: 2080, revisions: 1, length: 17_000 }
const named = (k: string) => k.replace('tools/list', '列出工具')
const READS = ['tools/list', 'search', 'suggest', 'read'] as const
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** One control group per program: so much of a core, so much memory. */
class Cage {
  readonly #dirs: string[]
  constructor(name: string) { this.#dirs = ['cpu', 'memory'].map((k) => `/sys/fs/cgroup/${k}/a2a-load-${process.pid}-${name}`) }
  static possible(): boolean { try { for (const k of ['cpu', 'memory']) accessSync(`/sys/fs/cgroup/${k}/cgroup.procs`, constants.W_OK); return process.getuid?.() === 0 } catch { return false } }
  open(): this { for (const d of this.#dirs) mkdirSync(d); return this }
  limit(cpu: number, mb: number): void { this.#set(0, 'cpu.cfs_quota_us', cpu * 100_000); this.#set(1, 'memory.limit_in_bytes', mb * 1048576) }
  #set(i: number, file: string, v: number) { writeFileSync(join(this.#dirs[i]!, file), String(v)) }
  /** What a shell does before it becomes the program. */
  get enter(): string { return this.#dirs.map((d) => `echo $$ > ${d}/cgroup.procs; `).join('') }
  read(): { throttled: number; periods: number; mb: number; killed: number } {
    const stat = Object.fromEntries(readFileSync(join(this.#dirs[0]!, 'cpu.stat'), 'utf8').split('\n').map((l) => l.split(' '))), mem = Object.fromEntries(readFileSync(join(this.#dirs[1]!, 'memory.stat'), 'utf8').split('\n').map((l) => l.split(' ')))
    return { throttled: Number(stat['nr_throttled']), periods: Number(stat['nr_periods']), mb: (Number(mem['total_rss']) + Number(mem['total_shmem'] ?? 0)) / 1048576,
      killed: Number(/oom_kill (\d+)/.exec(readFileSync(join(this.#dirs[1]!, 'memory.oom_control'), 'utf8'))?.[1] ?? 0) }
  }
  async close(): Promise<void> { for (const d of this.#dirs) for (let i = 0; i < 50; i++) try { rmdirSync(d); break } catch { await sleep(100) } }
}

interface Client { org: string; who: string; person: ReturnType<typeof visitors>; tokens: Tokens; at: number; handle?: string }
type Kind = typeof READS[number] | 'sign-in' | 'share' | 'export' | 'receipt'
interface Seen { kind: Kind; ms: number; org: string; error?: string }

export const percentile = (sorted: number[], p: number): number => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]! : NaN
/** The same choices every time. */
const dice = (seed: number) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }

class Rig {
  readonly folder = mkdtempSync(`/tmp/a2a-load-${process.pid}-`)
  readonly plan: typeof PLANS[keyof typeof PLANS]
  readonly service?: Cage; readonly database?: Cage
  readonly #key = randomBytes(24).toString('hex'); #settings: Record<string, string> = {}
  origin = ''; admin = ''; login = ''
  #stop: (() => Promise<void>) | undefined; #sql: pg.Client | undefined; #address = 0
  clients: Client[] = []; owners: Client[] = []; /** Size of the last package, in MB. */ packed = 0
  constructor(plan: typeof PLANS[keyof typeof PLANS]) {
    this.plan = plan; chmodSync(this.folder, 0o711)
    if (Cage.possible()) { this.service = new Cage('service').open(); this.database = new Cage('database').open() }
  }
  #postgres(what: 'start' | 'stop') {
    return execFileSync('sh', ['-c', `${what === 'start' ? this.database?.enter ?? '' : ''}exec bash "$0" ${what}`, fileURLToPath(new URL('./pg-local.sh', import.meta.url))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, A2A_PG_DIR: join(this.folder, 'pg'), A2A_PG_PORT: String(this.#pgPort), A2A_PG_PASSWORD: this.#key, A2A_PG_OPTIONS: `-c fsync=on -c shared_buffers=${this.plan.buffers} -c max_connections=100` } }).trim()
  }
  #pgPort = 0
  /** Tries for a while: a database that ran out of memory comes back by itself. */
  async sql(q: string, params: unknown[] = []): Promise<any[]> {
    for (let i = 0; ; i++) try {
      if (!this.#sql) { const c = new pg.Client({ connectionString: this.admin, application_name: 'load-test' }); c.on('error', () => { if (this.#sql === c) this.#sql = undefined }); await c.connect(); this.#sql = c }
      return (await this.#sql.query(q, params)).rows
    } catch (e) { if (i >= 30 || !/connection|terminat|starting up|recovery|ECONNREFUSED/i.test((e as Error).message + (e as { code?: string }).code)) throw e; this.#sql = undefined; await sleep(1000) }
  }
  async addThick(): Promise<void> { this.database?.limit(availableParallelism(), 8192); await this.sql('SELECT 1'); await fill(this.#sql!, THICK); await this.sql('VACUUM ANALYZE'); this.database?.limit(this.plan.cpu, this.plan.mb) }
  /** Filled at full speed; the limits come after. */
  async prepare(): Promise<void> {
    this.#pgPort = await freePort(); const server = onlyHere(this.#postgres('start')), u = new URL(server); u.password = this.#key
    const c = new pg.Client({ connectionString: u.href }); await c.connect(); await c.query('CREATE DATABASE load'); await c.end()
    u.pathname = '/load'; this.admin = u.href; await migrate(this.admin, 'up'); this.login = await serviceLogin(this.admin)
    await this.sql('SELECT 1'); for (const s of SIZES) await fill(this.#sql!, s)
    await this.sql('VACUUM ANALYZE'); this.database?.limit(this.plan.cpu, this.plan.mb); this.service?.limit(SERVICE.cpu, SERVICE.mb)
  }
  async start(): Promise<void> {
    if (!this.origin) { this.origin = onlyHere(`http://127.0.0.1:${await freePort()}`); this.#settings = { ...settings(this.origin, this.folder, this.#key), DATABASE_URL: this.login } }      // tokens are made out to this address
    this.#stop = await runService(this.#settings, this.folder, ROOT, this.service?.enter)
  }
  async stop(): Promise<void> { const stop = this.#stop; this.#stop = undefined; await stop?.() }
  /** Both programs again, with nothing in their memory. The system's file cache stays, which a real restart on another machine would lose too. */
  async restart(): Promise<void> { await this.stop(); await this.#sql?.end().catch(() => {}); this.#sql = undefined; this.#postgres('stop'); this.#postgres('start'); await this.start() }
  async close(): Promise<void> { await this.stop().catch(() => {}); await this.#sql?.end().catch(() => {}); try { this.#postgres('stop') } catch { /* it never started */ } await this.service?.close(); await this.database?.close(); rmSync(this.folder, { recursive: true, force: true }) }

  /** A person with an address of their own, as behind Render's proxy. */
  person() { const n = ++this.#address; return visitors(this.origin, undefined, { 'x-forwarded-for': `10.${n >> 16 & 255}.${n >> 8 & 255}.${n & 255}` }) }
  async signIn(org: string, who: string, session = false): Promise<Client> {
    const person = this.person(), tokens = await person.authorize({ user: who, clientName: 'Codex', ...(session ? { scope: 'a2a a2a:session' } : { singleOrg: org }) }), c: Client = { org, who, person, tokens, at: Date.now() }
    if (!session) return c
    return { ...c, handle: await contextOf(person, who, tokens.accessToken, org) }
  }
  async op(c: Client, name: string, input: Record<string, unknown>, intent?: string): Promise<any> {
    if (Date.now() - c.at > 10 * 60_000) { c.at = Date.now(); const t = await c.person.token({ grant_type: 'refresh_token', refresh_token: c.tokens.refreshToken, client_id: c.tokens.clientId }); c.tokens = { ...c.tokens, accessToken: t.body['access_token'], refreshToken: t.body['refresh_token'] } }
    const r = await c.person.http(c.tokens.accessToken, name, intent ? { intent_id: intent } : { input }, c.handle ? { 'a2a-context': c.handle } : {})
    if (r.status !== 200) throw new Error(`${r.status} ${r.body['code'] ?? ''}`)
    return r.body['data']
  }
  async confirmed(c: Client, name: string, input: Record<string, unknown>, then = name): Promise<any> { const p = await this.op(c, name, input); await c.person.approvePage(c.who, p.confirm_url); return then === name ? this.op(c, name, {}, p.intent_id) : this.op(c, then, { intent_id: p.intent_id }) }

  #n = 0
  async act(kind: Kind, c: Client, roll: () => number): Promise<void> {
    const { capabilities, assets } = [...SIZES, THICK].find((s) => s.org === c.org)!, some = (n: number) => Math.floor(roll() * n), n = ++this.#n
    if (kind === 'tools/list') {
      const r = await fetch(`${this.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${c.tokens.accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-forwarded-for': '10.255.0.1' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
      const body = await r.json() as any; if (!body.result?.tools?.length) throw new Error(`${r.status}`)
    } else if (kind === 'search') { if (!(await this.op(c, 'search_assets', { query: ['字幕', '转场 配音', '母版帧率', '封面终审', '音量'][some(5)]! })).items.length) throw new Error('nothing found')
    } else if (kind === 'suggest') { if (!(await this.op(c, 'suggest_assets', { task_kind: some(3) ? TASK(some(capabilities)) : 'work_under_another_name', language: 'zh', explicit: true }).then((r) => r.cards.length || r.too_wide || r.titles))) throw new Error('nothing suggested')      // one in three knows no name in use, which looks through everything
    } else if (kind === 'read') { let a = 1; do a = 1 + some(assets - 1); while (a % 25 === 24 || a % 40 === 38); await this.op(c, 'get_version', { ref: `a${a}@${1 + some(4)}` })      // not the ones fill() stopped or restricted
    } else if (kind === 'sign-in') await this.signIn(c.org, c.who)
    else if (kind === 'share') await this.confirmed(c, 'prepare_share', { kind: 'skill', title: `压测提案 ${n}`, ...complete.skill, payload: { ...complete.skill.payload, steps: `${complete.skill.payload['steps']}，第${n}次` }, applicability: { task_kinds: [TASK(0)], languages: ['zh'], markets: ['*'] }, audience: 'org', license_id: LICENSE, export_allowed: true }, 'commit_share')
    else if (kind === 'export') {      // until the package is there; then it goes, to make room for the next
      const { export_id } = await this.confirmed(c, 'request_export', {}); let status = ''
      for (let i = 0; i < 600 && !['ready', 'failed', 'blocked'].includes(status); i++) { await sleep(500); const x = await this.op(c, 'export_status', { export_id }); status = x.status; this.packed = (x.size_bytes ?? 0) / 1048576 }
      if (status !== 'ready') throw new Error(`export ${status}`); await this.op(c, 'cancel_export', { export_id })
    }
    else {
      const id = CONNECTOR(c.org), stamp = String(Math.floor(Date.now() / 1000)), body = JSON.stringify({ event_id: `load-${n}`, project: 'p1', delivery_id: `load-${n}`, revision: 1, source_revision: 1, status: 'accepted' }), secret = 'a2ac_' + createHmac('sha256', this.#key).update(`${id}:1`).digest('base64url')
      const r = await fetch(`${this.origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'a2a-timestamp': stamp, 'a2a-signature': signature(secret, stamp, Buffer.from(body)), 'x-forwarded-for': `10.254.0.${n % 250}` }, body })
      if (r.status !== 202) throw new Error(String(r.status)); await r.arrayBuffer()
    }
  }
  async timed(kind: Kind, c: Client, roll: () => number, into: Seen[]): Promise<void> {
    const t = performance.now(); let error: string | undefined
    try { await this.act(kind, c, roll) } catch (e) { error = (e as Error).message.split('\n')[0]!.slice(0, 60) || 'failed' }
    into.push({ kind, ms: performance.now() - t, org: c.org, ...(error === undefined ? {} : { error }) })
  }
}

/** Of a hundred things people's clients and business systems do. On top of these a small organization exports everything once in every step. */
const MIX: [Kind, number][] = [['read', 35], ['suggest', 25], ['search', 20], ['tools/list', 10], ['receipt', 6], ['share', 3], ['sign-in', 1]]
const pick = (r: number): Kind => { let left = r * 100; for (const [k, w] of MIX) if ((left -= w) < 0) return k; return 'read' }

interface Step { name: string; seen: Seen[]; seconds: number; queued: number; age: number; mb: number; dbMb: number; connections: number; throttled: [number, number]; killed: number }
/** Runs `work` while looking at the queue, memory and connections once a second. */
async function watched(rig: Rig, name: string, seconds: number, work: (until: number, seen: Seen[]) => Promise<unknown>, exporter = rig.owners[1]!): Promise<Step> {
  const out: Step = { name, seen: [], seconds, queued: 0, age: 0, mb: 0, dbMb: 0, connections: 0, throttled: [0, 0], killed: 0 }, from = [rig.service?.read(), rig.database?.read()], begun = performance.now(); let on = true
  const look = (async () => {
    while (on) {
      const [q] = await rig.sql(`SELECT count(*)::int AS n, coalesce(extract(epoch FROM now()-min(greatest(created_at,next_at))),0)::float AS age, (SELECT count(*)::int FROM pg_stat_activity WHERE datname='load' AND application_name<>'load-test') AS c FROM outbox WHERE status='queued' AND next_at<=now()`)
      out.queued = Math.max(out.queued, q.n); out.age = Math.max(out.age, q.age); out.connections = Math.max(out.connections, q.c)
      // Memory goes up and down faster than that.
      for (let i = 0; i < 20 && on; i++) { out.mb = Math.max(out.mb, rig.service?.read().mb ?? 0); out.dbMb = Math.max(out.dbMb, rig.database?.read().mb ?? 0); await sleep(50) }
    }
  })()
  const everything = sleep(seconds * 250).then(() => rig.timed('export', exporter, Math.random, out.seen))
  await work(performance.now() + seconds * 1000, out.seen); out.seconds = (performance.now() - begun) / 1000; await everything; on = false; await look
  out.killed = (rig.service?.read().killed ?? 0) - (from[0]?.killed ?? 0) + (rig.database?.read().killed ?? 0) - (from[1]?.killed ?? 0)
  out.throttled = [rig.service, rig.database].map((c, i) => { const a = from[i], b = c?.read(); return a && b ? (b.throttled - a.throttled) / Math.max(1, b.periods - a.periods) : NaN }) as [number, number]
  return out
}
/** So many clients that each ask again as soon as they have an answer. */
const busy = (rig: Rig, workers: number, roll: () => number, who = () => rig.clients[Math.floor(roll() * rig.clients.length)]!, kind = () => pick(roll())) => (until: number, seen: Seen[]) =>
  Promise.all(Array.from({ length: workers }, async () => { while (performance.now() < until) await rig.timed(kind(), who(), roll, seen) }))
/** People who ask when they feel like it, whether or not the last one has been answered. */
const arriving = (rig: Rig, perSecond: number, roll: () => number, who = () => rig.clients[Math.floor(roll() * rig.clients.length)]!) => async (until: number, seen: Seen[]) => {
  const open: Promise<void>[] = []; let next = performance.now()
  while ((next += -Math.log(1 - roll()) * 1000 / perSecond) < until) { const wait = next - performance.now(); if (wait > 0) await sleep(wait); open.push(rig.timed(pick(roll()), who(), roll, seen)) }
  await Promise.all(open)
}

const times = (seen: Seen[], kinds: readonly string[]) => seen.filter((s) => kinds.includes(s.kind) && !s.error).map((s) => s.ms).sort((a, b) => a - b)
export const holds = (seen: Seen[], p95 = LIMITS.p95): boolean => !seen.some((s) => s.error) && READS.every((k) => { const t = times(seen, [k]); return !t.length || percentile(t, 0.95) < p95 })
const ms = (n: number) => Number.isNaN(n) ? '–' : n < 100 ? n.toFixed(0) : String(Math.round(n / 10) * 10)
const table = (steps: Step[]) => {
  const all = [...MIX.map(([k]) => k), 'export'], cell = (s: Step, k: string) => { const t = times(s.seen, [k]); return t.length ? `${ms(percentile(t, 0.5))} / ${ms(percentile(t, 0.95))} / ${ms(percentile(t, 0.99))} (${t.length})` : '–' }, pc = (n: number) => Number.isNaN(n) ? '–' : `${Math.round(n * 100)}%`
  const row = (name: string, f: (s: Step) => string) => `| ${name} | ${steps.map(f).join(' | ')} |`
  const errors = (s: Step) => { const e = s.seen.filter((x) => x.error); return e.length ? `${(e.length / s.seen.length * 100).toFixed(1)}%（${[...new Set(e.map((x) => `${x.kind} ${x.error}`))].slice(0, 3).join('；')}）` : '0' }
  return [`| | ${steps.map((s) => s.name).join(' | ')} |`, `|---|${steps.map(() => '---|').join('')}`, row('每秒完成', (s) => (s.seen.length / s.seconds).toFixed(1)), ...all.map((k) => row(k === 'export' ? 'export，到可以下载，毫秒' : `${named(k)}，毫秒`, (s) => cell(s, k))), row('失败', errors), row('后台任务最多排队 / 最久等待', (s) => `${s.queued} / ${s.age.toFixed(1)} 秒`),
    row('服务 / 数据库内存，MB', (s) => `${s.mb.toFixed(0)} / ${s.dbMb.toFixed(0)}`), row('数据库连接', (s) => String(s.connections)), row('服务 / 数据库被限速的时段', (s) => s.throttled.map(pc).join(' / ')), row('因内存不足被系统终止的进程', (s) => String(s.killed)), row('达标', (s) => holds(s.seen) ? '是' : '否')].join('\n')
}

async function main(args: string[]): Promise<void> {
  const opt = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, unknown = args.find((a) => !/^--(database|steps|seconds|only|rates)=/.test(a))
  if (unknown) { onlyHere(unknown); throw new Error('it starts a service of its own and takes no address') }
  const name = opt('database', 'basic-256mb') as keyof typeof PLANS, plan = PLANS[name], seconds = Number(opt('seconds', '20')), steps = opt('steps', '1,2,4,8,16').split(',').map(Number), rates = opt('rates', '').split(',').filter(Boolean).map(Number)
  if (!plan || !(seconds > 0) || !steps.every((n) => n > 0 && n <= 200) || !rates.every((n) => n > 0 && n <= 50)) throw new Error('usage: node scripts/load-test.ts [--database=basic-256mb|basic-1gb] [--steps=1,2,4] [--seconds=20] [--only=export] [--rates=2.2,3]')
  const rig = new Rig(plan), say = (s: string) => console.log(s), stop = async () => { await rig.close(); process.exit(130) }
  // Once: a closed terminal can say so twice. After that nobody is there to read, which is no reason to leave things behind.
  let stopping: Promise<void> | undefined; for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { stopping ??= stop() }); for (const o of [process.stdout, process.stderr]) o.on('error', () => {})
  try {
    const roll = dice(1), begun = new Date(); await rig.prepare(); await rig.start()
    const [v] = await rig.sql(`SELECT current_setting('server_version') AS v`)
    say(`### ${begun.toISOString().slice(0, 16).replace('T', ' ')} UTC，数据库 ${name}\n\n${cpus()[0]?.model.trim()}，${availableParallelism()} 核，${Math.round(totalmem() / 2 ** 30)} GB；开始时系统负载 ${loadavg().map((n) => n.toFixed(1)).join('、')}；Node ${process.versions.node}，PostgreSQL ${v.v}。${rig.service ? `限制方式 cgroup v1：服务 ${SERVICE.cpu} 核、${SERVICE.mb} MB，数据库 ${plan.cpu} 核、${plan.mb} MB。` : '**没有限制处理器和内存**（需要 root 和 cgroup v1），数字偏好。'}`)
    say(`数据：${SIZES.length} 个组织；最大的一个有 ${SIZES[0]!.capabilities} 项能力、${SIZES[0]!.assets * SIZES[0]!.revisions} 个版本，其余每个 ${SIZES[1]!.capabilities} 项、${SIZES[1]!.assets * SIZES[1]!.revisions} 个版本。每格是 P50 / P95 / P99（次数）。\n`)

    const signing: number[] = [], sign = async (org: string, who: string, session = false) => { const t = performance.now(), c = await rig.signIn(org, who, session); signing.push(performance.now() - t); return c }
    for (const { org, people } of SIZES) { for (let i = 0; i < (people === 40 ? 24 : 6); i++) rig.clients.push(await sign(org, PERSON(org, 4 + i % (people - 3)))); rig.owners.push(await sign(org, PERSON(org, 1), true)) }
    say(`逐个登录并授权 ${signing.length} 次：P50 ${ms(percentile(signing.sort((a, b) => a - b), 0.5))} 毫秒，P95 ${ms(percentile(signing, 0.95))} 毫秒。\n`)

    const small = rig.clients.filter((c) => c.org !== 'large')
    if (opt('only', '') === 'export') return await largest(rig, 40, arriving(rig, 0.5, roll, () => small[Math.floor(roll() * small.length)]!), say)
    const large = rig.clients.filter((c) => c.org === 'large'), cold: string[] = []
    await rig.restart(); for (const c of [...rig.clients, ...rig.owners]) c.person = rig.person()
    for (const k of READS) { const first: Seen[] = [], then: Seen[] = []; await rig.timed(k, large[0]!, roll, first); const from = Date.now(); for (let i = 0; i < 3 || (i < 20 && Date.now() - from < 45_000); i++) await rig.timed(k, large[i % large.length]!, roll, then); if ([...first, ...then].some((x) => x.error)) throw new Error(`${k}: ${[...first, ...then].find((x) => x.error)!.error}`); const t = times(then, [k]); cold.push(`| ${named(k)} | ${ms(first[0]!.ms)} | ${ms(percentile(t, 0.5))} | ${ms(percentile(t, 0.95))} | ${t.length} |`) }
    say(`重启后第一次与随后最多 20 次（最大的组织，一次一个请求，毫秒）：\n\n| | 第一次 | 随后 P50 | P95 | 次数 |\n|---|---|---|---|---|\n${cold.join('\n')}\n`)

    if (rates.length) { const at: Step[] = []; for (const n of rates) { at.push(await watched(rig, `每秒 ${n} 个`, seconds, arriving(rig, n, roll))); await settle(rig) } return say(table(at)) }
    const done: Step[] = []
    for (const n of steps) { const s = await watched(rig, `${n} 个并发`, seconds, busy(rig, n, roll)); done.push(s); if (!holds(s.seen)) break; await settle(rig) }
    say(`${table(done)}\n`); await settle(rig)

    const best = done.filter((s) => holds(s.seen)).at(-1); let rate = best ? best.seen.length / best.seconds : 0.5, fits: Step | undefined; const tried: Step[] = []
    // The next lower rate until it holds with requests that arrive by chance, as people's do. Long enough for about 60 of them.
    const long = (perSecond: number, requests: number) => Math.min(120, Math.max(seconds * 2, requests / perSecond))
    while (!fits && rate >= 0.2) { const s = await watched(rig, `每秒 ${rate.toFixed(1)} 个`, long(rate, 60), arriving(rig, rate, roll)); tried.push(s); await settle(rig); if (holds(s.seen)) fits = s; else rate *= 0.75 }
    say(`按随机到达再试，直到达标：\n\n${table(tried)}\n`)
    say(fits ? `**达标的最高负载：每秒 ${rate.toFixed(1)} 个请求。** 按忙时每人每分钟 ${PER_PERSON_A_MINUTE} 个请求算，约 ${Math.floor(rate * 60 / PER_PERSON_A_MINUTE)} 人同时在用。\n` : '**没有找到达标的负载。**\n')

    // One organization takes everything out, then asks as fast as it can; the others go on as before.
    const calm = Math.min(1, Math.max(0.5, rate / 2)), rest = () => small[Math.floor(roll() * small.length)]!, group = [] as Step[]
    group.push(await watched(rig, '平时', long(calm, 40), arriving(rig, calm, roll, rest))); await settle(rig)
    group.push(await watched(rig, '最大的组织整体导出时', long(calm, 40), arriving(rig, calm, roll, rest), rig.owners[0]!)); await settle(rig)
    group.push(await watched(rig, '一个组织猛发时', long(calm, 40), (until, seen) => Promise.all([arriving(rig, calm, roll, rest)(until, seen), busy(rig, 32, dice(2), () => large[Math.floor(roll() * large.length)]!, () => READS[Math.floor(roll() * READS.length)]!)(until, seen)])))
    const mine = (s: Step): Step => ({ ...s, seen: s.seen.filter((x) => x.org !== 'large') }), flood = group[2]!.seen.filter((x) => x.org === 'large')
    say(`最大的组织先整体导出一次（${((x) => x.error ?? `${ms(x.ms / 1000)} 秒后可以下载`)(group[1]!.seen.find((x) => x.kind === 'export')!)}），再用 32 个并发不停读取；其余 4 个组织照常（每秒约 ${calm.toFixed(1)} 个请求）。下表只算其余组织；猛发的一方完成 ${flood.filter((x) => !x.error).length} 次，被拒 ${flood.filter((x) => x.error).length} 次（${[...new Set(flood.flatMap((x) => x.error ?? []))].join('、') || '无'}）。\n\n${table(group.map(mine))}\n`)
    await settle(rig); await largest(rig, long(calm, 40), arriving(rig, calm, roll, rest), say)
    say(`用时 ${Math.round((Date.now() - begun.getTime()) / 1000)} 秒，结束时系统负载 ${loadavg().map((n) => n.toFixed(1)).join('、')}。`)
  } finally { await rig.close() }
}
/** An export close to the most a package may hold, while the small organizations go on. */
async function largest(rig: Rig, seconds: number, others: (until: number, seen: Seen[]) => Promise<unknown>, say: (s: string) => void): Promise<void> {
  await rig.addThick(); const owner = await rig.signIn(THICK.org, PERSON(THICK.org, 1), true)
  const s = await watched(rig, '接近上限的导出', seconds, others, owner), made = s.seen.find((x) => x.org === THICK.org)!
  say(`另一个组织有 ${THICK.assets} 份各约 ${Math.round(THICK.length! * 3 / 1024)} KB 的资料，整体导出（${made.error ?? `${ms(made.ms / 1000)} 秒后可以下载，${rig.packed.toFixed(1)} MB，上限 64 MB`}），4 个小组织照常。下表只算这 4 个组织：\n\n${table([{ ...s, seen: s.seen.filter((x) => x.org !== THICK.org) }])}\n`)
}
/** Lets the background jobs of one step finish, so that the next does not pay for them. */
async function settle(rig: Rig): Promise<void> { for (let i = 0; i < 60; i++) { if (!(await rig.sql(`SELECT 1 FROM outbox WHERE status='queued' AND next_at<=now() LIMIT 1`)).length) return; await sleep(500) } }

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2)).catch((e) => { console.error((e as Error).message); process.exitCode = 1 })
