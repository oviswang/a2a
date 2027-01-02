/** Licenses, per-person grants and immediate suspension. Narrowing works from the same transaction on. */
import { defineOp, type Confirm, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { refuseWhenPaused } from '#core/stop.ts'
import { COPIES_REMAIN, doUrl, newId, pageOf, plainTitle, type Json } from '#core/util.ts'
import { ifVisible, lockGraph } from '../capabilities/graph.ts'
import { accessParams, assetVersion, isKeeper, maintainerOf, maintains, rightsNarrowed } from '../access.ts'
import { refuseUnsafe } from './checks.ts'
import { REF, activeMember, array, bodyFor, fixedRef, holdMembers, input, latestVisible, readCursor, text, writeCursor, type Version } from './common.ts'
import { KINDS_CONFIRMED } from './first-use.ts'
import { otherwise } from './find.ts'
import { askOrGoOn, holdYes, inChatNow, marked, noteYes, onlyOnPage, SAID, shownAs, type Before, type Said } from './in-chat.ts'
import { fromWhen, goBack, holdsNow, holdStop, isBack, lastStop, mayStop, noteStop, oneLine, ownOrdinary, returnable, sayPast, startsOn, stopVersion, undoOf, wayBackFrom, WENT_BACK, wouldReturn } from './stop.ts'
import { PAST, PAST_WORDS, pastOf, UNTOLD, WHY, type Past } from './stop-words.ts'

const CAN = ['can_read', 'can_modify', 'can_download', 'can_export'] as const
const WHEN = { type: ['string', 'null'], format: 'date-time', description: 'With a time zone. null means no end.' }
interface License { action: 'create' | 'update' | 'revoke'; license_id: string; label?: string; purposes?: string[]; can_read?: boolean; can_modify?: boolean; can_download?: boolean; can_export?: boolean; valid_from?: string; valid_until?: string | null; expected_epoch?: number }
const shown = (l: Row) => ({ license_id: l['license_id'], label: l['label'], purposes: l['purposes'], ...Object.fromEntries(CAN.map((k) => [k, l[k]])), valid_from: l['valid_from'], valid_until: l['valid_until'], epoch: l['epoch'], status: l['status'] })

/** SQL on a version `v`: it is shared under this license, or is a resource that is itself used under it. */
const UNDER = (license: string): string => `(v.license_id=${license} OR (v.kind='resource' AND EXISTS (SELECT 1 FROM asset_details d WHERE d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision AND d.details->>'rights_ref'=${license})))`
const end = (l: Row): number => l['valid_until']?.getTime() ?? Infinity
/** True when `b` allows anything that `a` does not. */
const allowsMore = (a: Row, b: Row): boolean => CAN.some((k) => b[k] && !a[k]) || b['purposes'].some((p: string) => !a['purposes'].includes(p)) || b['valid_from'] < a['valid_from'] || end(b) > end(a)

/** What a call would do to the license. Holds its lock, so the preview or the handler acts on exactly this. */
async function licenseChange(ctx: Ctx, i: License): Promise<{ old: Row | undefined; next: Row; widens: boolean; narrows: boolean }> {
  refuseUnsafe(ctx, { purpose: [i.label ?? '', ...(i.purposes ?? [])] })
  await ctx.tx.lock(`license:${ctx.org.id}:${i.license_id}`)
  const old = await ctx.tx.one('SELECT * FROM licenses WHERE org_id=$1 AND license_id=$2 FOR UPDATE', [ctx.org.id, i.license_id])
  if (i.action === 'create') {
    if (old) return fail('CONFLICT', '这个许可编号已经存在。')
    if (!i.label || !i.purposes?.length) return fail('INVALID', '新许可需要名称和用途。')
  } else if (!old) return notFound()
  if (old && i.expected_epoch !== undefined && i.expected_epoch !== old['epoch']) return fail('CONFLICT', '许可已有变化，请重新查看。')
  if (i.action === 'revoke') return { old, next: old!, widens: false, narrows: true }
  if (old?.['status'] === 'revoked') return fail('CONFLICT', '许可已撤销，请新建一份。')
  const next: Row = {
    label: i.label ?? old?.['label'], purposes: i.purposes ?? old?.['purposes'], ...Object.fromEntries(CAN.map((k) => [k, i[k] ?? old?.[k] ?? false])),
    valid_from: i.valid_from ? new Date(i.valid_from) : old?.['valid_from'] ?? ctx.now, valid_until: i.valid_until === undefined ? old?.['valid_until'] ?? null : i.valid_until && new Date(i.valid_until),
  }
  if (end(next) <= next['valid_from'].getTime()) return fail('INVALID', '结束时间必须晚于开始时间。')
  const widens = !old || allowsMore(old, next), narrows = !!old && allowsMore(next, old)
  if (widens || !narrows) await refuseWhenPaused(ctx.tx, ctx.org.id)
  return { old, next, widens, narrows }
}

const TERMS: [string, string][] = [['label', '名称'], ['purposes', '用途'], ['can_read', '允许阅读'], ['can_modify', '允许修改'], ['can_download', '允许下载'], ['can_export', '允许导出'], ['valid_from', '生效时间'], ['valid_until', '有效期至']]
/** Every term as it would stand, and how it stood before. */
function terms(old: Row | undefined, next: Row): Json {
  const say = (k: string, l: Row | undefined): Json => { const v = l?.[k]; return !l ? null : v instanceof Date ? v.toISOString() : v ?? (k === 'valid_until' ? '长期' : null) }
  return TERMS.map(([k, field]) => ({ field, before: say(k, old), after: say(k, next) })).filter((t) => JSON.stringify(t.before) !== JSON.stringify(t.after))
}

/** All of what a call would do, also where it needs no approval in a chat: the page for licenses shows it before anything. */
export async function previewLicense(ctx: Ctx, i: License): Promise<Confirm & { widens: boolean }> {
  const { old, next, widens, narrows } = await licenseChange(ctx, i)
  if (old) i.expected_epoch = old['epoch']                    // the approval counts only for a change from the terms shown here
  const { n } = (await ctx.tx.one(`SELECT count(*)::int AS n FROM asset_versions v WHERE v.org_id=$1 AND ${UNDER('$2')}`, [ctx.org.id, i.license_id]))!, now = '确认后立即对这份许可下的所有版本生效。'
  return { widens, preview: { 操作: i.action === 'revoke' ? '撤销许可' : !old ? '新建许可' : widens ? '放宽许可' : narrows ? '收窄许可' : '修改名称', license_id: i.license_id, 许可名称: next['label'], ...(i.action === 'revoke' ? {} : { 变化: terms(old, next) }), 影响的版本数: n,
    说明: !old ? '确认后，成员可以选用这份许可共享内容。' : i.action === 'revoke' ? '确认后，这份许可下的所有版本立即不能再使用，也不能恢复这份许可。已经读到或下载的内容无法收回。' : narrows ? `${now}已经做好的导出会失效，已经读到或下载的内容无法收回。` : now } }
}

const license = defineOp<License, unknown>({
  name: 'manage_license', title: '管理许可', scope: 'org', allow: ['owner'], sensitive: true, page: () => 'licenses', write: true, allowWhenPaused: true, confirmSometimes: true,
  description: 'Use when an owner creates, changes or revokes a license that assets are shared under. Everything not granted is refused. Creating one, or allowing more than before (an action, a purpose, an earlier start, a later or no end), needs the owner\'s approval on the trusted page. Narrowing or revoking applies at once to every version under the license, and invalidates finished exports; a revoked license cannot be revived. Get the current terms and epoch from list_licenses. Returns the license as it now stands. Copies people already read cannot be recalled.',
  input: input({ action: { enum: ['create', 'update', 'revoke'] }, license_id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,79}$' }, label: text(120), purposes: array(text(80)), ...Object.fromEntries(CAN.map((k) => [k, { type: 'boolean' }])),
    valid_from: { type: 'string', format: 'date-time' }, valid_until: WHEN, expected_epoch: { type: 'integer', minimum: 1 } }, ['action', 'license_id']),
  confirm: async (ctx, i) => {
    const { widens, preview } = await previewLicense(ctx, i)
    return widens ? { preview } : null
  },
  handler: async (ctx, i) => {
    const { old, next, widens, narrows } = await licenseChange(ctx, i)
    if (widens && !ctx.confirmed) return fail('CONFIRMATION_REQUIRED', '放宽许可需要本人在安全页面确认。')
    if (i.action === 'revoke') {
      if (old!['status'] === 'revoked') return shown(old!)
      const r = await ctx.tx.one(`UPDATE licenses SET status='revoked', epoch=epoch+1 WHERE org_id=$1 AND license_id=$2 RETURNING *`, [ctx.org.id, i.license_id])
      return narrowed(ctx, r!, 'license_revoked')
    }
    const r = await ctx.tx.one(
      `INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_modify,can_download,can_export,valid_from,valid_until,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (org_id,license_id) DO UPDATE SET label=excluded.label, purposes=excluded.purposes, can_read=excluded.can_read, can_modify=excluded.can_modify, can_download=excluded.can_download, can_export=excluded.can_export,
         valid_from=excluded.valid_from, valid_until=excluded.valid_until, epoch=licenses.epoch+1 RETURNING *`,
      [ctx.org.id, i.license_id, next['label'], next['purposes'], ...CAN.map((k) => next[k]), next['valid_from'], next['valid_until'], ctx.user.id, ctx.now])
    // A renewed license takes what it covers off the list of affected versions.
    if (old && !narrows) await ctx.enqueue('impact.rebuild', `license:${i.license_id}:epoch:${r!['epoch']}`, { cause: 'license_updated', ref: `license:${i.license_id}` })
    return narrows ? narrowed(ctx, r!, 'license_narrowed') : (await ctx.audit(old ? 'license.updated' : 'license.created', `license:${i.license_id}`), shown(r!))
  },
})
async function narrowed(ctx: Ctx, l: Row, cause: string) {
  await rightsNarrowed(ctx, cause, `license:${l['license_id']}`)
  await ctx.audit(cause.replace('_', '.'), `license:${l['license_id']}`)
  return shown(l)
}

