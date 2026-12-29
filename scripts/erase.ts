/**
 * node scripts/erase.ts show|delete org <number> | show|delete account <number or address>
 * For the operator alone: it needs MIGRATE_DATABASE_URL, the table owner, who is no superuser and is bound by row level security like everybody else.
 * An organization goes with everything in it, once its owner has closed it and the time they chose is over. Of an account goes what says who it was and
 * what only that person could see. What an organization accepted from them stays there, under a name that tells nothing.
 * Prints numbers and dates, never content. Backups made before still hold it until they run out, so what was deleted is deleted again after an older one is restored.
 */
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type pg from 'pg'
import { BACKUP_DAYS } from '#core/closing.ts'
import { Db } from '#core/db.ts'
import { AppError } from '#core/errors.ts'
import type { Env } from '#core/types.ts'
import { leaveHere, viewLeaving } from '#domain/connect.ts'
import { withClient } from './backup.ts'

const NOTHING = '0 行表示什么都没有删除。'
/** Why it was not done, in words for the operator. */
export class Refused extends Error {}
const time = (d: Date): string => `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`

interface Holding { table: string; rows: number }
/** The tables that hold something of an organization, those that point at others first. Read from the database, so that a table added later is not forgotten. */
async function tablesOfOrgs(c: pg.Client): Promise<string[]> {
  const tables = (await c.query(`SELECT t.relname AS n FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid AND a.attname='org_id' WHERE t.relnamespace='public'::regnamespace AND t.relkind='r' ORDER BY 1`)).rows.map((r) => r.n as string)
  const points = (await c.query(`SELECT DISTINCT f.relname AS from, t.relname AS to FROM pg_constraint x JOIN pg_class f ON f.oid=x.conrelid JOIN pg_class t ON t.oid=x.confrelid WHERE x.contype='f' AND f.oid<>t.oid AND f.relnamespace='public'::regnamespace`)).rows as { from: string; to: string }[]
  const out: string[] = []
  for (let left = tables; left.length;) {
    const free = left.filter((t) => !points.some((p) => p.to === t && left.includes(p.from) && p.from !== t)); if (!free.length) throw new Error(`these tables point at each other: ${left.join(', ')}`)
    out.push(...free); left = left.filter((t) => !free.includes(t))
  }
  return out
}
/** One transaction that sees what the owner may see for a copy (migration 040), and may only change this one organization and what belongs to no organization. */
const within = <T>(url: string, org: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => withClient(url, async (c) => {
  await c.query('BEGIN'); await c.query(`SELECT set_config('app.org',$1,true), set_config('a2a.backup','on',true), set_config('lock_timeout','20s',true)`, [org])
  try { const out = await fn(c); await c.query('COMMIT'); return out } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e }
})
async function holdings(c: pg.Client, org: string, tables: string[]): Promise<Holding[]> {
  const out: Holding[] = []; for (const table of tables) { const rows = (await c.query(`SELECT count(*)::int AS n FROM "${table}" WHERE org_id=$1`, [org])).rows[0].n as number; if (rows) out.push({ table, rows }) }
  return out
}
/** Holds the closure, so that nobody cancels it meanwhile, or says why the organization may not be deleted. */
async function due(c: pg.Client, org: string): Promise<{ keep_until: Date }> {
  if (!(await c.query('SELECT 1 FROM orgs WHERE id=$1 FOR UPDATE', [org])).rowCount) throw new Refused(`没有编号为 ${org} 的组织。什么都没有删除。`)
  const x = (await c.query(`SELECT keep_until, keep_until<=now() AS over FROM org_closures WHERE org_id=$1 AND status='requested' FOR UPDATE`, [org])).rows[0]
  if (!x) throw new Refused('这个组织的所有者没有注销它。什么都没有删除。')
  if (!x.over) throw new Refused(`所有者选定的保留期到 ${time(x.keep_until)} 才满。什么都没有删除。`)
  const files = (await c.query('SELECT count(*)::int AS n FROM exports WHERE org_id=$1 AND object_key IS NOT NULL', [org])).rows[0].n
  if (files) throw new Refused(`还有 ${files} 个导出文件没有删除，服务会在 24 小时内删掉它们。请明天再运行。什么都没有删除。`)
  return x
}
/** Counts first: who runs this sees what is about to go. */
export const showOrg = (url: string, org: string): Promise<string[]> => within(url, org, async (c) => {
  const { keep_until } = await due(c, org), found = await holdings(c, org, await tablesOfOrgs(c))
  return [`组织 ${org}，保留期满于 ${time(keep_until)}。将删除：`, ...found.map((h) => `- ${h.table}：${h.rows} 行`), `一共 ${found.reduce((n, h) => n + h.rows, 0)} 行。成员的账号和他们的其他组织不受影响。`]
})
export const eraseOrg = (url: string, org: string): Promise<string[]> => within(url, org, async (c) => {
  await due(c, org)
  const tables = await tablesOfOrgs(c), before = await holdings(c, org, tables), run = async (sql: string): Promise<number> => (await c.query(sql, [org])).rowCount ?? 0
  // An agent tied to this organization has nowhere to go any more. Its sign-in ends as well.
  await run('DELETE FROM oauth_store WHERE grant_id IN (SELECT grant_id FROM connections WHERE bound_org=$1)')
  await run(`UPDATE connections SET status='revoked', epoch=epoch+1, revoked_at=coalesce(revoked_at,now()), bound_org=NULL, bound_membership_epoch=NULL, auto_lookup_at=NULL WHERE bound_org=$1`)
  // What was asked from outside of any organization can name it too: an answer kept for a repeated call, a question on a page.
  await run(`DELETE FROM idempotency WHERE strpos(response::text, $1)>0`); await run(`DELETE FROM confirmations WHERE strpos(payload::text, $1)>0`)
  for (const t of tables) await run(`DELETE FROM "${t}" WHERE org_id=$1`)
  const orgs = await run('DELETE FROM orgs WHERE id=$1')
  // Row level security hides rows from a DELETE without a word, so this looks again with the right to see every row.
  const left = await holdings(c, org, tables); if (left.length || orgs !== 1) throw new Error(`still there: ${left.map((h) => `${h.table} ${h.rows}`).join(', ') || 'the organization'}. Nothing was deleted`)
  return [...before.map((h) => `- ${h.table}：${h.rows} 行`), `✓ 组织 ${org} 已删除，一共 ${before.reduce((n, h) => n + h.rows, 0) + orgs} 行。${NOTHING}`]
})

