/**
 * world() gives each test file its own database with two synthetic orgs:
 *   studio — mei owns it; lin and zhou are members.   guild — lin owns it, alone.
 * Everything runs through execute() and the same RLS role as production.
 *
 *   const w = await world()
 *   const lin = await w.session('lin', 'claude_code', 'studio')      // trusted session
 *   await lin.call('search_assets', { query: '字幕' })               // → data; throws AppError
 *   await lin.confirmed('create_org', {...})                         // preview → person approves → run
 */
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { Db } from '#core/db.ts'
import type { ClientKind, Env, Principal, Result } from '#core/types.ts'
import { execute, validate, type CallOptions } from '#core/execute.ts'
import { decideConfirmation, viewConfirmation } from '#core/trusted.ts'
import { AppError, type Code } from '#core/errors.ts'
import { newId, newSecret, sha256 } from '#core/util.ts'
import { getOp } from '#domain/registry.ts'
import { schema } from '#service/answers.ts'
import { readsInEnglish, refusesInEnglish } from './english.ts'
import { migrate } from '../scripts/migrate.ts'
import { seedDemo } from '../scripts/seed.ts'

process.env['NODE_ENV'] ??= 'test'
export const adminUrl = process.env['TEST_DATABASE_URL'] ?? execFileSync('bash', [fileURLToPath(new URL('../scripts/pg-local.sh', import.meta.url)), 'start'], { encoding: 'utf8' }).trim()
const withDb = (name: string) => { const u = new URL(adminUrl); u.pathname = '/' + name; return u.toString() }

export type UserName = 'lin' | 'zhou' | 'mei' | (string & {})
export class MemoryObjects {
  readonly map = new Map<string, Uint8Array>()
  async put(o: string, k: string, b: Uint8Array) { this.map.set(`${o}/${k}`, b) }
  async get(o: string, k: string) { return this.map.get(`${o}/${k}`) ?? null }
  async delete(o: string, k: string) { this.map.delete(`${o}/${k}`) }
}

/** The same schema without room for fields it does not mention. Clients must accept those; we have to describe them. */
export function closed(output: Record<string, unknown>): Record<string, unknown> {
  const shut = (s: any): any => Array.isArray(s) ? s.map(shut) : !s || typeof s !== 'object' ? s
    : { ...s, ...(s.anyOf ? { anyOf: shut(s.anyOf) } : {}), ...(s.items ? { items: shut(s.items) } : {}), ...(s.properties ? { properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, shut(v)])), additionalProperties: false } : s.additionalProperties ? { additionalProperties: shut(s.additionalProperties) } : {}) }
  if (!shutSchemas.has(output)) shutSchemas.set(output, shut(output))
  return shutSchemas.get(output)!
}
const shutSchemas = new WeakMap<object, Record<string, unknown>>()

const englishSchemas = new WeakMap<object, Record<string, unknown>>()
const inEnglish = (output: Record<string, unknown>) => { if (!englishSchemas.has(output)) englishSchemas.set(output, schema(output)); return englishSchemas.get(output)! }

export class Session {
  readonly w: World; readonly user: string; readonly principal: Principal
  constructor(w: World, user: string, principal: Principal) { this.w = w; this.user = user; this.principal = principal }
  /** Full result including request_id and next_cursor. Writes get a fresh key unless you pass one. Every answer must be exactly what the operation says it returns. */
  async raw<T = any>(op: string, input: unknown = {}, opts: CallOptions = {}): Promise<Result<T>> {
    const o = getOp(op); assert(o, `no such operation: ${op}`)
    const r = await execute<T>(this.w.env, this.principal, o, input, { idempotencyKey: newId('key'), ...opts }).catch((e: unknown) => { refusesInEnglish(op, e); throw e })
    assert.deepEqual(validate(closed(o.output), JSON.parse(JSON.stringify(r.data))), [], `${op} returned something its output schema does not allow`)
    assert.deepEqual(validate(closed(inEnglish(o.output)), readsInEnglish(op, r.data)), [], `${op}: the English answer does not fit the schema that clients get`)
    return r
  }
  async call<T = any>(op: string, input: unknown = {}, opts: CallOptions = {}): Promise<T> { return (await this.raw<T>(op, input, opts)).data }
  /** What the person does on the trusted page. */
  approve(intentId: string) { return this.w.approve(this.user, intentId) }
  async confirmed<T = any>(op: string, input: unknown = {}, opts: CallOptions = {}): Promise<T> {
    const c = await this.call(op, input)
    assert.equal(c.status, 'confirmation_required')
    await this.approve(c.intent_id)
    return this.call<T>(op, {}, { ...opts, intentId: c.intent_id })
  }
}

