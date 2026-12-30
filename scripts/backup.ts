/**
 * node scripts/backup.ts dump <new file> | restore <file> | prune <folder> | forget-reports
 * A full copy of the database, and putting it into an empty one. Uses MIGRATE_DATABASE_URL, the table owner.
 * The file holds every organization's content in clear: keep it encrypted, and off this machine.
 * No copy is kept for longer than BACKUP_DAYS, as the privacy policy says. A dump therefore deletes the copies beside it that would be older
 * than that before the next weekly one; prune does the same for a folder. Both go by the date in names like a2a-2026-12-24.dump.gpg and touch nothing else.
 * Sign-in sessions and OAuth tokens are left out, and a restore cuts every connection, withdraws open invitations, pauses every
 * business connection and every organization and lets only owners in, because whatever was revoked after the backup was made comes back with it.
 * What people told the A2A.FUN team loses its words in a restored copy: somebody may have taken it back since. forget-reports does that alone, after a recovery by the host.
 * An older backup is brought up to this code's migrations first. At its end a restore reads back that all of this is so, and fails if it is not. See docs/deploy.md.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { BACKUP_DAYS } from '#core/closing.ts'
import { inTurn, migrate } from './migrate.ts'

/** For a connection that only copies: it may read every row (migration 040), and the server refuses whatever it might write. */
export const READING = '-c a2a.backup=on -c default_transaction_read_only=on'

/** Credentials go through the environment; arguments are visible to every process on the machine. */
function tool(name: 'pg_dump' | 'pg_restore', url: string, args: string[], out: number | 'ignore' = 'ignore', options = ''): Promise<void> {
  const u = new URL(url), env: Record<string, string> = { PATH: process.env['PATH'] ?? '', PGOPTIONS: options, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)) }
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
export async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>, options?: string): Promise<T> {
  const c = new pg.Client({ connectionString: url, ...(options ? { options } : {}) }); c.on('error', () => {}); await c.connect()
  try { return await fn(c) } finally { await c.end() }
}
/** FORCE makes the owner subject to row level security too. Every protected table has it. */
const force = (url: string, on: boolean) => withClient(url, async (c) => {
  const { rows } = await c.query(`SELECT oid::regclass AS name FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity ORDER BY relname`)
  for (const r of rows) await inTurn(c, () => c.query(`ALTER TABLE ${r.name} ${on ? '' : 'NO '}FORCE ROW LEVEL SECURITY`))
})
/** Whether this login can copy every table as it stands, without changing any. */
export const copiesUntouched = (url: string): Promise<boolean> => withClient(url, async (c) => (await c.query(`SELECT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user)
  OR NOT EXISTS (SELECT 1 FROM pg_class t WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=t.oid AND p.polname='backup_read' AND t.relowner=ANY(p.polroles))) AS yes`)).rows[0].yes, READING)

/** Only reads, whatever happens to this process or its machine. `snapshot`: the state exported by another transaction; asking for one also rules out the older way below. */
export async function dump(url: string, file: string, snapshot?: string): Promise<void> {
  if (existsSync(file)) throw new Error('the file already exists')
  const untouched = await copiesUntouched(url)
  if (snapshot && !untouched) throw new Error('the database is missing migration 040, so it cannot be copied without changing it')
  // A database from before migration 040. Lifting FORCE opens nothing to the service, whose login owns no table and whose
  // SECURITY DEFINER functions read only tables the owner may read anyway. A break or a lost terminal must not end this process
  // while it is lifted; should the machine itself go away, a copy to a new file or migration 040 puts FORCE back.
  const stay = () => {}, signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  if (!untouched) for (const s of signals) process.on(s, stay)
  const out = openSync(`${file}.partial`, 'w', 0o600)
  try {
    if (!untouched) await force(url, false)
    await tool('pg_dump', url, ['--format=custom', '--no-owner', '--schema=public', '--exclude-table-data=public.oauth_store', '--exclude-table-data=public.web_sessions', ...(snapshot ? [`--snapshot=${snapshot}`] : []),
      ...(untouched ? ['--enable-row-security'] : [])], out, untouched ? READING : '')
  } finally {
    closeSync(out)
    if (!untouched) { await force(url, true); for (const s of signals) process.off(s, stay) }
  }
  renameSync(`${file}.partial`, file)
}

