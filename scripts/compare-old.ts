/**
 * What was taken back after a copy was made, read from the database the copy came from while that one can still be read, and done again in the copy: people who left or
 * lost ownership, licenses, grants, versions and defaults that were stopped, texts that were erased, organizations and accounts that were deleted. It only ever narrows,
 * with one exception: where the copy would be left without any owner, whoever owns the organization in the old database owns it here too. Used by after-restore.ts.
 * The old database is only read. No text of anybody is read or printed: of a text it asks only whether it is still there.
 */
import type pg from 'pg'
import { READING, withClient } from './backup.ts'
import { nameOf, SERVICES } from './admission.ts'
import { eraseAccount, eraseOrg } from './erase.ts'

type Row = Record<string, any>
interface Rule { key: string[]; read: string[]; /** Expressions of which only the truth is read. */ gone?: string[]; /** What to set here, by what is known there; null: nothing. */ take: (old: Row, here: Row) => Row | null; says: string }
const less = (old: string[], here: string[]): string[] | null => { const both = here.filter((x) => old.includes(x)); return both.length < here.length ? both : null }
const sooner = (old: Date | null, here: Date | null): boolean => old !== null && (here === null || old < here)
const some = (set: Row): Row | null => (Object.keys(set).length ? set : null)
const off = (old: Row, here: Row, ...names: string[]): Row => Object.fromEntries(names.filter((n) => here[n] && !old[n]).map((n) => [n, false]))
const STOPPED = ['suspended', 'retired']
const stopped = (old: Row, here: Row): Row | null => (STOPPED.includes(old['status']) && old['status'] !== here['status'] && here['status'] !== 'retired' ? { status: old['status'] } : null)
const next = (old: Row, here: Row): number => Math.max(Number(old['epoch']), Number(here['epoch'])) + 1