export class World {
  readonly env: Env; readonly url: string; readonly objects = new MemoryObjects()
  readonly logs: string[] = []
  clock = new Date('2026-12-24T08:00:00Z')
  constructor(url: string, db: Db) {
    this.url = url
    this.env = {
      db, objects: this.objects, now: () => this.clock, appOrigin: 'https://a2a.test', connectorMasterKey: 'test-only-master-key',
      evalLimits: { maxCalls: 200, maxCostMinor: 100_000 }, disclosureFloor: 5,
      ttl: { contextHours: 8, confirmMinutes: 10, ticketMinutes: 5, exportHours: 24 },
      ...(process.env['ORG_LEARNING'] === 'off' ? { orgLearning: 'off' as const } : {}),        // ORG_LEARNING=off in front of any test runs it with that switch off
      log: (event, fields = {}) => { this.logs.push(JSON.stringify({ event, ...fields })) },
    }
  }
  advance(minutes: number) { this.clock = new Date(this.clock.getTime() + minutes * 60_000) }
  /** New person with an account but no org. */
  async person(name: string): Promise<string> { await this.env.db.tx({}, (tx) => tx.run('SELECT upsert_user($1,$2,$3,$4,$5)', [`user_${name}`, 'https://login.demo.invalid', name, name, `${name}@demo.invalid`])); return `user_${name}` }
  /** Put a person straight into an org, bypassing invitations. */
  async join(name: string, org: string, permissions: string[] = ['member']) {
    await this.person(name)
    await this.env.db.tx({ user: `user_${name}`, org }, (tx) => tx.run('INSERT INTO memberships(org_id,user_id,alias,permissions) VALUES ($1,$2,$3,$4)', [org, `user_${name}`, name, permissions]))
  }
  /** An authorized client. Without `org` it is a session-mode connection with nothing selected. `autoLookup`: the person agreed that it looks things up by itself. */
  async connect(user: UserName, client: ClientKind = 'claude_code', opts: { singleOrg?: string; autoLookup?: boolean } = {}): Promise<Session> {
    const userId = `user_${user}`, id = newId('conn')
    await this.env.db.tx({ user: userId }, async (tx) => {
      const m = opts.singleOrg ? await tx.one('SELECT epoch FROM memberships WHERE org_id=$1 AND user_id=$2', [opts.singleOrg, userId]) : undefined
      await tx.run(`INSERT INTO connections(id,user_id,client_id,client_kind,mode,bound_org,bound_membership_epoch,auto_lookup_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, userId, `test-${client}`, client, opts.singleOrg ? 'single_org' : 'session', opts.singleOrg ?? null, m?.['epoch'] ?? null, opts.autoLookup ? this.clock : null])
    })
    return new Session(this, userId, { userId, connectionId: id })
  }
  /** A trusted session bound to one org. Pass `conn` to open a second window of the same client. */
  async session(user: UserName, client: ClientKind, org: string, conn?: Session): Promise<Session> {
    const c = conn ?? await this.connect(user, client), token = newSecret(), userId = c.principal.userId
    await this.env.db.tx({ user: userId }, async (tx) => {
      const m = await tx.one('SELECT epoch FROM memberships WHERE org_id=$1 AND user_id=$2', [org, userId])
      const k = await tx.one('SELECT epoch FROM connections WHERE id=$1', [c.principal.connectionId])
      await tx.run(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'adapter',$8)`,
        [newId('ctx'), sha256(token), c.principal.connectionId, userId, org, k!['epoch'], m!['epoch'], new Date(this.clock.getTime() + 8 * 3600_000)])
    })
    return new Session(this, userId, { ...c.principal, contextToken: token })
  }
  async approve(userId: string, intentId: string) {
    const v = await viewConfirmation(this.env, userId, intentId)
    assert.equal((await decideConfirmation(this.env, userId, intentId, 'approve', v.digest)).status, 'confirmed')
  }
  /** Superuser SQL for arranging or inspecting state. Never use it to make an assertion pass. */
  async sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> { return (await this.admin.query(text, params)).rows }
  get admin(): pg.Pool {
    // Dropping the database can cut a socket that is still closing; that is not a test failure.
    return (this.#admin ??= new pg.Pool({ connectionString: this.url, max: 2 }).on('error', () => {}).on('connect', (c) => { c.on('error', () => {}) }))
  }
  #admin: pg.Pool | undefined
  async close() { await this.env.db.close(); await this.#admin?.end() }
}

/** Expects an AppError with this code, and returns it. */
export async function rejects(p: Promise<unknown>, code: Code): Promise<AppError> {
  try { await p } catch (e) {
    assert(e instanceof AppError, `expected AppError, got ${e}`)
    assert.equal(e.code, code, `${e.message} ${JSON.stringify(e.details ?? {})}`)
    return e
  }
  return assert.fail(`expected ${code}, but it succeeded`)
}

/**
 * The real service process, with nothing in its environment but PATH and `env`. PORT=0 lets the system choose.
 * started() gives the port once it listens. It waits as long as a busy machine may need, but not for a process that has ended.
 */
export function startService(env: Record<string, string>) {
  const p = spawn(process.execPath, ['apps/service/main.ts'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { PATH: process.env['PATH']!, ...env } })
  let out = '', ended = false
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
  // 'close' comes after the last output, 'exit' may come before it.
  const exit = new Promise<number | null>((done) => p.on('close', (code) => { ended = true; done(code) }))
  const started = async (): Promise<number> => {
    for (const end = Date.now() + 60_000; Date.now() < end && !ended; await new Promise((r) => setTimeout(r, 50))) {
      const line = out.split('\n').slice(0, -1).find((l) => l.includes('"service.started"'))
      if (line) return JSON.parse(line).port
    }
    return assert.fail(`the service ${ended ? 'ended' : 'did not start within a minute'}. Its output:\n${out}`)
  }
  return { p, exit, output: () => out, started }
}

/** Most tests walk through the review, so their organizations keep that switched on. `useFirst`: as a new organization has it, where ordinary methods work at once. */
export async function world({ useFirst = false }: { useFirst?: boolean } = {}): Promise<World> {
  const name = `t_${newId('db').slice(3, 19)}`
  const admin = new pg.Client({ connectionString: adminUrl }); await admin.connect()
  await admin.query(`CREATE DATABASE ${name}`)
  const url = withDb(name)
  await migrate(url, 'up')
  const db = new Db(url, 12); await seedDemo(db)
  const w = new World(url, db)
  if (!useFirst) await w.sql(`UPDATE orgs SET use_first=false; CREATE FUNCTION review_first() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.use_first := false; RETURN NEW; END $$; CREATE TRIGGER review_first BEFORE INSERT ON orgs FOR EACH ROW EXECUTE FUNCTION review_first()`)
  // The database goes by the real time, a world by its own. What is set for a later day therefore waits until the test brings it forward, whatever today is.
  await w.sql(`CREATE FUNCTION waits_for_the_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.next_at := now()+interval '100 years'; RETURN NEW; END $$;
    CREATE TRIGGER waits_for_the_test BEFORE INSERT ON outbox FOR EACH ROW WHEN (NEW.next_at<>now()) EXECUTE FUNCTION waits_for_the_test()`)
  after(async () => { await w.close(); await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await admin.end() })
  return w
}