const listLicenses = defineOp<{ cursor?: string; limit?: number }, unknown>({
  name: 'list_licenses', title: '查看许可', scope: 'org', write: false,
  description: 'Use before prepare_share to find a license_id, or when an owner reviews licenses. Members get the licenses in force now: id, name, purposes, what each allows and its end date. Owners get all of them, with start, status, epoch (pass it to manage_license as expected_epoch) and the number of versions under each. Let the person choose the license; do not pick one for them.',
  input: input({ cursor: text(2000), limit: { type: 'integer', minimum: 1, maximum: 50 } }),
  handler: async (ctx, { cursor, limit = 50 }) => {
    const owner = ctx.org.permissions.has('owner'), at = readCursor(ctx, ['licenses'], cursor, 1)
    const rows = await ctx.tx.rows(
      `SELECT l.*, (SELECT count(*)::int FROM asset_versions v WHERE v.org_id=l.org_id AND ${UNDER('l.license_id')} AND ($3 OR v.scope<>'restricted')) AS versions FROM licenses l
       WHERE l.org_id=app_org() AND ($1 OR (l.status='active' AND l.valid_from<=$2 AND (l.valid_until IS NULL OR l.valid_until>$2))) AND ($4::text IS NULL OR l.license_id>$4) ORDER BY l.license_id LIMIT $5`,
      [owner, ctx.now, ctx.org.trusted, at?.[0] ?? null, limit + 1])
    const items = rows.slice(0, limit).map((l) => {
      const { valid_from, epoch, status, ...open } = shown(l)
      return owner ? { ...open, valid_from, epoch, status, versions: l['versions'] } : open
    })
    return { items, ...(rows.length > limit ? { next_cursor: writeCursor(ctx, ['licenses'], [items.at(-1)!.license_id]) } : {}) }
  },
})

