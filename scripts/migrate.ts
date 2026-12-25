/** node scripts/migrate.ts up | down [count] | status. Uses MIGRATE_DATABASE_URL, else DATABASE_URL. */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { Tx } from '#core/db.ts'
import { sha256 } from '#core/util.ts'

const dir = fileURLToPath(new URL('../db/migrations/', import.meta.url))
const list = () => readdirSync(dir).filter((f) => f.endsWith('.up.sql')).sort().map((f) => f.replace('.up.sql', ''))

/** Migrations this code needs and the database does not have. Works with the service's own login. */
export async function pendingMigrations(tx: Tx): Promise<string[]> {
  const done = new Set((await tx.rows('SELECT name FROM schema_migrations').catch((e) => { if (['42P01', '42501'].includes(e.code)) return []; throw e })).map((r) => r['name']))
  return list().filter((n) => !done.has(n))
}

export async function migrate(url: string, direction: 'up' | 'down' | 'status', count = 1): Promise<string[]> {
  const c = new pg.Client({ connectionString: url })
  await c.connect()
  try {
    await c.query('SELECT pg_advisory_lock(7210)')
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations(name text PRIMARY KEY, digest text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())')
    const done = new Map<string, string>((await c.query('SELECT name, digest FROM schema_migrations ORDER BY name')).rows.map((r) => [r.name, r.digest]))
    const mine = new Set(list())
    for (const name of done.keys()) if (!mine.has(name)) throw new Error(`The database already has ${name}, which this copy of the code does not know. Fetch the version that is running, or a newer one`)
    for (const [name, digest] of done) if (sha256(readFileSync(`${dir}${name}.up.sql`)) !== digest) throw new Error(`migration ${name} changed after it was applied`)
    if (direction === 'status') return list().map((n) => `${done.has(n) ? 'applied' : 'pending'} ${n}`)
    const todo = direction === 'up' ? list().filter((n) => !done.has(n)) : [...done.keys()].sort().reverse().slice(0, count)
    for (const name of todo) {
      const sql = readFileSync(`${dir}${name}.${direction}.sql`, 'utf8')
      await c.query('BEGIN')
      try {
        await c.query(sql)
        if (direction === 'up') await c.query('INSERT INTO schema_migrations(name,digest) VALUES ($1,$2)', [name, sha256(sql)])
        else await c.query('DELETE FROM schema_migrations WHERE name=$1', [name])
        await c.query('COMMIT')
      } catch (e) { await c.query('ROLLBACK'); throw new Error(`${direction} ${name}: ${(e as Error).message}`) }
    }
    return todo
  } finally { await c.end() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL'] ?? process.env['DATABASE_URL']
  if (!url) { console.error('Set DATABASE_URL or MIGRATE_DATABASE_URL'); process.exit(2) }
  const dirn = (process.argv[2] ?? 'up') as 'up'
  try { console.log((await migrate(url, dirn, Number(process.argv[3] ?? 1))).join('\n') || 'nothing to do') } catch (e) { console.error((e as Error).message); process.exit(1) }
}