/** Memberships, organizations and accounts are dealt with one by one below. */
export const RULES: Record<string, Rule> = {
  orgs: { says: '组织设置关闭', key: ['id'], read: ['auto_suggest', 'auto_archive', 'background_notices', 'platform_feedback', 'ask_colleagues'], take: (o, h) => some(off(o, h, 'auto_suggest', 'auto_archive', 'background_notices', 'platform_feedback', 'ask_colleagues')) },
  licenses: { says: '许可撤销或收窄', key: ['org_id', 'license_id'], read: ['status', 'purposes', 'can_read', 'can_modify', 'can_download', 'can_export', 'valid_until', 'epoch'], take: (o, h) => {
    const set = off(o, h, 'can_read', 'can_modify', 'can_download', 'can_export'), purposes = less(o['purposes'], h['purposes'])
    if (o['status'] === 'revoked' && h['status'] !== 'revoked') set['status'] = 'revoked'
    if (purposes) set['purposes'] = purposes
    if (sooner(o['valid_until'], h['valid_until'])) set['valid_until'] = o['valid_until']
    return some(set) && { ...set, epoch: next(o, h) } } },
  grants: { says: '单独授权撤销', key: ['org_id', 'grant_id'], read: ['status', 'valid_until', 'epoch'], take: (o, h) => (h['status'] !== 'active' ? null : o['status'] === 'revoked' ? { status: 'revoked', epoch: next(o, h) } : sooner(o['valid_until'], h['valid_until']) ? { valid_until: o['valid_until'], epoch: next(o, h) } : null) },
  connector_grants: { says: '业务连接撤销', key: ['org_id', 'connector_id'], read: ['status', 'epoch'], take: (o, h) => (o['status'] === 'revoked' && h['status'] !== 'revoked' ? { status: 'revoked', epoch: next(o, h) } : null) },
  asset_versions: { says: '版本停用', key: ['org_id', 'asset_id', 'revision'], read: ['status', 'revalidate_at', 'held_at', 'first_use_at'], take: (o, h) => some({ ...stopped(o, h), ...(o['held_at'] && !h['held_at'] ? { held_at: o['held_at'], first_use_at: o['first_use_at'], proven_at: null } : {}), ...(sooner(o['revalidate_at'], h['revalidate_at']) ? { revalidate_at: o['revalidate_at'] } : {}) }) },
  capability_versions: { says: '能力停用', key: ['org_id', 'capability_id', 'revision'], read: ['status', 'revalidate_at'], take: (o, h) => some({ ...stopped(o, h), ...(sooner(o['revalidate_at'], h['revalidate_at']) ? { revalidate_at: o['revalidate_at'] } : {}) }) },
  // Another version stands there now. It may not have come back with the copy, so nothing is recommended until somebody chooses again.
  defaults: { says: '默认版本停用', key: ['org_id', 'capability_id', 'task_scope', 'env_id'], read: ['status', 'capability_revision', 'delivery_variant_id', 'delivery_revision', 'generation'], take: (o, h) => (h['status'] === 'active' && (o['status'] !== 'active' || ['capability_revision', 'delivery_variant_id', 'delivery_revision'].some((k) => o[k] !== h[k])) ? { status: 'suspended', generation: Math.max(o['generation'], h['generation']) + 1 } : null) },
  submissions: { says: '撤回或退掉的提案', key: ['org_id', 'submission_id'], read: ['status', 'version'], gone: ['content'], take: (o, h) => (o['content_gone'] && !h['content_gone'] ? { status: o['status'], content: null, version: Math.max(o['version'], h['version']) + 1 } : null) },
  questions: { says: '撤回的提问', key: ['org_id', 'question_id'], read: ['status', 'version'], gone: ['language', 'market'], take: (o, h) => (o['status'] === 'withdrawn' && h['status'] !== 'withdrawn' ? { status: 'withdrawn', settled: false, handler_id: null, task_kind: '', about_id: null, about_rev: null, language: null, market: null, version: Math.max(o['version'], h['version']) + 1 }
    // Erased with the text by whoever dealt with it.
    : some(Object.fromEntries(['language', 'market'].filter((k) => o[`${k}_gone`] && !h[`${k}_gone`]).map((k) => [k, null])))) },
  requests: { says: '撤回的请求', key: ['org_id', 'request_id'], read: ['status', 'version'], take: (o, h) => (o['status'] === 'withdrawn' && h['status'] !== 'withdrawn' ? { status: 'withdrawn', text: null, answer: null, other_id: null, task_kind: null, version: Math.max(o['version'], h['version']) + 1 } : null) },
  question_events: { says: '清除的提问文字', key: ['org_id', 'id'], read: [], gone: ['text'], take: (o, h) => (o['text_gone'] && !h['text_gone'] ? { text: null } : null) },
  use_rechecks: { says: '清除的复核备注', key: ['org_id', 'id'], read: [], gone: ['note'], take: (o, h) => (o['note_gone'] && !h['note_gone'] ? { note: null, look_again: null } : null) },
  imports: { says: '作废的导入内容', key: ['org_id', 'import_id'], read: ['status'], gone: ['rows'], take: (o, h) => (o['rows_gone'] && !h['rows_gone'] ? { status: o['status'], rows: null } : null) },
  contribution_preferences: { says: '个人提醒关闭', key: ['org_id', 'user_id'], read: ['notices'], take: (o, h) => some(off(o, h, 'notices')) },
}
const PEOPLE = 'SELECT org_id, user_id, alias, status, permissions, epoch, joined_at, ended_at FROM memberships'

export interface Change { table: string; says: string; key: Row; set: Row }
export interface Difference {
  /** The last thing each of them knows of. */ upTo: Date | null; copyUpTo: Date | null
  changes: Change[]; orgsGone: string[]; accountsGone: string[]
  /** What nobody but the operator can settle: the copy stays shut while there is any. */ open: string[]
  /** Came later and is not in the copy: they have to be invited again. */ missing: number
}
/** Why the other database proves nothing about this copy. */
export class NoEvidence extends Error {}