const NO_KEEPER = `NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=s.org_id AND m.user_id=s.maintainer_id AND m.status='active' AND m.permissions && ARRAY['maintainer','owner'])`
/**
 * Who has access to one asset is decided by its maintainer, or by an owner. Owners do not see every
 * restricted asset; one without a working maintainer is the exception, so that somebody can act.
 * Returns whether that covers every version of it. Otherwise only those this person may see, and the
 * grants on the others are not to be mentioned.
 */
async function governs(ctx: Ctx, assetId: string, revision: number | null): Promise<boolean> {
  const seen = await ctx.tx.one(
    `SELECT s.maintainer_id=$1 OR ($6 AND ${NO_KEEPER}) AS whole FROM assets s WHERE s.org_id=app_org() AND s.asset_id=$4 AND ($5::int IS NULL OR EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=s.org_id AND v.asset_id=s.asset_id AND v.revision=$5)) AND (
       EXISTS (SELECT 1 FROM asset_access($1,$2,$3) a WHERE a.asset_id=s.asset_id AND a.can_see AND ($5::int IS NULL OR a.revision=$5)) OR s.maintainer_id=$1
       OR ($6 AND ${NO_KEEPER}))`,
    [...accessParams(ctx), assetId, revision, ctx.org.permissions.has('owner')])
  if (!seen) return notFound()
  if (!(await maintains(ctx, 'asset', assetId))) return fail('FORBIDDEN', '只有这项资产的维护人或组织所有者可以调整访问权限。')
  return seen['whole']
}
/** Whether this person decides on access to every version of it, and so may be told who has that. */
export const governsAll = async (ctx: Ctx, assetId: string): Promise<boolean> => (await maintains(ctx, 'asset', assetId)) && governs(ctx, assetId, null)
/** SQL on a `revision`: one of the asset in $4 this person may see, or every one when $5. */
const KNOWN = (revision: string): string => `($5 OR ${revision} IN (SELECT a.revision FROM asset_access($1,$2,$3) a WHERE a.asset_id=$4 AND a.can_see))`

/** The page of one asset, or the list of those with chosen readers. */
const ofAsset = pageOf('access', 'asset_id')
interface Grant { asset_id: string; revision?: number; user_id: string; actions: string[]; purpose: string; valid_until?: string
  /** Set by the preview, never by the caller: the membership the approval is for. Coming back starts another. */
  member_since?: string }
