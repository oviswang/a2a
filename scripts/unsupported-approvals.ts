/**
 * node scripts/unsupported-approvals.ts   Lists, per organization, the approvals whose independent review does not count:
 * its standard was withdrawn, never approved, is no judgment or does not cover the work, or its sample leaked. They are
 * not recommended until somebody reviews them again. Uses MIGRATE_DATABASE_URL and changes nothing: the transaction is
 * read only. Prints counts, references and reasons, never a title, a name or any content. Maintainers see the same in list_due_reviews.
 */
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { UNSUPPORTED } from '#domain/capabilities/state.ts'

export async function unsupportedApprovals(url: string): Promise<{ org: string; found: Record<string, string[]> }[]> {
  const c = new pg.Client({ connectionString: url }), out = []
  await c.connect()
  try {
    await c.query('BEGIN READ ONLY')
    for (const { id } of (await c.query('SELECT id FROM orgs ORDER BY id')).rows) {
      await c.query(`SELECT set_config('app.org',$1,true)`, [id])
      const found: Record<string, string[]> = {}
      for (const r of (await c.query(UNSUPPORTED)).rows) { const at = found[`${r.type}:${r.id}@${r.revision}`] ??= []; if (!at.includes(r.fault)) at.push(r.fault) }
      out.push({ org: id as string, found })
      await c.query(`SELECT set_config('app.org','',true)`)
    }
  } finally { await c.end() }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL']
  if (!url) { console.error('Set MIGRATE_DATABASE_URL to the table owner'); process.exit(2) }
  for (const { org, found } of await unsupportedApprovals(url)) {
    console.log(`${org}: ${Object.keys(found).length} approvals need a new review`)
    for (const [ref, why] of Object.entries(found)) console.log(`  ${ref}  ${why.join(', ')}`)
  }
}
