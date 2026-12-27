/**
 * node scripts/unsupported-approvals.ts   Lists, per organization, the approvals whose independent review does not count:
 * its standard was withdrawn, never approved, is no judgment or does not cover the work, or its sample leaked. They are
 * not recommended until somebody reviews them again, nor is what needs one of them: "needs" names that one. Uses MIGRATE_DATABASE_URL and changes nothing: the transaction is
 * read only. Prints counts, references and reasons, never a title, a name or any content. Maintainers see the same in list_due_reviews.
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { Reads, Row } from '#core/db.ts'
import { nodeRef } from '#domain/capabilities/graph.ts'
import { rests, unsupported } from '#domain/capabilities/support.ts'

/** null: the database is older than migration 036. */
export async function unsupportedApprovals(url: string): Promise<{ org: string; found: Record<string, string[]> }[] | null> {
  const c = new pg.Client({ connectionString: url }), out = [], tx: Reads = { rows: async <T extends Row>(sql: string, params: unknown[] = []) => (await c.query<T>(sql, params)).rows }
  await c.connect()
  try {
    await c.query('BEGIN READ ONLY')
    if (!(await c.query("SELECT to_regproc('rubric_faults') AS there")).rows[0].there) return null
    for (const { id } of (await c.query('SELECT id FROM orgs ORDER BY id')).rows) {
      await c.query(`SELECT set_config('app.org',$1,true)`, [id])
      const found: Record<string, string[]> = {}
      for (const { node, reviews, needs } of await unsupported(tx, await rests(tx))) found[nodeRef(node)] = reviews.length ? [...new Set(reviews.map((r) => r.fault))] : needs.map((n) => `needs ${n}`)
      out.push({ org: id as string, found })
      await c.query(`SELECT set_config('app.org','',true)`)
    }
  } finally { await c.end() }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL']
  if (!url) { console.error('Set MIGRATE_DATABASE_URL to the table owner'); process.exit(2) }
  const all = await unsupportedApprovals(url)
  if (!all) { console.error('数据库结构还没有更新。请先运行 bash scripts/operator.sh upgrade，再运行这条命令。  The tables are not up to date: run bash scripts/operator.sh upgrade first.'); process.exit(1) }
  for (const { org, found } of all) {
    console.log(`${org}: ${Object.keys(found).length} approvals need a new review`)
    for (const [ref, why] of Object.entries(found)) console.log(`  ${ref}  ${why.join(', ')}`)
  }
}
