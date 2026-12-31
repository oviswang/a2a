import pg from 'pg'
import { POOL_FULL } from './errors.ts'

// bigint columns hold counts and minor currency units, all far below 2^53.
pg.types.setTypeParser(20, (v) => { const n = Number(v); if (!Number.isSafeInteger(n)) throw new Error('unsafe integer'); return n })
pg.types.setTypeParser(1700, Number)

export type Row = Record<string, any>
export interface Scope { user?: string | null; org?: string | null; email?: string | null }

/** When a transaction has to be over, as Date.now() gives it, and the most milliseconds one statement of it may take: `each`, or all that is left. */
export interface Limit { until: number; each?: number | undefined }
const SLACK = 100
/** As PostgreSQL says it when a statement was stopped. */
const late = (): Error => Object.assign(new Error('out of time'), { code: '57014' })
/** What the next statement may take. */
const room = ({ until, each = Infinity }: Limit): number => { const left = until - Date.now(); if (left <= 0) throw late(); return Math.min(left, each) }
/** The database stops a statement itself. One that is gone without a word does not, so nobody waits for its answer longer than this either. */
const SILENT = 500
/** `work`, but no longer than `until`. Then `over` is called, and what becomes of the work is nobody's concern any more. */
export function within<T>(work: Promise<T>, until: number, over: () => void = () => {}): Promise<T> {
  return new Promise((go, no) => { const timer = setTimeout(() => { over(); no(late()) }, Math.max(0, until - Date.now())); work.then((x) => { clearTimeout(timer); go(x) }, (e: unknown) => { clearTimeout(timer); no(e) }) })
}

/** About what a row takes beside its values. */
const ROW = 40
const bytesOf = (v: unknown): number => (typeof v === 'string' ? Buffer.byteLength(v) : v === null || v === undefined || typeof v !== 'object' || v instanceof Date ? 8 : ArrayBuffer.isView(v) ? v.byteLength : Buffer.byteLength(JSON.stringify(v)))

/** One transaction with a fixed scope. Every query in the domain goes through this. */
export class Tx {
  readonly #client: pg.PoolClient; readonly #limit: Limit | undefined; #most: number; #written = 0
  /** `most`: what the database was told already, in milliseconds. */
  constructor(client: pg.PoolClient, limit?: Limit, most = Infinity) { this.#client = client; this.#limit = limit; this.#most = most }
  /** With an end, no statement starts after it, and none runs on past it. The database is only told anew when little time is left. */
  async #query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<pg.QueryResult<T>> {
    if (sql.startsWith('ROLLBACK')) this.#most = Infinity          // it also takes back what the database was told
    else if (this.#limit) {
      const most = room(this.#limit)
      if (most < this.#most - SLACK) { await this.#client.query(`SET LOCAL statement_timeout=${Math.ceil(most)}`); this.#most = most }
    }
    if (params && /^\s*(INSERT|UPDATE)/.test(sql)) this.#written += params.reduce<number>((n, v) => n + bytesOf(v), ROW)
    return this.#client.query<T>(sql, params)
  }
  /** About how many bytes this transaction has written: the values it handed over, not what a statement copied inside the database. */
  get written(): number { return this.#written }
  async rows<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.#query<T>(sql, params)).rows
  }
  async one<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.rows<T>(sql, params))[0]
  }
  /** Number of rows affected. */
  async run(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.#query(sql, params)).rowCount ?? 0
  }
  /** Re-scope inside the transaction. Only core/execute.ts and system workers may call this. */
  async setScope(s: Scope): Promise<void> {
    await this.#query(`SELECT set_config('app.user',$1,true), set_config('app.org',$2,true), set_config('app.email',$3,true)`,
      [s.user ?? '', s.org ?? '', s.email ?? ''])
  }
  /** Done in a transaction of its own once this one is kept, for what has to wait for somebody who waits for us. The answer waits for it, but does not fail with it. */
  afterwards(scope: Scope, fn: (tx: Tx) => Promise<void>): void { this.later.push([scope, fn]) }
  readonly later: [Scope, (tx: Tx) => Promise<void>][] = []
  /** Serializes work on one named thing within one org until commit. */
  async lock(name: string): Promise<void> {
    await this.#query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [name])
  }
}