async function read(c: pg.Client): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>(), rows = async (q: string) => (await c.query(q)).rows as Row[]
  for (const [t, r] of Object.entries(RULES)) out.set(t, await rows(`SELECT ${[...r.key, ...r.read, ...(r.gone ?? []).map((g) => `${g} IS NULL AS ${g}_gone`)].join(', ')} FROM ${t}`))
  out.set('memberships', await rows(PEOPLE)); out.set('users', await rows('SELECT id, issuer FROM users')); out.set('org_closures', await rows('SELECT * FROM org_closures'))
  out.set('last', await rows('SELECT max(at) AS at FROM audit_log')); out.set('first', await rows('SELECT org_id, id, at, action FROM audit_log ORDER BY at, id LIMIT 1'))
  out.set('chosen', await rows(`SELECT org_id, object_ref, at FROM audit_log WHERE actor='operator' AND action='member.permissions' AND detail->>'after_restore'='true'`))
  return out
}
/** One state of the whole database, whatever happens in it meanwhile. */
const state = (url: string, old: boolean): Promise<Map<string, Row[]>> => withClient(url, async (c) => {
  if (old && (await c.query(SERVICES)).rows[0].n) throw new NoEvidence('旧库还有服务连着，核对的同时还会有人被移除或撤回。请先在 Render 暂停服务 a2a-api，等一分钟，再运行同一条命令')
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); const s = await read(c); await c.query('COMMIT'); return s
}, READING)
const at = (s: Map<string, Row[]>): Date | null => s.get('last')![0]!['at']
const placeOf = (u: string): Promise<string> => withClient(u, async (c) => (await c.query(`SELECT (SELECT system_identifier FROM pg_control_system())::text||'/'||(SELECT oid FROM pg_database WHERE datname=current_database())::text||'/'||coalesce(host(inet_server_addr()),'') AS p`)).rows[0].p)

/**
 * What stands at this moment, for the day on which the database itself can no longer be read: organizations, people, versions and questions by their ids, with status, dates and
 * epochs. No name, no address, no title and no text. It is kept apart from the database and from its backups. It knows nothing of what happened after it was made.
 */
export interface Kept { what: 'a2a-taken-back'; format: 1; made_at: string; name: string; place: string; rows: Record<string, Row[]> }
export async function keepRecord(url: string): Promise<Kept> {
  const s = await state(url, false), rows = Object.fromEntries(s)
  rows['memberships'] = rows['memberships']!.map(({ alias: _, ...m }) => m); rows['users'] = rows['users']!.map((u) => ({ id: u['id'], issuer: u['issuer'] === 'deleted' ? 'deleted' : 'there' }))
  return { what: 'a2a-taken-back', format: 1, made_at: new Date().toISOString(), name: nameOf(url), place: await placeOf(url), rows }
}
const NOT_WHOLE = '这份撤销清单不完整，或不是 A2A.FUN 写的，不能用来核对'
/** Dates are dates again. A record that lacks any table proves nothing about it, so it counts for nothing. */
export function readRecord(text: string): Kept {
  let k: Kept; try { k = JSON.parse(text, (_, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) ? new Date(v) : v)) as Kept } catch { throw new NoEvidence(NOT_WHOLE) }
  if (k?.what !== 'a2a-taken-back' || k.format !== 1 || typeof k.name !== 'string' || typeof k.place !== 'string' || ![...Object.keys(RULES), 'memberships', 'users', 'org_closures', 'last', 'first', 'chosen'].every((t) => Array.isArray(k.rows?.[t])) || !(k.rows['last']![0]?.['at'] instanceof Date)) throw new NoEvidence(NOT_WHOLE)
  return k
}