const A_WEEK = 7
/** Deletes the copies in this folder that would be too old before the next one is made, and says which. */
export function prune(folder: string, now = new Date()): string[] {
  const old = readdirSync(folder).filter((n) => { const day = /^a2a-(\d{4}-\d\d-\d\d)\.dump(\.gpg)?(\.partial)?$/.exec(n)?.[1]; return day !== undefined && now.getTime() - Date.parse(day) > (BACKUP_DAYS - A_WEEK) * 86_400_000 })
  for (const n of old) rmSync(join(folder, n)); return old.sort()
}

/** What nobody may still use after a restore: how it is counted, and how it is said. */
const OPEN: readonly [from: string, says: string][] = [
  ['oauth_store', 'sign-ins of agents are still there'], ['web_sessions', 'sign-ins of browsers are still there'], ['connections WHERE status=\'active\'', 'connections still work'], ['contexts WHERE closed_at IS NULL', 'sessions are still open'], ['context_intents WHERE status IN (\'pending\',\'approved\')', 'sessions can still be opened'],
  ['confirmations WHERE expires_at>now()', 'confirmations can still be used'], ['download_tickets WHERE expires_at>now()', 'downloads can still be fetched'], ['invitations WHERE status=\'pending\'', 'invitations can still be used'],
  ['connector_grants WHERE status=\'active\'', 'business connections still work'], ['orgs WHERE (access_paused AND writes_paused AND exports_paused AND connectors_paused) IS NOT TRUE', 'organizations are not paused'],
  [`confirmations WHERE action='send_platform_feedback' AND (payload IS NOT NULL OR preview IS NOT NULL)`, 'reports to the A2A.FUN team that wait or were agreed to still hold their words'],
  ['platform_reports WHERE text IS NOT NULL OR expected IS NOT NULL', 'reports to the A2A.FUN team still hold their words'], ['platform_report_events WHERE note IS NOT NULL', 'notes of the A2A.FUN team are still there'],
]
/** Reads back what a restore has done: how many organizations there are, or an error that names what is still open. Changes nothing. */
export const paused = (url: string): Promise<number> => withClient(url, async (c) => {
  const count = async (from: string): Promise<number> => (await c.query(`SELECT count(*)::int AS n FROM ${from}`)).rows[0].n, wrong: string[] = []
  const bare = await count(`pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND relrowsecurity AND NOT relforcerowsecurity`); if (bare) wrong.push(`${bare} tables are open to their owner`)
  // Row level security hides rows without a word, from an UPDATE as well as from this count. So it is lifted here, in a transaction that is taken back.
  await c.query('BEGIN'); for (const t of new Set([...OPEN.map(([from]) => from.split(' ')[0]!), 'orgs'])) await c.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`)
  for (const [from, says] of OPEN) { const n = await count(from); if (n) wrong.push(`${n} ${says}`) }
  const orgs = await count('orgs'); await c.query('ROLLBACK')
  if (wrong.length) throw new Error(wrong.join('; '))
  return orgs
})

/**
 * Empties the texts and notes of everything that people told the A2A.FUN team. How each one stands is kept, so the team can ask for another example. What waited for a yes or had one ends as well:
 * it may have been sent and taken back since, and an agent would send it again. For the person its time is over, as after a restore. Answers how many of each held a text.
 */
export const forgetReports = (url: string): Promise<{ sent: number; waiting: number }> => withClient(url, async (c) => {
  await c.query('BEGIN')
  const sent = (await c.query('UPDATE platform_reports SET text=NULL, expected=NULL WHERE text IS NOT NULL OR expected IS NOT NULL')).rowCount ?? 0
  await c.query('UPDATE platform_report_events SET note=NULL WHERE note IS NOT NULL')
  const waiting = (await c.query(`UPDATE confirmations SET status='cancelled', payload=NULL, preview=NULL, expires_at=least(expires_at,now()) WHERE action='send_platform_feedback' AND (payload IS NOT NULL OR preview IS NOT NULL)`)).rowCount ?? 0
  await c.query('COMMIT')
  return { sent, waiting }
})

/**
 * Ends every way in that came back with old data, brings the tables up to date and pauses every organization, so that only owners can enter. Then reads back that it is so.
 * For a database that no service uses: a restored copy, or the one a point-in-time recovery of the host has made. In one that is in use it would cut everybody off.
 */
export async function shutOut(url: string): Promise<number> {
  try {
    await force(url, false)                          // a dump made by a superuser brings FORCE along, and the changes below would then silently touch nothing
    await migrate(url, 'up')                         // the changes below need today's tables
    await force(url, false)                          // migration 040 puts FORCE back on, and so may others
    await withClient(url, (c) => c.query(`BEGIN;
      DELETE FROM database_admissions;                                                    -- whatever was cleared was the database that this is a copy of
      DELETE FROM oauth_store; DELETE FROM web_sessions;                                  -- a backup file has none; a recovery by the host brings them all
      UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=now() WHERE status='active';
      UPDATE contexts SET closed_at=now() WHERE closed_at IS NULL;
      UPDATE context_intents SET status='denied' WHERE status IN ('pending','approved');
      UPDATE confirmations SET expires_at=now() WHERE expires_at>now();
      UPDATE download_tickets SET expires_at=now() WHERE expires_at>now();
      UPDATE invitations SET status='revoked' WHERE status='pending';
      UPDATE connector_grants SET status='paused', inactive_since=coalesce(inactive_since,now()) WHERE status='active';
      UPDATE orgs SET rights_epoch=rights_epoch+1, access_paused=true, writes_paused=true, exports_paused=true, connectors_paused=true;
      COMMIT`))
    await forgetReports(url)
  } finally { await force(url, true) }
  return paused(url)
}

/** Answers how many organizations came back, each of them paused. */
export async function restore(url: string, file: string): Promise<number> {
  await withClient(url, async (c) => {
    if ((await c.query(`SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' LIMIT 1`)).rowCount) throw new Error('the target database is not empty')
    for (const role of ['a2a_app', 'a2a_desk']) await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN CREATE ROLE ${role} NOLOGIN; END IF; END $$`)
    await c.query('GRANT a2a_app TO CURRENT_USER')
    // A copy holds no memberships. Without this one, as migration 049 gives it, the service would run and only the page of the team would fail.
    await c.query(`DO $$ BEGIN IF NOT pg_has_role('a2a_app', 'a2a_desk', 'SET') THEN GRANT a2a_desk TO a2a_app WITH INHERIT FALSE, SET TRUE; END IF; END $$`)
  })
  await tool('pg_restore', url, ['--no-owner', '--exit-on-error', '--single-transaction', `--dbname=${decodeURIComponent(new URL(url).pathname.slice(1))}`, '--schema=public', file])
  try {
    return await shutOut(url)
  } catch (e) {
    throw new Error(`${(e as Error).message}\nThis database holds the restored data but is NOT safe to use: old access may still be open. Delete it, then restore into a new empty one`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL'], [, , what, file] = process.argv
  if (what === 'forget-reports' ? !url : !file || (what !== 'prune' && (!url || (what !== 'dump' && what !== 'restore')))) { console.error('MIGRATE_DATABASE_URL=<owner> node scripts/backup.ts dump|restore <file>, prune <folder> or forget-reports'); process.exit(2) }
  const tidy = (folder: string) => { for (const n of prune(folder)) console.log(`deleted ${n}: copies are kept for ${BACKUP_DAYS} days at most`) }
  try { if (what === 'forget-reports') { const { sent, waiting } = await forgetReports(url!); console.log(`✓ 给团队的反馈已清空原文和答复里的话：${sent} 份有原文。每份的状态保留。0 份表示本来就没有原文。\n✓ 还没有发出的反馈已作废并清空：${waiting} 份。`) }
    else if (what === 'prune') { tidy(file!); console.log('done') } else if (what === 'dump') { await dump(url!, file!); tidy(dirname(file!)); console.log('done') } else { const n = await restore(url!, file!); console.log(`done. Checked: all ${n} organizations are paused, and no earlier connection, session, confirmation or invitation can be used.\nNOT ready yet: owners who were removed after this backup are owners again. Before any service uses this database run  bash scripts/operator.sh after-restore`) } } catch (e) { console.error((e as Error).message); process.exit(1) }
}
