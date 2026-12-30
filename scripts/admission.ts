/**
 * Is this the database that the operator has cleared for the service? A restored database looks exactly like the one it was copied from: it still lets in everybody who
 * was removed since. So the service does not start on a database unless a row fits both the name it reaches it by, which a recovery by the host changes, and the
 * database inside its cluster, which a restore from a file changes. Neither is copied along. Rows are written here only, with the login of the owner of the tables:
 *   while migrating, for a database without organizations or one that a service is using at that moment; at the end of after-restore; and
 *   node scripts/admission.ts      (bash scripts/operator.sh admit)   when the operator says that it is the database in use and no copy, for example after an update of PostgreSQL.
 */
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import type { Db } from '#core/db.ts'

export type How = 'new' | 'in_use' | 'restored' | 'same'
export interface Admission { batch: string; name: string; cluster: string }
/** The first part of the host, which on Render is the same from inside and from outside, and the database. */
export function nameOf(url: string): string {
  const u = new URL(url), host = u.hostname
  return `${/^[\d.]+$|^\[/.test(host) || host === 'localhost' ? 'localhost' : host.split('.')[0]!.toLowerCase()}/${decodeURIComponent(u.pathname.slice(1))}`
}
const CLUSTER = `SELECT (SELECT system_identifier FROM pg_control_system())::text||'/'||(SELECT oid FROM pg_database WHERE datname=current_database())::text AS cluster`
export type Standing = 'fits' | 'none' | 'copy' | 'moved'
/** copy: cleared for another name, or for another database under another name. moved: the same name, in another cluster. */
export function standing(rows: Admission[], name: string, cluster: string): Standing {
  if (rows.some((r) => r.name === name && r.cluster === cluster)) return 'fits'
  return !rows.length ? 'none' : rows.some((r) => r.name === name) ? 'moved' : 'copy'
}
/** For the service, before it listens or works on anything. Its own login may only read the rows. */
export async function assertAdmitted(db: Pick<Db, 'tx'>, url: string): Promise<void> {
  const s = await db.tx({}, async (tx) => standing(await tx.rows('SELECT batch, name, cluster FROM database_admissions') as Admission[], nameOf(url), (await tx.one(CLUSTER))!['cluster']))
  if (s === 'fits') return
  throw new Error(`This database (${nameOf(url)}) has not been cleared for use, so the service does not start on it. If it was restored or copied, run  bash scripts/operator.sh after-restore  with its address first: whoever was removed since the copy could get in again. ${s === 'copy' ? 'It was cleared under another name, as a restored one is.' : 'Only if it is the database that was in use all along, run  bash scripts/operator.sh admit'}`)
}

async function withOwner<T>(url: string, run: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 }); c.on('error', () => {}); await c.connect()
  try { return await run(c) } finally { await c.end() }
}
const look = async (c: pg.Client, url: string) => { const cluster: string = (await c.query(CLUSTER)).rows[0].cluster, name = nameOf(url); return { name, cluster, now: standing((await c.query('SELECT batch, name, cluster FROM database_admissions')).rows, name, cluster) } }
const write = async (c: pg.Client, how: How, name: string, cluster: string) => { const batch = `adm_${randomBytes(12).toString('hex')}`; await c.query('INSERT INTO database_admissions(batch, name, cluster, how) VALUES ($1,$2,$3,$4)', [batch, name, cluster, how]); return batch }
/** Services connected to this database now. Their login may become a2a_app; a superuser may become anybody and says nothing. */
export const SERVICES = `SELECT count(*)::int AS n FROM pg_stat_activity a JOIN pg_roles r ON r.oid=a.usesysid
  WHERE a.datname=current_database() AND a.pid<>pg_backend_pid() AND a.usename<>current_user AND NOT r.rolsuper AND pg_has_role(r.oid,'a2a_app','MEMBER')`

/**
 * Without the old database only somebody of an organization can say who still owns it. What they said is written down for this very database and these very owners: after
 * another restore, or once the owners differ, it has to be said again. So a check that broke off goes on where it stopped, and an organization nobody answered for keeps the database shut.
 */