/** Nobody opens a version to others that they may not see themselves. So only somebody who may see every version can leave the number out. */
async function grantable(ctx: Ctx, i: Grant): Promise<void> {
  if (!await governs(ctx, i.asset_id, i.revision ?? null) && i.revision === undefined) fail('PRECONDITION', '这项内容可能有你看不到的版本，所以请用 revision 写明要授权哪一个你能看到的版本（list_access 会列出），或者请它的维护人授权。')
}
const grant = defineOp<Grant, unknown>({
  name: 'grant_access', title: '授予访问权限', scope: 'org', allow: ['maintainer', 'owner'], sensitive: true, page: ofAsset, write: true,
  description: 'Use when the maintainer of a restricted asset, or an owner, wants to let one member read, download or review it. That person confirms on the trusted page. Each action is separate: read does not include download. Without revision it covers all revisions, including future ones; only its maintainer can do that, or an owner while nobody maintains it. Anybody else names one revision they can see. Of a method that may only be called, only review can be granted. Returns grant_id. list_access shows who has access already. It does not change the license, which still applies.',
  input: input({ asset_id: text(80), revision: { type: 'integer', minimum: 1 }, user_id: text(100), actions: { ...array({ enum: ['read', 'download', 'review'] }, 3), minItems: 1 }, purpose: text(200), valid_until: { type: 'string', format: 'date-time' } }, ['asset_id', 'user_id', 'actions', 'purpose']),
  confirm: async (ctx, i) => {
    refuseUnsafe(ctx, { purpose: i.purpose })
    await grantable(ctx, i)
    const m = await activeMember(ctx, i.user_id)
    if (i.valid_until && new Date(i.valid_until) <= ctx.now) return fail('INVALID', '结束时间必须在将来。')
    i.member_since = m['joined_at']
    if (!i.actions.includes('review') && !await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=$1 AND asset_id=$2 AND ($3::int IS NULL OR revision=$3) AND scope<>'callable'`, [ctx.org.id, i.asset_id, i.revision ?? null])) return fail('INVALID', '这是仅可调用的方法，正文不能授权阅读或下载。需要复验时请授予评审。')
    const v = i.revision ? await ifVisible(assetVersion(ctx, i.asset_id, i.revision, 'can_see')) : await latestVisible(ctx, i.asset_id)
    return { preview: { title: v?.['title'] ?? '你没有权限查看标题', asset_id: i.asset_id, revision: i.revision ?? null, member: m['alias'], actions: i.actions, purpose: i.purpose, valid_until: i.valid_until ?? null } }
  },
  handler: async (ctx, i) => {
    await grantable(ctx, i)
    const [m] = await holdMembers(ctx, [i.user_id], { [i.user_id]: i.member_since })        // a removal under way must not miss this grant
    if (!m) return notFound()
    if (!m['stayed']) return fail('CONFIRMATION_REQUIRED', '对方在你确认后离开并重新加入过，请重新预览并确认。')
    const id = newId('grant')
    await ctx.tx.run('INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,valid_until,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [ctx.org.id, id, i.asset_id, i.revision ?? null, i.user_id, i.actions, i.purpose, i.valid_until ?? null, ctx.user.id, ctx.now])
    await ctx.audit('grant.created', `asset:${i.asset_id}`, { grant: id, user: i.user_id, actions: i.actions })
    return { grant_id: id, asset_id: i.asset_id, revision: i.revision ?? null, user_id: i.user_id, actions: i.actions }
  },
})

interface ListAccess { asset_id: string; revision?: number; cursor?: string; limit?: number }
const listAccess = defineOp<ListAccess, unknown>({
  name: 'list_access', title: '查看谁有访问权限', scope: 'org', allow: ['maintainer', 'owner'], sensitive: true, page: ofAsset, write: false,
  description: 'Use when the maintainer of an asset, or an owner, asks who was given access to it, for example before revoke_access. Returns the versions with who can find each (org, restricted, callable), and every grant in force now: member, actions, revision, purpose, end and grant_id. Without a grant, authors still see their own versions, and everybody in the organization reads what is open to it. Versions that this person may not see are left out, with their grants, unless they maintain the asset or nobody does. Opens no content.',
  input: input({ asset_id: text(80), revision: { type: 'integer', minimum: 1, description: 'Only this one and the grants that cover it.' }, cursor: text(2000), limit: { type: 'integer', minimum: 1, maximum: 50 } }, ['asset_id']),
  handler: async (ctx, { cursor, limit = 50, ...i }) => {
    const at = readCursor(ctx, ['access', i], cursor, 1), whole = await governs(ctx, i.asset_id, i.revision ?? null), of = [...accessParams(ctx), i.asset_id, whole, i.revision ?? null]
    const versions = await ctx.tx.rows(`SELECT revision, status, scope FROM asset_versions WHERE org_id=app_org() AND asset_id=$4 AND ($6::int IS NULL OR revision=$6) AND ${KNOWN('revision')} ORDER BY revision DESC LIMIT 50`, of)
    const rows = await ctx.tx.rows(`SELECT g.grant_id, g.user_id, m.alias, g.actions, g.revision, g.purpose, g.valid_until, g.created_at FROM grants g JOIN memberships m ON m.org_id=g.org_id AND m.user_id=g.user_id AND m.status='active'
      WHERE g.org_id=app_org() AND g.asset_id=$4 AND (g.revision IS NULL OR (($6::int IS NULL OR g.revision=$6) AND ${KNOWN('g.revision')})) AND g.status='active' AND (g.valid_until IS NULL OR g.valid_until>$3) AND ($7::text IS NULL OR g.grant_id>$7) ORDER BY g.grant_id LIMIT $8`, [...of, at?.[0] ?? null, limit + 1])
    const grants = rows.slice(0, limit)
    return { asset_id: i.asset_id, maintainer: await maintainerOf(ctx, i.asset_id), versions,
      grants: grants.map((g) => ({ grant_id: g['grant_id'], user_id: g['user_id'], member: g['alias'], actions: g['actions'], revision: g['revision'], purpose: g['purpose'], valid_until: g['valid_until'], granted_at: g['created_at'] })),
      ...(rows.length > limit ? { next_cursor: writeCursor(ctx, ['access', i], [grants.at(-1)!['grant_id']]) } : {}) }
  },
})

const revoke = defineOp<{ grant_id?: string; asset_id?: string; user_id?: string }, unknown>({
  name: 'revoke_access', title: '收回访问权限', scope: 'org', allow: ['maintainer', 'owner'], sensitive: true, page: ofAsset, write: true, allowWhenPaused: true,
  description: 'Use when the maintainer of a restricted asset, or an owner, takes access to it away from a member. Give grant_id, or asset_id with user_id to end every grant that person has on it. Works at once, also for links, downloads and finished exports. What was already read cannot be recalled.',
  input: input({ grant_id: { ...text(80), description: 'One grant. Give this, or asset_id with user_id, not both.' }, asset_id: { ...text(80), description: 'Together with user_id.' }, user_id: { ...text(100), description: 'Together with asset_id.' } }),
  handler: async (ctx, i) => {
    // Not a oneOf in the schema: some model providers refuse a whole request over one tool with that at the root.
    if (!i.grant_id === !(i.asset_id && i.user_id)) return fail('INVALID', '请只用一种方式指明：grant_id，或 asset_id 加 user_id。')
    const assetId: string | undefined = i.asset_id ?? (await ctx.tx.one('SELECT asset_id FROM grants WHERE org_id=$1 AND grant_id=$2', [ctx.org.id, i.grant_id]))?.['asset_id']
    if (!assetId) return notFound()
    const whole = await governs(ctx, assetId, null)
    // All of them end, but one on a version this person may not see is not reported.
    const rows = await ctx.tx.rows(`SELECT grant_id, status, revision IS NULL OR ${KNOWN('revision')} AS known FROM grants WHERE org_id=app_org() AND asset_id=$4 AND ($6::text IS NULL OR grant_id=$6) AND ($7::text IS NULL OR user_id=$7) FOR UPDATE`, [...accessParams(ctx), assetId, whole, i.grant_id ?? null, i.user_id ?? null])
    if (!rows.length) return notFound()
    const live = rows.filter((r) => r['status'] === 'active').map((r) => r['grant_id'])
    if (live.length) {
      await ctx.tx.run(`UPDATE grants SET status='revoked', epoch=epoch+1 WHERE org_id=$1 AND grant_id=ANY($2)`, [ctx.org.id, live])
      await rightsNarrowed(ctx, 'grant_revoked', `asset:${assetId}`)
      await ctx.audit('grant.revoked', `asset:${assetId}`, { grants: live })
    }
    return { grant_ids: rows.filter((r) => r['known'] || r['grant_id'] === i.grant_id).map((r) => r['grant_id']), status: 'revoked' }
  },
})

const STOP_REASONS: Record<string, string> = { critical_failure: '严重问题', rights_problem: '权利有问题', wrong_content: '内容有错', leaked_content: '内容泄露', other: '其他' }
const NOT_SAID = '没有说过以前的工作要不要回头看。'
const NOT_YOURS = '只有维护人可以停用它，作者只能停用自己写的、没有经过批准的方法。发现它不对，请用 give_feedback 说明。'
/** Who kept a table or long text hears who can stop it now that colleagues work on it, and that a wrong row is no reason to. */
async function notYours(ctx: Ctx, v: Version): Promise<never> {
  if (!v['details']?.document) return fail('FORBIDDEN', NOT_YOURS)
  const who = await ctx.tx.rows(`SELECT alias FROM memberships WHERE org_id=app_org() AND status='active' AND permissions && '{maintainer,owner}' ORDER BY permissions && '{maintainer}' DESC, alias LIMIT 3`)
  return fail('FORBIDDEN', '这一份大家一起在用和修改，由维护人或所有者来停用，见 who。只是哪一行不对，就直接改那一行。什么都没有停用。', { who: who.map((m) => plainTitle(m['alias'])) })
}
interface Suspend extends Said { ref: string; reason: string; why?: string; past_work?: Past; go_back_to?: string }
/**
 * Whether this only corrects what was said about finished work made with a version that is stopped already, and whether the person's own word is enough for it: they stopped it themselves, and it was theirs to stop.
 * Null: it is said already, or was not asked for. Where nobody can be told anything it is refused, so that nobody takes it for done.
 */
async function otherPast(ctx: Ctx, i: Suspend, v: Row): Promise<{ past: Past; was: Past | null; why: string | null; mine: boolean } | null> {
  if (v['status'] !== 'suspended' || !i.past_work || UNTOLD.includes(i.reason)) return null
  const last = await lastStop(ctx, v['asset_id'], v['revision'])
  if (!last || UNTOLD.includes(last.reason)) return fail('PRECONDITION', '这个版本的停用原因不告诉同事，或者没有留下记录，所以以前的工作要不要回头看没有改动。')
  if (last.past === i.past_work) return null
  const mine = ownOrdinary(ctx, v) && last.actor === ctx.user.id
  if (!mine && !isKeeper(ctx)) return fail('FORBIDDEN', '这个版本是维护人停用的，以前的工作要不要回头看，由维护人决定。什么都没有改动。')
  if (i.go_back_to !== undefined) return fail('INVALID', '改正以前的工作要不要回头看，和恢复旧版本，请分两次做。什么都没有改动。')
  await refuseWhenPaused(ctx.tx, ctx.org.id)
  return { past: i.past_work, was: last.past, why: i.why ?? last.why, mine }
}
const STEP = 'suspend_version'
/** It ends a version for everybody, which is more than taking back what one put in use alone. So does one that comes back for everybody, also where the newer one is stopped already. */
const needsPage = (ctx: Ctx, i: Suspend, v: Row): boolean => (['candidate', 'verified'].includes(v['status']) || v['status'] === 'suspended' && i.go_back_to !== undefined) && isKeeper(ctx) && !(ownOrdinary(ctx, v) && !(v['confirmed_by'] && i.go_back_to))
/**
 * What a yes in the conversation does for here: going back to an earlier version of the same thing, and saying something else about finished work. `v`: read anew by the caller.
 * Undefined: nothing of the kind, so it is decided as always: an end for good, a leak and rights on the page. So is whatever a keeper could not put in force alone, what is not for everybody, and a contract.
 */
async function inTalk(ctx: Ctx, i: Suspend, v: Version): Promise<Before | undefined> {
  if (UNTOLD.includes(i.reason) || !isKeeper(ctx) || v['scope'] !== 'org' || !KINDS_CONFIRMED.has(v['kind']) && !(v['first_use_at'] && !v['confirmed_by']) || await marked(ctx, v['asset_id'])) return undefined
  const other = await otherPast(ctx, i, v), why = i.why === undefined ? undefined : oneLine(ctx, i.why)
  if (other) return other.mine ? undefined : { bound: ['past', i.ref, v['digest'], (await lastStop(ctx, v['asset_id'], v['revision']))!.id], preview: { 已经停用的: shownAs(v['kind'], readHere(ctx, v), i.ref), ...(other.why ? { 告诉同事: other.why } : {}), 原来说的: other.was ? PAST_WORDS[other.was] : NOT_SAID, 改为: PAST_WORDS[other.past] } }
  // One that was chosen over another may still wait to hold itself.
  const waits = v['status'] === 'candidate' && i.go_back_to !== undefined && fixedRef(i.go_back_to).id !== v['asset_id']
  if (i.go_back_to === undefined || !waits && !['verified', 'suspended'].includes(v['status']) || ownOrdinary(ctx, v) && !v['confirmed_by']) return undefined
  const b = await wouldReturn(ctx, v, i.go_back_to), past = pastOf(i.reason, i.past_work); if (!b) return undefined
  // Of another asset its own terms come back with it; of the same one they may not change.
  const others = b['asset_id'] !== v['asset_id']; if (await onlyOnPage(ctx, b as never, others ? b : v)) return undefined
  const now = readHere(ctx, v), then = readHere(ctx, b), later = others ? null : startsOn(ctx, v['kind'], v['payload']), more = otherwise(v['kind'], now, then), differs: Record<string, Json> = more.length ? { 差异: more as unknown as Json } : {}, back = shownAs(b['kind'], then, i.go_back_to), ended = v['status'] === 'suspended'
  const bound = ['back', v['digest'], v['status'], b['digest'], b['status'], i.reason]
  // Nobody could use it yet, so nothing starts, nothing ends and there is no work made with it: what holds goes on.
  if (later && !ended) return { bound, preview: { 现在用的: back, 原来打算换成: shownAs(v['kind'], now, i.ref), 原来打算从哪天起: later, ...differs, ...(why ? { 记下的原因: why } : {}), 同意以后: CALLED_OFF } }
  if (waits) return { bound, preview: { 原来打算换成: shownAs(v['kind'], now, i.ref), 用回: back, ...differs, ...(why ? { 记下的原因: why } : {}), 什么时候能用: fromWhen(null, true) } }
  return { bound, preview: { ...(ended ? { 已经停用的: shownAs(v['kind'], now, i.ref) } : { 现在用的: shownAs(v['kind'], now, i.ref) }), 用回: back, ...differs, ...(ended || others ? {} : { 停用原因: STOP_REASONS[i.reason]! }), ...(why ? { 告诉同事: why } : {}), 什么时候能用: fromWhen(null, true), ...(ended ? {} : { 以前的工作: past ? PAST_WORDS[past] : NOT_SAID, 说明: '已经拿到的副本收不回来。' }) } }
}
const CALLED_OFF = '原来定好的改动取消，现在用的继续用。', CALLED_OFF_PAGE = '它还没有开始生效。确认后，这次改动取消，现在用的继续用。', ENDED_ALREADY = '这个版本已经停用。确认后，大家重新使用恢复的旧版本。', OPENS_MORE = '恢复的旧版本对更多人开放，能看到它的人会比现在多。'
/** No more of it than get_version would give this session: without the right to read it, its title. */
const readHere = (ctx: Ctx, v: Version) => ({ title: v['title'], ...(v.access.can_read ? { ...bodyFor(ctx, v), applicability: v['applicability'] } : {}) })
const NONE_NOW = (ref: string): string => `现在没有可以用的了。要用回以前的一版，本人说一声就行：用 suspend_version，go_back_to 写 ${ref}。`
const suspend = defineOp<Suspend, unknown>({
  name: STEP, title: '立即停用一个版本', scope: 'org', write: true, allowWhenPaused: true,
  description: 'Stop a version for everyone at once: a maintainer any, its author what nobody approved. If the person has the right content already, use prepare_share with stops_base instead: that stops and replaces it in one step. To use an earlier version again, name it in go_back_to: then nobody is without one in between. Without it older versions are not suggested either. Give what is wrong as why, one sentence that colleagues read, which the person saw first. A maintainer approves as next says, or on the trusted page; for an author\'s own there is no page, but the person has to say yes in the conversation. Say before it what past_work means for colleagues. To correct only that later, call this again. Copies that people already have cannot be recalled; say so. People who used it are told what was wrong and what to use now, except for leaked_content and rights_problem, where nothing is told.',
  input: input({ ref: REF, reason: { enum: Object.keys(STOP_REASONS) }, why: WHY, past_work: PAST, go_back_to: { ...REF, description: 'An earlier version of the same thing that everybody should use again, such as skill@1, or the one that this was chosen over. Only if the person wants that.' }, ...SAID }, ['ref', 'reason']),
  confirmSometimes: true, nothingDone: ['yes_in_chat'],
  // It ends a version for everybody and for good, so a person sees that before it happens. One that has ended already needs no yes, and neither does one's own, unless a price or a rule comes back in force with it.
  confirm: async (ctx, i) => {
    const { id, revision } = fixedRef(i.ref), v = await assetVersion(ctx, id, revision, 'can_see')
    if (!mayStop(ctx, v)) return notYours(ctx, v)
    if (i.why !== undefined) i.why = oneLine(ctx, i.why)
    if (await isBack(ctx, v, i.go_back_to)) return null
    if (await inChatNow(ctx) && await inTalk(ctx, i, v)) return null
    // What a page shows has nothing to do with a yes in the conversation.
    delete i.digest; delete i.person_said_yes
    const other = await otherPast(ctx, i, v)
    if (other) return other.mine ? null : { preview: { 版本: i.ref, 标题: v['title'], ...(other.why ? { 告诉同事: other.why } : {}), 原来: other.was ? PAST_WORDS[other.was] : NOT_SAID, 以前的工作: PAST_WORDS[other.past], 说明: '这个版本已经停用。确认后只改一点：以前的工作要不要回头看。' } }
    if (!needsPage(ctx, i, v)) return null
    const to = i.go_back_to === undefined ? undefined : await wouldReturn(ctx, v, i.go_back_to) ?? (await returnable(ctx, id, revision, i.go_back_to)).v, back = to ? { ref: i.go_back_to!, title: to['title'] as string } : await wayBackFrom(ctx, v), ended = v['status'] === 'suspended', later = !!to && to['asset_id'] === id && !ended && !!startsOn(ctx, v['kind'], v['payload']), past = later || ended || to && v['status'] === 'candidate' ? null : pastOf(i.reason, i.past_work)
    // Not named by the caller, it is only offered: on the page the person decides, see decideConfirmation.
    return { preview: { 版本: i.ref, 标题: v['title'], 停用原因: STOP_REASONS[i.reason]!, ...(i.why ? { 告诉同事: i.why } : {}), ...(back ? { 恢复版本: back.ref, 恢复标题: back.title } : {}), ...(past ? { 以前的工作: PAST_WORDS[past] } : {}), ...(to?.['scope'] === 'org' && v['scope'] !== 'org' ? { 提醒: OPENS_MORE } : {}), 说明: ended ? ENDED_ALREADY : later ? CALLED_OFF_PAGE : '确认后立即停用，所有人都不能再使用它。已经拿到的副本收不回来。' } }
  },
  handler: async (ctx, i) => {
    const { id, revision } = fixedRef(i.ref), talked = !ctx.confirmed && !!ctx.connection.chatRulesAt && isKeeper(ctx)
    // Nothing of it changes any more between what the person saw and what is done: whatever puts a version in force or ends one waits here for the others.
    if (talked) await holdYes(ctx)
    await lockGraph(ctx)
    let v = await assetVersion(ctx, id, revision, 'can_see')
    // A colleague may be changing this table right now. Then it is no longer its keeper's alone, and that is read once they are done.
    if (v['details']?.document && !isKeeper(ctx)) { await ctx.tx.one('SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 FOR UPDATE', [id, revision]); v = await assetVersion(ctx, id, revision, 'can_see') }
    if (!mayStop(ctx, v)) return notYours(ctx, v)
    const other = i.go_back_to !== undefined && fixedRef(i.go_back_to).id !== id, later = other ? v['status'] === 'candidate' : i.go_back_to !== undefined && !!startsOn(ctx, v['kind'], v['payload']), x = talked && !await isBack(ctx, v, i.go_back_to) ? await inTalk(ctx, i, v) : undefined, asks = x && await askOrGoOn(ctx, STEP, i, x, doUrl(ctx.env, `version/${i.ref}`)); if (asks) return asks
    /** With what is said about finished work now, whatever was asked for. `later`: nobody worked by it, so there is none. */
    const stopped = async () => { const past = later ? null : (await lastStop(ctx, id, revision))?.past; return { ref: i.ref, status: 'suspended', ...(past ? { past_work: PAST_WORDS[past] } : {}), note: COPIES_REMAIN } }
    /** Nobody has one now, and the person may not know that an earlier one can come back. */
    const alone = async () => { const ref = isKeeper(ctx) && !UNTOLD.includes(i.reason) && i.past_work === undefined ? await undoOf(ctx, i.ref, true) : null; return ref && await holdsNow(ctx, await assetVersion(ctx, id, revision, 'can_see')).then((x) => x['revision'] === revision) ? { next: NONE_NOW(ref) } : {} }
    if (await isBack(ctx, v, i.go_back_to)) return { ...await stopped(), restored: i.go_back_to! }
    const back = async () => (i.go_back_to === undefined ? await alone() : { restored: await goBack(ctx, id, revision, i.go_back_to, i.why ?? '新版本停用，回到这个版本') })
    if (v['status'] === 'suspended') {
      await holdStop(ctx, id, revision)
      // Found out later that it holds something that should not be there: from then on nothing is told of it any more.
      if (isKeeper(ctx) && UNTOLD.includes(i.reason) && (await lastStop(ctx, id, revision))?.reason !== i.reason) { await noteStop(ctx, id, revision, i.reason); await ctx.audit('version.suspended', i.ref, { reason: i.reason }) }
      const said = await otherPast(ctx, i, v)
      if (said && !said.mine && !ctx.confirmed && !x) return fail('CONFIRMATION_REQUIRED', '请先在安全页面核对并确认。')
      if (said) await sayPast(ctx, id, revision, said.past, i.why ? oneLine(ctx, i.why) : null)
      if (!x && !ctx.confirmed && needsPage(ctx, i, v)) return fail('CONFIRMATION_REQUIRED', '请先在安全页面核对并确认。')
      const out = { ...await stopped(), ...await back() }
      if (x) await noteYes(ctx, i.go_back_to ? 'went_back' : 'past_work', i.go_back_to ?? i.ref)
      return x && i.go_back_to ? { ...out, next: WENT_BACK } : out
    }
    if (!['candidate', 'verified'].includes(v['status'])) return fail('CONFLICT', '这个版本已经不在使用中。')
    // The one door without a page: everything else that needs one was sent there by `confirm`, and nothing may have changed since.
    if (!x && !ctx.confirmed && needsPage(ctx, i, v)) return fail('CONFIRMATION_REQUIRED', '请先在安全页面核对并确认。')
    // A choice taken back is told as one. What nobody may be told keeps its own reason, whatever comes back.
    await stopVersion(ctx, id, revision, other && !UNTOLD.includes(i.reason) ? 'conflict' : i.reason, { why: i.why ? oneLine(ctx, i.why) : null, past_work: later ? 'not_affected' : other ? pastOf(i.reason, i.past_work) ?? undefined : i.past_work })
    const out = { ...await stopped(), ...await back() }
    if (x) await noteYes(ctx, 'went_back', i.go_back_to!, [i.ref])
    return x ? { ...out, next: WENT_BACK } : out
  },
})
export const rightsOps: Op[] = [license, listLicenses, grant, listAccess, revoke, suspend]
