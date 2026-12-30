/** node scripts/migrate.ts up | down [count] | status. Uses MIGRATE_DATABASE_URL, else DATABASE_URL. */
import { readdirSync, readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { Tx } from '#core/db.ts'
import { sha256 } from '#core/util.ts'
import { admitFirst } from './admission.ts'

const dir = fileURLToPath(new URL('../db/migrations/', import.meta.url))
const list = () => readdirSync(dir).filter((f) => f.endsWith('.up.sql')).sort().map((f) => f.replace('.up.sql', ''))

/** Migrations this code needs and the database does not have. Works with the service's own login. */
export async function pendingMigrations(tx: Tx): Promise<string[]> {
  const done = new Set((await tx.rows('SELECT name FROM schema_migrations').catch((e) => { if (['42P01', '42501'].includes(e.code)) return []; throw e })).map((r) => r['name']))
  return list().filter((n) => !done.has(n))
}

/**
 * For work that takes tables away from everybody else while the service runs. Whoever waits for a table holds up all who want it next,
 * so it waits only briefly, lets them go first and tries again, for about three minutes. `work` starts from the beginning each time.
 */
export async function inTurn(c: pg.Client, work: () => Promise<unknown>): Promise<void> {
  await c.query(`SET lock_timeout='2s'`)
  for (let tries = 1; ; tries++) try { return void await work() } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    if (tries === 60 || !['55P03', '40P01'].includes((e as { code?: string }).code ?? '')) throw e
    await sleep(1000)
  }
}

const CONNECT_MS = Number(process.env['MIGRATE_CONNECT_MS'] ?? 30_000)

export async function migrate(url: string, direction: 'up' | 'down' | 'status', count = 1): Promise<string[]> {
  // A database behind a closed door may take the connection and never answer: say so instead of waiting for ever.
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: CONNECT_MS })
  c.on('error', () => {})      // a lost connection fails the query that was running, which says so
  await c.connect().catch((e) => { throw /timeout/i.test(e.message) ? new Error(`The database did not answer within ${CONNECT_MS / 1000} seconds. Is this computer's address allowed in the settings of the database? Nothing was changed`) : e })
  try {
    await c.query('SELECT pg_advisory_lock(7210)')
    // Only looking leaves nothing behind, in a database that is empty or belongs to something else.
    const there = direction !== 'status' || (await c.query(`SELECT to_regclass('schema_migrations') IS NOT NULL AS yes`)).rows[0].yes
    if (direction !== 'status') await c.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())')
    const done = new Map<string, string>((there ? await c.query('SELECT name, digest FROM schema_migrations ORDER BY name') : { rows: [] }).rows.map((r) => [r.name, r.digest]))
    const mine = new Set(list())
    for (const name of done.keys()) if (!mine.has(name)) throw new Error(`The database already has ${name}, which this copy of the code does not know. Fetch the version that is running, or a newer one`)
    for (const [name, digest] of done) if (sha256(readFileSync(`${dir}${name}.up.sql`)) !== digest) throw new Error(`migration ${name} changed after it was applied`)
    if (direction === 'status') return list().map((n) => `${done.has(n) ? 'applied' : 'pending'} ${n}`)
    const todo = direction === 'up' ? list().filter((n) => !done.has(n)) : [...done.keys()].sort().reverse().slice(0, count)
    for (const name of todo) {
      const sql = readFileSync(`${dir}${name}.${direction}.sql`, 'utf8')
      const note = () => direction === 'up' ? c.query('INSERT INTO schema_migrations(name,digest) VALUES ($1,$2)', [name, sha256(sql)]) : c.query('DELETE FROM schema_migrations WHERE name=$1', [name])
      // A file with lines "-- then: ..." is run part by part, so that it never holds many tables at once. Such a part may run again after it was broken off.
      const [whole, ...more] = sql.split(/^-- then: .*$/m)
      try {
        if (more.length) { for (const part of [whole!, ...more]) await inTurn(c, () => c.query(part)); await note() }
        else await inTurn(c, async () => { await c.query('BEGIN'); await c.query(sql); await note(); await c.query('COMMIT') })
      } catch (e) { throw new Error(`${direction} ${name}: ${(e as Error).message}`) }
    }
    return todo
  } finally { await c.end() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL'] ?? process.env['DATABASE_URL']
  if (!url) { console.error('Set DATABASE_URL or MIGRATE_DATABASE_URL'); process.exit(2) }
  const dirn = (process.argv[2] ?? 'up') as 'up'
  try {
    console.log((await migrate(url, dirn, Number(process.argv[3] ?? 1))).join('\n') || 'nothing to do')
    // A new database, or the one in use, may be used from here on. A copy may not, and the service says so.
    if (dirn === 'up' && ['none', 'copy', 'moved'].includes(await admitFirst(url))) console.error('注意：这个数据库还没有启用，新版服务不会在它上面启动。它要是恢复或复制出来的，请先运行 bash scripts/operator.sh after-restore；要是一直在使用的那个库，请运行 bash scripts/operator.sh admit。')
  } catch (e) { console.error((e as Error).message); process.exit(1) }
}