export async function compare(from: string | Kept, url: string): Promise<Difference> {
  if (typeof from === 'string' ? nameOf(from) === nameOf(url) && await placeOf(from) === await placeOf(url) : from.name === nameOf(url) && from.place === await placeOf(url)) throw new NoEvidence(typeof from === 'string' ? '粘贴的是同一个数据库。旧库是出问题之前一直在使用的那个' : '这份清单就是从这个库写下的，不能用来核对它自己')
  const old = typeof from !== 'string' ? new Map(Object.entries(from.rows)) : await state(from, true).catch((e) => { if (['42P01', '42703'].includes(e.code)) throw new NoEvidence('旧库的版本比这里的代码旧，不能自动比对'); throw e }), here = await state(url, false)
  // The first thing the old one knows of has to stand here as well, word for word. The first here may be gone there, with its organization.
  const a = old.get('first')![0], b = a && await withClient(url, async (c) => (await c.query('SELECT at, action FROM audit_log WHERE org_id=$1 AND id=$2', [a['org_id'], a['id']])).rows[0] as Row | undefined, READING)
  if (!a || !b || a['action'] !== b['action'] || +a['at'] !== +b['at']) throw new NoEvidence('这两个数据库不是同一个来源，最早的操作记录对不上')
  const upTo = at(old), chosen = new Set(here.get('chosen')!.filter((r) => r['at'] > upTo!).map((r) => `${r['org_id']} ${String(r['object_ref']).replace(/^user:/, '')}`))
  // What the operator did here since is later than anything in the old one, and is no sign that this copy knows more.
  const copyUpTo = await withClient(url, async (c) => (await c.query(`SELECT max(at) AS at FROM audit_log WHERE actor<>'operator'`)).rows[0].at as Date | null, READING)
  if (!upTo || (copyUpTo && copyUpTo > upTo)) throw new NoEvidence(`${typeof from === 'string' ? '旧库' : '清单'}的最后一条记录比恢复出来的库还早，不能说明后来发生了什么`)
  const changes: Change[] = [], open: string[] = [], orgsThere = new Set(old.get('orgs')!.map((o) => o['id'])), orgsGone = here.get('orgs')!.map((o) => o['id'] as string).filter((id) => !orgsThere.has(id))
  const inGone = (r: Row) => orgsGone.includes(r['org_id'] ?? r['id'])
  const known = new Map(old.get('users')!.map((u) => [u['id'], u['issuer']])), accountsGone = here.get('users')!.filter((u) => u['issuer'] !== 'deleted' && (known.get(u['id']) ?? 'deleted') === 'deleted').map((u) => u['id'] as string)
  const by = (rows: Row[], key: string[]) => new Map(rows.map((r) => [JSON.stringify(key.map((k) => String(r[k]))), r])), pick = (r: Row, key: string[]) => Object.fromEntries(key.map((k) => [k, r[k]]))
  for (const [table, rule] of Object.entries(RULES)) {
    const there = by(old.get(table)!, rule.key)
    for (const h of here.get(table)!) { if (inGone(h)) continue; const o = there.get(JSON.stringify(rule.key.map((k) => String(h[k])))), set = o && rule.take(o, h); if (set) changes.push({ table, says: rule.says, key: pick(h, rule.key), set }) }
  }
  const closing = by(here.get('org_closures')!, ['org_id', 'closure_id'])
  for (const o of old.get('org_closures')!) if (o['status'] === 'requested' && !closing.has(JSON.stringify([o['org_id'], o['closure_id']])) && here.get('orgs')!.some((x) => x['id'] === o['org_id'])) changes.push({ table: 'org_closures', says: '组织注销', key: pick(o, ['org_id', 'closure_id']), set: o })

  const PERSON = ['org_id', 'user_id'], there = by(old.get('memberships')!, PERSON), mine = here.get('memberships')!.filter((m) => !inGone(m)); let missing = 0
  const later = new Map<string, Change>(), owns = (m: Row) => m['status'] === 'active' && m['permissions'].includes('owner')
  for (const m of mine) {
    const o = there.get(JSON.stringify([m['org_id'], m['user_id']])); if (!o) { open.push(`旧库里没有 ${m['alias']}（${m['org_id']}）的成员记录`); continue }
    if (m['status'] !== 'active') { if (o['status'] === 'active') missing++; continue }
    let set: Row | null = null, says = ''
    if (o['status'] !== 'active') { set = { status: o['status'], ended_at: o['ended_at'] }; says = '离开的成员' }
    else {
      const kept = less(o['permissions'], m['permissions']), again = +o['joined_at'] !== +m['joined_at']
      if (kept?.includes('member') && !(m['permissions'].filter((x: string) => !kept.includes(x)).join() === 'owner' && chosen.has(`${m['org_id']} ${m['user_id']}`))) { set = { permissions: kept }; says = '收回的权限' }
      if (again) { set = { ...set, joined_at: o['joined_at'] }; says ||= '离开后重新加入' }
    }
    if (set) later.set(`${m['org_id']} ${m['user_id']}`, { table: 'memberships', says, key: pick(m, PERSON), set: { ...set, epoch: next(o, m) } })
  }
  missing += [...there.values()].filter((o) => o['status'] === 'active' && orgsThere.has(o['org_id']) && !mine.some((m) => m['org_id'] === o['org_id'] && m['user_id'] === o['user_id']) && here.get('orgs')!.some((x) => x['id'] === o['org_id'])).length
  for (const org of new Set(mine.filter(owns).map((m) => m['org_id'] as string))) {
    const people = mine.filter((m) => m['org_id'] === org), change = (m: Row) => later.get(`${org} ${m['user_id']}`), stays = (m: Row) => (change(m)?.set['status'] ?? m['status']) === 'active', after = (m: Row): string[] => change(m)?.set['permissions'] ?? m['permissions']
    if (people.some((m) => stays(m) && after(m).includes('owner'))) continue
    const heirs = people.filter((m) => stays(m) && owns(there.get(JSON.stringify([org, m['user_id']]))!))
    for (const m of heirs) { const c = change(m), o = there.get(JSON.stringify([org, m['user_id']]))!; later.set(`${org} ${m['user_id']}`, { table: 'memberships', says: '接手的所有者', key: pick(m, PERSON), set: { ...c?.set, permissions: [...after(m), 'owner'], epoch: next(o, m) } }) }
    // Taking the last one out would leave nobody who may enter. The operator names a successor in the list of owners.
    if (!heirs.length) for (const m of people.filter(owns)) if (change(m)) { later.delete(`${org} ${m['user_id']}`); open.push(`${m['alias']} 在旧库里已经不是组织 ${org} 的所有者，但接手的人不在这个库里。请在下面的列表里选他，并指定接手的人`) }
  }
  return { upTo, copyUpTo, changes: [...later.values(), ...changes], orgsGone, accountsGone, open, missing }
}
export const left = (d: Difference): number => d.changes.length + d.orgsGone.length + d.accountsGone.length + d.open.length
export function summary(d: Difference): string[] {
  const n = new Map<string, number>(); for (const c of d.changes) n.set(c.says, (n.get(c.says) ?? 0) + 1)
  if (d.orgsGone.length) n.set('已删除的组织（会整个删除）', d.orgsGone.length); if (d.accountsGone.length) n.set('已删除的账号（会再删除一次）', d.accountsGone.length)
  return [...[...n].map(([k, x]) => `  - ${k}：${x} 项`), ...d.open.map((o) => `  ✗ ${o}`)]
}