interface Account { id: string; created_at: Date; verified_email: string | null; issuer: string }
/** By number or address. An address can have changed hands at the provider, so it can stand for several accounts. */
export const accounts = (url: string, who: string): Promise<Account[]> => withClient(url, async (c) => (await c.query(`SELECT id, created_at, verified_email, issuer FROM users WHERE (id=$1 OR lower(verified_email)=lower($1)) AND issuer<>'deleted' ORDER BY created_at, id`, [who.trim()])).rows)
/** Where the person belongs or belonged. Asked organization by organization, as the owner may only see one at a time. */
const placesOf = (c: pg.Client, id: string): Promise<{ org_id: string; alias: string; status: string }[]> => c.query('SELECT org_id, alias, status FROM memberships WHERE user_id=$1 ORDER BY org_id', [id]).then((r) => r.rows)

export async function showAccount(url: string, who: string): Promise<{ id: string | null; lines: string[] }> {
  const found = await accounts(url, who); if (!found.length) throw new Refused('没有这个账号。什么都没有删除。')
  if (found.length > 1) return { id: null, lines: ['这个邮箱有几个账号。请核对是哪一个，再用账号编号运行：', ...found.map((a) => `- ${a.id}，创建于 ${time(a.created_at)}`)] }
  const [a] = found, places = await within(url, '', (c) => placesOf(c, a!.id)), inside = places.filter((p) => p.status === 'active')
  return { id: a!.id, lines: [`账号 ${a!.id}，创建于 ${time(a!.created_at)}。`, `现在在 ${inside.length} 个组织里${inside.length ? `：${inside.map((p) => p.org_id).join('、')}。会先替他退出，留下的提问和还没有接受的提案会撤回` : ''}。以前在 ${places.length - inside.length} 个组织里。`,
    '将删除：名字、邮箱、Google 账号编号、登录、连接过的智能体、邀请、给 A2A.FUN 团队的反馈和只有他自己能看到的记录。', '组织已接受的内容和反馈保留，名字换成一个不说明身份的代号。'] }
}
/** Leaves every organization by the same way as the person themselves, then takes away what says who it was. */
export async function eraseAccount(url: string, id: string): Promise<string[]> {
  const [account] = (await accounts(url, id)).filter((a) => a.id === id); if (!account) throw new Refused('没有这个账号。什么都没有删除。')
  const places = await within(url, '', (c) => placesOf(c, id)), db = new Db(url, 1), env = { db, now: () => new Date(), log: () => {} } as unknown as Env, active = places.filter((p) => p.status === 'active')
  try {
    // Before anything changes: an organization nobody else owns keeps the account where it is.
    const seen = []; for (const p of active) { const v = await viewLeaving(env, id, p.org_id); if (v?.last) throw new Refused(`他是组织 ${p.org_id} 的最后一位所有者。先由他把所有者权限交给别人，或者注销这个组织。什么都没有删除。`); if (v) seen.push({ org: p.org_id, digest: v.digest }) }
    for (const s of seen) await leaveHere(env, id, s.org, s.digest)
  } catch (e) { if (e instanceof AppError) throw new Refused(`没能退出全部组织：${e.message} 已经退出的不会恢复。请再运行一次。`); throw e } finally { await db.close() }
  const nobody = `deleted-${randomBytes(4).toString('hex')}`
  return withClient(url, async (c) => {
    const out: string[] = [], enter = (org: string) => c.query(`SELECT set_config('app.org',$1,true)`, [org])
    const run = async (what: string, sql: string, params: unknown[]): Promise<void> => { const n = (await c.query(sql, params)).rowCount ?? 0; if (n) out.push(`- ${what}：${n} 行`) }
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.user',$1,true), set_config('a2a.backup','on',true), set_config('lock_timeout','20s',true)`, [id])
    try {
      if ((await c.query(`SELECT 1 FROM users WHERE id=$1 AND issuer<>'deleted' FOR UPDATE`, [id])).rowCount !== 1) throw new Refused('没有这个账号。什么都没有删除。')
      if ((await placesOf(c, id)).some((p) => p.status === 'active')) throw new Refused('他刚刚又加入了一个组织。账号还没有删除，请再运行一次。')
      const { alias, verified_email: email } = (await c.query('SELECT alias, verified_email FROM users WHERE id=$1', [id])).rows[0]
      await run('登录', 'DELETE FROM web_sessions WHERE user_id=$1', [id])
      await run('授权和令牌', `DELETE FROM oauth_store WHERE grant_id IN (SELECT grant_id FROM connections WHERE user_id=$1) OR payload->>'accountId'=$1 OR payload->'session'->>'accountId'=$1`, [id])
      await run('等待确认的内容', 'DELETE FROM confirmations WHERE user_id=$1', [id]); await run('会话', 'DELETE FROM contexts WHERE user_id=$1', [id]); await run('会话请求', 'DELETE FROM context_intents WHERE user_id=$1', [id])
      await run('自动查找的开关记录', 'DELETE FROM lookup_agreements WHERE user_id=$1', [id]); await run('重复请求的记录', 'DELETE FROM idempotency WHERE actor=$1', [id]); await run('下载凭证', 'DELETE FROM download_tickets WHERE user_id=$1', [id])
      await run('连接过的智能体', 'DELETE FROM connections WHERE user_id=$1', [id])
      await run('邀请', 'DELETE FROM invitations WHERE target_user=$1 OR redeemed_by=$1 OR created_by=$1 OR target_email=$2', [id, email])
      // Its words may already be in somebody's work, and nothing else would tell them.
      const working = (await c.query(`SELECT DISTINCT e.task FROM platform_reports r JOIN LATERAL (SELECT what, task FROM platform_report_events WHERE report_id=r.report_id AND what NOT IN ('works','still_wrong') ORDER BY id DESC LIMIT 1) e ON e.what='planned' WHERE r.user_id=$1 ORDER BY 1`, [id])).rows.map((r) => r.task as string)
      await run('给 A2A.FUN 团队的反馈', 'DELETE FROM platform_reports WHERE user_id=$1', [id])
      for (const task of working) out.push(`- 注意：任务 ${task} 依据过他的反馈。停下这项工作，或者只按其他人的反馈继续。`)
      // Answers to others, kept for a month in case the same call comes twice, can hold the address or the name.
      await run('别人重复请求的记录', `DELETE FROM idempotency WHERE strpos(lower(response::text), lower($1))>0 OR EXISTS (SELECT 1 FROM unnest($2::text[]) a WHERE strpos(response::text, to_jsonb(a)::text)>0)`, [email ?? id, [...new Set([alias, ...places.map((p) => p.alias)])]])
      // What was accepted never changes, and a rule of the table sees to that. Only the name on it does, and only here.
      await c.query('ALTER TABLE asset_versions DISABLE TRIGGER freeze_body')
      for (const p of places) {
        await enter(p.org_id)
        await run(`${p.org_id} 提醒时间`, 'DELETE FROM attention_told WHERE org_id=$1 AND user_id=$2', [p.org_id, id]); await run(`${p.org_id} 定时查看`, 'DELETE FROM reminders WHERE org_id=$1 AND user_id=$2', [p.org_id, id]); await run(`${p.org_id} 个人设置`, 'DELETE FROM contribution_preferences WHERE org_id=$1 AND user_id=$2', [p.org_id, id]); await run(`${p.org_id} 贡献提醒`, 'DELETE FROM contribution_notices WHERE org_id=$1 AND user_id=$2', [p.org_id, id])
        await run(`${p.org_id} 版本上的名字`, 'UPDATE asset_versions SET author_alias=$3 WHERE org_id=$1 AND author_id=$2', [p.org_id, id, nobody])
        for (const column of ['follow_up_by', 'followed_up_by']) await run(`${p.org_id} 回访人`, `UPDATE issues SET ${column}=$3 WHERE org_id=$1 AND ${column}=$2`, [p.org_id, p.alias, nobody])
        await run(`${p.org_id} 成员记录`, 'UPDATE memberships SET alias=$3 WHERE org_id=$1 AND user_id=$2', [p.org_id, id, nobody])
      }
      await enter(''); await c.query('ALTER TABLE asset_versions ENABLE TRIGGER freeze_body')
      await run('账号', `UPDATE users SET issuer='deleted', subject=id, alias=$2, verified_email=NULL WHERE id=$1`, [id, nobody])
      const still = (await c.query('SELECT count(*)::int AS n FROM memberships WHERE user_id=$1 AND alias<>$2', [id, nobody])).rows[0].n + (await c.query('SELECT count(*)::int AS n FROM asset_versions WHERE author_id=$1 AND author_alias<>$2', [id, nobody])).rows[0].n
      if (still || !out.some((l) => l.startsWith('- 账号'))) throw new Error(`the name still stands in ${still} rows. The account was not deleted`)
      await c.query('COMMIT')
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e }
    return [...out, `✓ 账号 ${id} 已删除。${NOTHING}他再次用同一个 Google 账号登录，会得到一个新的账号。`]
  })
}
const AGAIN = `请记下这个编号和今天的日期。之前的备份里还有这些内容，最多 ${BACKUP_DAYS} 天后到期。这段时间里如果用较早的备份恢复，恢复后要再删除一次。`

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env['MIGRATE_DATABASE_URL'], [, , step, what] = process.argv, who = process.argv[4] ?? process.env['ERASE_WHO']
  if (!url || !who || !['show', 'delete'].includes(step ?? '') || !['org', 'account'].includes(what ?? '')) { console.error('MIGRATE_DATABASE_URL=<owner> node scripts/erase.ts show|delete org|account <number or address>'); process.exit(2) }
  try {
    if (step === 'show') { const said = what === 'org' ? { id: who, lines: await showOrg(url, who) } : await showAccount(url, who); console.log(said.lines.join('\n')); if (!said.id) process.exitCode = 3 }
    else { const id = what === 'org' ? who : (await showAccount(url, who)).id; if (!id) throw new Refused('这个邮箱有几个账号。什么都没有删除。'); console.log([...(what === 'org' ? await eraseOrg(url, id) : await eraseAccount(url, id)), AGAIN].join('\n')) }
  } catch (e) { console.error(e instanceof Refused ? `✗ ${e.message}` : `✗ 没有完成，数据库没有改动或只退出了组织：${(e as Error).message}`); process.exit(1) }
}
