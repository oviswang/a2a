/**
 * node scripts/backup.ts dump <new file> | restore <file>
 * A full copy of the database, and putting it into an empty one. Uses MIGRATE_DATABASE_URL, the table owner.
 * The file holds every organization's content in clear: keep it encrypted, and off this machine.
 * Sign-in sessions and OAuth tokens are left out, and a restore cuts every connection, pauses every
 * organization and lets only owners in, because whatever was revoked after the backup was made comes back with it.
 * An older backup is brought up to this code's migrations first. See docs/deploy.md.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, renameSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { migrate } from './migrate.ts'

/** Credentials go through the environment; arguments are visible to every process on the machine. */
function tool(name: 'pg_dump' | 'pg_restore', url: string, args: string[], out: number | 'ignore' = 'ignore'): Promise<void> {
  const u = new URL(url), env: Record<string, string> = { PATH: process.env['PATH'] ?? '', PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)) }
  const ssl = u.searchParams.get('sslmode'), root = u.searchParams.get('sslrootcert'); if (ssl) env['PGSSLMODE'] = ssl
  // The file carries every organization's content, so the server must prove who it is, as Node's client already demands.
  if (ssl === 'require' || ssl === 'verify-ca' || ssl === 'verify-full') { env['PGSSLMODE'] = 'verify-full'; env['PGSSLROOTCERT'] = root ?? 'system' }
  return new Promise((done, failed) => {
    const p = spawn(name, args, { env, stdio: ['ignore', out, 'pipe'] }); let said = ''
    p.stderr!.on('data', (d) => { if (said.length < 2000) said += d })
    p.on('error', () => failed(new Error(`${name} is not installed`)))
    // Only the first line: later ones can quote rows.
    p.on('close', (code) => (code === 0 ? done() : failed(new Error(`${name} failed: ${said.split('\n')[0]!.slice(0, 200)}`))))
  })
}
async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url }); await c.connect()
  try { return await fn(c) } finally { await c.end() }
}
/** FORCE makes the owner subject to row level security too. Every protected table has it except while a dump runs. */
const force = (url: string, on: boolean) => withClient(url, async (c) => {
  const { rows } = await c.query(`SELECT oid::regclass AS name FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity ORDER BY relname`)
  await c.query('BEGIN'); await c.query(`SET LOCAL lock_timeout='10s'`)
  for (const r of rows) await c.query(`ALTER TABLE ${r.name} ${on ? '' : 'NO '}FORCE ROW LEVEL SECURITY`)
  await c.query('COMMIT')
})

export async function dump(url: string, file: string): Promise<void> {
  if (existsSync(file)) throw new Error('the file already exists')
  // Under FORCE the owner sees almost nothing, and pg_dump refuses to run. Lifting it opens nothing to the service, whose
  // login owns no table. If this process is killed midway, run it again to a new file: it always puts FORCE back.
  const bypass = await withClient(url, async (c) => (await c.query('SELECT rolsuper OR rolbypassrls AS yes FROM pg_roles WHERE rolname=current_user')).rows[0].yes as boolean)
  const out = openSync(`${file}.partial`, 'w', 0o600)
  try {
    if (!bypass) await force(url, false)
    await tool('pg_dump', url, ['--format=custom', '--no-owner', '--schema=public', '--exclude-table-data=public.oauth_store', '--exclude-table-data=public.web_sessions'], out)
  } finally {
    closeSync(out)
    if (!bypass) await force(url, true)
  }
  renameSync(`${file}.partial`, file)
}

export async function restore(url: string, file: string): Promise<void> {
  await withClient(url, async (c) => {
    if ((await c.query(`SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' LIMIT 1`)).rowCount) throw new Error('the target database is not empty')
    await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='a2a_app') THEN CREATE ROLE a2a_app NOLOGIN; END IF; END $$`)
    await c.query('GRANT a2a_app TO CURRENT_USER')
  })
  await tool('pg_restore', url, ['--no-owner', '--exit-on-error', '--single-transaction', `--dbname=${decodeURIComponent(new URL(url).pathname.slice(1))}`, '--schema=public', file])
  try {
    await force(url, false)                          // a dump made by a superuser brings FORCE along, and the changes below would then silently touch nothing
    await migrate(url, 'up')                         // the changes below need today's tables
    await withClient(url, (c) => c.query(`BEGIN;
      UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=now() WHERE status='active';
      UPDATE contexts SET closed_at=now() WHERE closed_at IS NULL;
      UPDATE context_intents SET status='denied' WHERE status IN ('pending','approved');
      UPDATE confirmations SET expires_at=now() WHERE expires_at>now();
      UPDATE download_tickets SET expires_at=now() WHERE expires_at>now();
      UPDATE orgs SET rights_epoch=rights_epoch+1, access_paused=true, writes_paused=true, exports_paused=true, connectors_paused=true;
      COMMIT`))
    await force(url, true)
  } catch (e) {
    throw new Error(`${(e as Error).message}\nThis database holds the restored data but is NOT safe to use: old access may still be open. Delete it, then restore into a new empty one`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL'], [, , what, file] = process.argv
  if (!url || !file || (what !== 'dump' && what !== 'restore')) { console.error('MIGRATE_DATABASE_URL=<owner> node scripts/backup.ts dump|restore <file>'); process.exit(2) }
  try { await (what === 'dump' ? dump : restore)(url, file); console.log('done') } catch (e) { console.error((e as Error).message); process.exit(1) }
}