/** All of the changes or none. Then deletes what had been deleted. Look again afterwards: only a comparison without any difference counts. */
export async function takeBackAgain(url: string, d: Difference): Promise<void> {
  await withClient(url, async (c) => {
    // Row level security hides rows from an UPDATE without a word. So it is lifted inside this one transaction, in which nobody else can read the tables.
    await c.query(`BEGIN; SET LOCAL lock_timeout='20s'`); if ((await c.query(SERVICES)).rows[0].n) throw new Error('有服务正连着这个数据库')
    const tables = [...new Set(['orgs', 'audit_log', 'exports', 'org_closures', ...d.changes.map((x) => x.table)])]
    for (const t of tables) await c.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`)
    const orgs = new Map<string, Record<string, number>>()
    for (const x of d.changes) {
      const org = (x.key['org_id'] ?? x.key['id']) as string, count = orgs.get(org) ?? {}; count[x.table] = (count[x.table] ?? 0) + 1; orgs.set(org, count)
      if (x.table === 'org_closures') { const cols = Object.keys(x.set); await c.query(`INSERT INTO org_closures(${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(x.set)); continue }
      const set = Object.entries(x.set), key = Object.entries(x.key), n = (await c.query(`UPDATE ${x.table} SET ${set.map(([k], i) => `${k}=$${i + 1}`).join(', ')} WHERE ${key.map(([k], i) => `${k}=$${set.length + i + 1}`).join(' AND ')}`, [...set.map(([, v]) => v), ...key.map(([, v]) => v)])).rowCount
      if (n !== 1) throw new Error(`${x.table}: ${n} rows instead of one`)
    }
    for (const [org, count] of orgs) {
      await c.query('UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id=$1', [org])
      await c.query(`INSERT INTO audit_log(org_id,actor,action,detail) VALUES ($1,'operator','restore.taken_back',$2)`, [org, JSON.stringify({ after_restore: true, old_until: d.upTo, copy_until: d.copyUpTo, changed: count })])
    }
    // The old one was allowed to go: its owner had closed it, the time was over and its files were deleted. The same way out is opened here.
    for (const org of d.orgsGone) {
      await c.query('UPDATE exports SET object_key=NULL WHERE org_id=$1', [org]); await c.query(`UPDATE org_closures SET keep_until=now() WHERE org_id=$1 AND status='requested'`, [org])
      await c.query(`INSERT INTO org_closures(org_id,closure_id,keep_until,backups,requested_by,requested_at) SELECT $1,'deleted_again',now(),'expire_normally','operator',now() WHERE NOT EXISTS (SELECT 1 FROM org_closures WHERE org_id=$1 AND status='requested')`, [org])
    }
    for (const t of tables) await c.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`)
    await c.query('COMMIT')
  })
  for (const org of d.orgsGone) await eraseOrg(url, org)
  for (const id of d.accountsGone) await eraseAccount(url, id)
}