/** Enough for whatever only looks. */
export type Reads = Pick<Tx, 'rows'>

export class Db {
  readonly pool: pg.Pool; readonly #report: (e: Error) => void
  constructor(url: string, max = 10, onProblem: (code: string) => void = () => {}, waitMs = 20_000) {
    // No statement, forgotten transaction, full pool or database that went silent may hold a request for good: one slow caller would end up with every connection.
    // Compiling a query pays off when it runs for many seconds. Ours are short and only look expensive to the planner: searching 5,100 versions took ten times as long with it.
    this.pool = new pg.Pool({ connectionString: url, max, options: '-c jit=off', connectionTimeoutMillis: waitMs, statement_timeout: 60_000, query_timeout: 65_000, idle_in_transaction_session_timeout: 120_000 })
    // Without listeners, one dropped idle connection (a database restart) would end the process.
    // A connection that breaks while in use still rejects the query that was running on it.
    this.#report = (e: Error) => onProblem(String((e as { code?: string }).code ?? 'ERROR').slice(0, 40))
    this.pool.on('error', this.#report)
    this.pool.on('connect', (c) => { c.on('error', () => {}) })
  }

  /** A connection, or nothing after `until`: one that comes later goes straight back. */
  #connect(until: number | undefined): Promise<pg.PoolClient> {
    const wait = this.pool.connect()
    if (until === undefined) return wait
    return new Promise((go, no) => {
      let over = false; const timer = setTimeout(() => { over = true; no(new Error('timeout exceeded')) }, Math.max(0, until - Date.now()))
      wait.then((c) => { clearTimeout(timer); if (over) c.release(); else go(c) }, (e: Error) => { clearTimeout(timer); no(e) })
    })
  }

  /** After `limit` nothing of it is waited for, goes on or is kept. */
  async tx<T>(scope: Scope, fn: (tx: Tx) => Promise<T>, limit?: Limit): Promise<T> {
    const client = await this.#connect(limit?.until).catch((e: Error & { code?: string }) => {
      // The pool says this in words only. It is no fault of the request, and the operator should hear of it.
      if (!e.code && /timeout exceeded/.test(e.message)) this.#report(Object.assign(e, { code: POOL_FULL }))
      throw e
    })
    let later: Tx['later'] = []
    // Closing the connection ends whatever still waits on it, and the pool forgets it.
    const work = this.#run(client, scope, (tx) => { later = tx.later; return fn(tx) }, limit), out = await (limit ? within(work, limit.until + SILENT, () => { void (client as unknown as pg.Client).end().catch(() => {}) }) : work)
    for (const [who, what] of later) await this.tx(who, what).catch(this.#report)
    return out
  }
  async #run<T>(client: pg.PoolClient, scope: Scope, fn: (tx: Tx) => Promise<T>, limit?: Limit): Promise<T> {
    let broken: Error | undefined
    try {
      const most = limit && room(limit)
      await client.query(`BEGIN; SET LOCAL ROLE a2a_app${most === undefined ? '' : `; SET LOCAL statement_timeout=${Math.ceil(most)}`}`)     // role, limit and scope all end with the transaction
      const tx = new Tx(client, limit, most)
      await tx.setScope(scope)
      const out = await fn(tx)
      if (limit) room(limit)
      await client.query('COMMIT')
      return out
    } catch (e) {
      try { await client.query('ROLLBACK') } catch (r) { broken = r as Error }
      throw e
    } finally { client.release(broken) }
  }

  /** Refuse to run in production with a login that is, or could become, a role that skips row level security or can switch it off: a superuser, BYPASSRLS, or whoever owns a table. */
  async assertSafeLogin(): Promise<void> {
    const r = await this.pool.query(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE (rolsuper OR rolbypassrls) AND pg_has_role(session_user, oid, 'MEMBER')) OR EXISTS (SELECT 1 FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p') AND pg_has_role(session_user, relowner, 'MEMBER')) AS unsafe`)
    if (r.rows[0]?.unsafe) throw new Error('DATABASE_URL logs in as a role that can bypass row level security. Use a login that is only a member of a2a_app')
  }
  close(): Promise<void> { return this.pool.end() }
}