const OWNERS_NOW = `SELECT coalesce(string_agg(user_id||' '||epoch, ',' ORDER BY user_id),'') AS o FROM memberships WHERE org_id=$1 AND status='active' AND 'owner'=ANY(permissions)`
const inOrg = async (c: pg.Client, url: string, org: string) => { await c.query(`SELECT set_config('a2a.backup','on',true), set_config('app.org',$1,true)`, [org]); const { name, cluster } = await look(c, url); return { name, cluster, owners: (await c.query(OWNERS_NOW, [org])).rows[0].o as string } }
export const ownersConfirmed = (url: string, org: string): Promise<boolean> => withOwner(url, async (c) => {
  await c.query('BEGIN'); const now = await inOrg(c, url, org), { rows } = await c.query(`SELECT 1 FROM audit_log WHERE org_id=$1 AND actor='operator' AND action='restore.owners_confirmed' AND detail @> $2::jsonb`, [org, JSON.stringify(now)]); await c.query('COMMIT'); return rows.length > 0
})
export const confirmOwners = (url: string, org: string): Promise<void> => withOwner(url, async (c) => {
  await c.query('BEGIN'); await c.query(`INSERT INTO audit_log(org_id,actor,action,detail) VALUES ($1,'operator','restore.owners_confirmed',$2)`, [org, JSON.stringify({ after_restore: true, ...await inOrg(c, url, org) })]); await c.query('COMMIT')
})

/** After every owner was confirmed. Whatever was cleared before is gone: it was about the database this one was copied from. */
export interface Evidence { compared: boolean; old_until?: Date | null; record_until?: Date | null; copy_until: Date | null }
export const admitRestored = (url: string, by: Evidence): Promise<string> => withOwner(url, async (c) => {
  await c.query('BEGIN'); await c.query('DELETE FROM database_admissions'); const { name, cluster } = await look(c, url), batch = await write(c, 'restored', name, cluster)
  // In the ledger of every organization: which check it was, up to when it knew, and that nothing was left open.
  await c.query(`SELECT set_config('a2a.backup','on',true)`)
  for (const { id } of (await c.query('SELECT id FROM orgs ORDER BY id')).rows) { await c.query(`SELECT set_config('app.org',$1,true)`, [id]); await c.query(`INSERT INTO audit_log(org_id,actor,action,object_ref,detail) VALUES ($1,'operator','restore.admitted',$2,$3)`, [id, `restore:${batch}`, JSON.stringify({ after_restore: true, open: 0, ...by })]) }
  await c.query('COMMIT'); return batch
})
/** While migrating, and only where nothing was ever cleared: a new database, or the one a service works on right now. A copy has organizations and no service. */
export const admitFirst = (url: string, waitMs = 45_000): Promise<How | Standing> => withOwner(url, async (c) => {
  const { name, cluster, now } = await look(c, url); if (now !== 'none') return now
  // By the size of the table and not by its rows: row level security hides those from the owner of the table without a word.
  const empty = !(await c.query(`SELECT pg_relation_size('orgs')>0 AS any`)).rows[0].any
  // A service with nothing to do lets go of its connections, but comes back for its background work within half a minute.
  for (const until = Date.now() + waitMs; !empty && !(await c.query(SERVICES)).rows[0].n;) { if (Date.now() >= until) return 'none'; await sleep(500) }
  const how = empty ? 'new' : 'in_use'; await write(c, how, name, cluster); return how
})
/** `ask` shows a question and gives the answer. True: the service may start on it. */
export const admitSame = (url: string, say: (line: string) => void, ask: (question: string) => Promise<string | null>): Promise<boolean> => withOwner(url, async (c) => {
  const { name, cluster, now } = await look(c, url)
  if (now === 'fits') { say('✓ 这个数据库已经可以使用，什么都没有改动。'); return true }
  if (now === 'copy') { say('✗ 这个数据库是用另一个名字启用的，和恢复出来的库一样。什么都没有改动。\n请改为运行 bash scripts/operator.sh after-restore，先核对谁还能进入。'); return false }
  say('只有一直在使用的那个库，才能这样启用，例如 PostgreSQL 升级以后。\n它要是从备份或某个时间点恢复出来的，后来被移除的人会重新进来：请停下，改为运行 after-restore。')
  if ((await ask('确定它没有恢复过，就输入 same 再按回车：'))?.trim() !== 'same') { say('\n什么都没有改动。'); return false }
  await write(c, 'same', name, cluster); say('✓ 已启用。现在可以启动服务。'); return true
})

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL']; if (!url) { console.error('Set MIGRATE_DATABASE_URL to the owner of the database'); process.exit(2) }
  const io = createInterface({ input: process.stdin }), lines = io[Symbol.asyncIterator]()
  const ok = await admitSame(url, (l) => console.log(l), async (q) => { process.stdout.write(`\n${q}`); const l = await lines.next(); return l.done ? null : l.value }).catch((e) => { console.error(`✗ 没有完成：${(e as Error).message}`); return false })
  io.close(); process.exit(ok ? 0 : 1)
}
