/** Approving one version so that members can find and read it. Says nothing about what is recommended. */
import type { Confirm, Ctx } from '#core/types.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { digestOf, doUrl, formatRef, parseRef, type Json } from '#core/util.ts'
import { assetVersion, mayDecide, OPENED, OPENS, type Node } from '#domain/access.ts'
import { type Row } from '#core/db.ts'
import { AUDIENCES, type Audience } from '#contracts/kinds.ts'
import { authorsOf, dependents, ifVisible, lockGraph, named, nodeRef, parseNode, requiredNodes, requireMaintainer, unjudged } from './graph.ts'
import { noteShown, scopeOf, toTest } from './reviews.ts'
import { blind, inspect, mayName, needsSecond, SECOND, unspoiled } from './state.ts'
import { STANDARD, STANDARD_NAME } from './standard.ts'
import { checkText } from './text.ts'
import { bodyFor, refuseWhole } from '../assets/common.ts'
import { shownAs } from '../assets/in-chat.ts'
import { endWrongBefore, plansFor, startsOn, wrongBefore } from '../assets/stop.ts'
import { PAST_WORDS, pastOf } from '../assets/stop-words.ts'

export interface ApproveInput {
  ref: string; reason: string; revalidate_at?: string
  /** Set by the preview, never by the caller: the reviews the maintainer was shown. */
  basis?: string
}

/** The date a caller asks for, or null when none was given. */
export function reviewDate(ctx: Ctx, at: string | undefined): Date | null {
  if (at === undefined) return null
  const d = new Date(at)
  return d > ctx.now ? d : fail('INVALID', '复验日期必须晚于现在。')
}
const said = (ctx: Ctx, passes: { review_id: string }[]): Promise<Row[]> => ctx.tx.rows('SELECT reasons, sample_digest, rubric_ref FROM reviews WHERE org_id=app_org() AND review_id=ANY($1) ORDER BY created_at, review_id', [passes.map((p) => p.review_id)])

/** The newer approved versions that were stopped, when they keep this one from being recommended and nobody has gone back to it since. */
const stoppedAfter = async (ctx: Ctx, n: Node): Promise<number[]> => (await ctx.tx.one(`SELECT array_agg(n.revision ORDER BY n.revision) AS past FROM asset_versions n WHERE n.org_id=app_org() AND n.asset_id=$1 AND n.revision>$2 AND n.status='suspended' AND n.verified_at IS NOT NULL
  HAVING NOT EXISTS (SELECT 1 FROM restorations r WHERE r.org_id=app_org() AND r.asset_id=$1 AND r.revision=$2 AND r.past @> array_agg(n.revision))`, [n.id, n.revision]))?.['past'] ?? []
/** What was said about going back when this version was proposed as a change. A version to go back to that this person may not see is not named. */
async function wayBack(ctx: Ctx, n: Node): Promise<Record<string, string>> {
  const s = await ctx.tx.one(`SELECT rollback_ref, content->'change' AS change FROM submissions WHERE org_id=app_org() AND asset_id=$1 AND result_revision=$2 AND status='accepted' AND purpose='change'`, [n.id, n.revision])
  if (!s) return {}
  const ref: string | null = s['rollback_ref'], named = ref && (!parseRef(ref) || (await mayName(ctx, [ref])).has(ref))
  return { 预期变化: s['change']?.expected_change ?? '没有登记', 回退到: named ? ref : ref ? '你无权查看的版本' : '没有登记', 回退条件: s['change']?.rollback_when ?? '没有登记' }
}

const KEEPS = { later: '这一版以后才生效。旧版本一直用到那天，到时自动换成这一版。', narrower: '这一版看得到的人比旧版本少，所以旧版本继续使用。它不能再用的话，请另外停用。' }
/** What was planned for a later day and does not come once this version is approved, as it stands where a person decides that alone. */
async function calledOff(ctx: Ctx, n: Node): Promise<{ plan?: number; shown: Record<string, Json> }> {
  const plan = (await plansFor(ctx, n.id, n.revision)).at(-1); if (!plan) return { shown: {} }
  const v = await ifVisible(assetVersion(ctx, n.id, plan, 'can_read'))
  return { plan, shown: { 原来打算换成: v ? shownAs(v['kind'], { title: v['title'], ...bodyFor(ctx, v) }, formatRef(n.id, plan)) : '你无权查看的版本', ...(v ? { 原来打算从哪天起: startsOn(ctx, v['kind'], v['payload'])! } : {}) } }
}
/** What approving it says of the version before, where its author wrote that that one is wrong: that it ends, and which recommendations stand still without it. `moving`: the one that is set in the same step. */
export async function ends(ctx: Ctx, n: Node, moving?: { capability_id: string; task_scope: string; env_id?: string }): Promise<Record<string, Json>> {
  const b = await wrongBefore(ctx, n.id, n.revision), { plan, shown } = await calledOff(ctx, n); if (!b) return shown
  if (b.keeps) return { 旧版本哪里不对: b.why, ...(b.base === plan ? {} : { 旧版本还在用: KEEPS[b.keeps] }), ...shown }
  const needs = (await dependents(ctx.tx, [{ type: 'asset', id: n.id, revision: b.base }])).filter((x) => x.type === 'capability')
  const still = needs.length ? await ctx.tx.rows(`SELECT DISTINCT d.capability_id AS id, d.capability_revision AS revision FROM defaults d JOIN unnest($1::text[],$2::int[]) AS x(i,r) ON x.i=d.capability_id AND x.r=d.capability_revision WHERE d.org_id=app_org() AND d.status='active' AND (d.capability_id,d.task_scope,d.env_id) IS DISTINCT FROM ($3::text,$4::text,$5::text)`,
    [needs.map((x) => x.id), needs.map((x) => x.revision), moving?.capability_id ?? null, moving?.task_scope ?? null, moving?.env_id ?? null]) : []
  return { 旧版本哪里不对: b.why, 批准后立即停用: formatRef(n.id, b.base), ...(still.length ? { 因此也不能用的推荐: await named(ctx, still.map((d) => ({ type: 'capability' as const, id: d['id'], revision: d['revision'] })), (x) => formatRef(x.id, x.revision)) } : {}), 用过旧版本的同事: PAST_WORDS[pastOf('wrong_content', b.past_work)!], ...shown }
}

/** Told before a version is approved that would open what was limited to some people before. */
export const opening = async (ctx: Ctx, v: Row): Promise<string[]> => (v['status'] === 'candidate' && await ctx.tx.one(`SELECT 1 WHERE ${OPENED}`, [v['asset_id'], v['revision'], v['scope']]) ? [OPENS] : [])
const PARTS = '它依赖的资料还没有批准，请先处理那些资料。'
/** Everything that must hold. Runs for the preview and again, under the lock, when it takes effect. */
async function check(ctx: Ctx, i: ApproveInput) {
  checkText(i.reason, 'reason')
  const node: Node = parseNode(i.ref, 'asset')
  if (node.type !== 'asset') return fail('INVALID', '能力版本通过 set_default 确认。这里只批准单份资料，例如 skill@2。')
  const v = await assetVersion(ctx, node.id, node.revision, 'can_see')
  if (v['status'] !== 'candidate' || !await mayDecide(ctx, node.id, v['author_id'], v['scope'])) await requireMaintainer(ctx, 'asset', node.id)
  const until = reviewDate(ctx, i.revalidate_at), had = v['revalidate_at'] as Date | null, renewing = v['status'] === 'verified' && !!until
  if (renewing) refuseWhole(ctx, v)
  const past = v['status'] === 'verified' && !until && v.access.newer_stopped ? await stoppedAfter(ctx, node) : [], restoring = past.length > 0
  if (v['status'] !== 'candidate' && !renewing && !restoring) return fail('PRECONDITION', '只能批准候选版本。', { version_status: v['status'] })
  if ((await authorsOf(ctx.tx, [node])).has(ctx.user.id)) return fail('FORBIDDEN', '你参与了这个版本，不能自己批准。请联系组织所有者或其他维护人。')
  if (restoring) {
    // It passed before, so nothing is asked for again, but nothing may stand against it now.
    const { blockers, notices } = await inspect(ctx, node, { promoting: true })
    if (blockers.length) return fail('NOT_READY', '还不能恢复。', { reasons: blockers.map(({ code, text }) => ({ code, text })) })
    if (!v.access.can_read) return notFound()
    return { node, v, until, had, renewing, past, passes: [], notices, basis: digestOf([had, past]) }
  }
  // A first date, or an earlier one, only asks for a look sooner. A later one needs somebody who looked since the version was last accepted.
  const checked = renewing && (await ctx.tx.one('SELECT max(at) AS at FROM revalidations WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND cardinality(reviews)>0', [node.id, node.revision]))!['at'] || v['verified_at']
  if (renewing && (!had || until! < had && had > ctx.now)) return { node, v, until, had, renewing, past, passes: [], notices: [], basis: digestOf([had]) }
  const { blockers, notices, found } = await unspoiled(ctx, [node], null, async (unseen) => {
    const { block, passes, gone, ...rest } = await inspect(ctx, node, { promoting: true, accepting: true, redating: !!until, ...(unseen ? { unseen } : {}) }), found = passes((o) => !renewing || !checked || o.created_at > checked)
    if (rest.candidates.some((n) => nodeRef(n) !== nodeRef(node))) block('unavailable', 'part_not_approved', PARTS)
    const open = unseen?.get(nodeRef(node))
    if (open) block(...blind(open))
    else if (!found.length) block('unverified', 'no_independent_pass', renewing ? '上次批准以后，还没有新的独立真人复验通过。' : '还没有独立真人复验通过。')
    if (needsSecond(found, gone)) block(...SECOND)
    return { ...rest, found }
  })
  if (blockers.length) return fail('NOT_READY', '还不能批准。', { reasons: blockers.map(({ code, text }) => ({ code, text })) })
  if (!v.access.can_read) return notFound()
  return { node, v, until, had, renewing, past, passes: found, notices: [...await opening(ctx, v), ...notices], basis: digestOf([had, ...found.map((p) => p.review_id).sort()]) }
}

/** Whether this person could approve it as it is now. */
export const mayApprove = (ctx: Ctx, ref: string): Promise<boolean> => check(ctx, { ref, reason: '批准' }).then(() => true, (e: unknown) => { if (e instanceof AppError) return false; throw e })

/** `ending`: what ends() says. Where the version before stops, what is recommended may change with it. */
const PUBLISHED = (v: Row, ending: Record<string, Json>): string => (v['scope'] === 'restricted' ? ending['批准后立即停用'] ? '批准后，可以打开它的人能在网站上看。智能体只能通过 A2A Companion 读取。' : '批准后，可以打开它的人能在网站上看。智能体只能通过 A2A Companion 读取。不会改变任何推荐。' : v['scope'] === 'callable' ? '批准后，全员可以找到它的标题、输入和输出要求，步骤仍只给维护人和审核人。目前没有获准的远端能力，所以还不能使用。' : ending['批准后立即停用'] ? '批准后，可见范围内的同事能搜索和查看。' : '批准后，可见范围内的同事能搜索和查看。不会改变任何推荐。')
/** What approving would do, for a maintainer who has yet to check it themselves. `missing`: what their own check cannot settle. */
export interface Ahead { does: Record<string, unknown>; notices: string[]; missing: { code: string; text: string }[] }
/**
 * All of it as if nobody had judged this candidate, whether or not somebody has: neither what others said nor that they said anything may show before
 * one's own opinion. What only comes out afterwards is looked at when it is approved. Null: it is no candidate, or not theirs to approve.
 */
export async function approvalAhead(ctx: Ctx, node: Node): Promise<Ahead | null> {
  const v = await assetVersion(ctx, node.id, node.revision, 'can_see'), unseen = await unjudged(ctx, [node])
  if (v['status'] !== 'candidate' || !v.access.can_read || !unseen.size || !await mayDecide(ctx, node.id, v['author_id'], v['scope']) || (await authorsOf(ctx.tx, [node])).has(ctx.user.id)) return null
  const { blockers, notices, candidates } = await inspect(ctx, node, { promoting: true, accepting: true, unseen }), asked = await toTest(ctx, await requiredNodes(ctx.tx, [node]))
  // Known failures are on the form of the check. One that this person may not see is not, so it stays in the way.
  const missing = blockers.filter((b) => !(['critical_counterexample', 'regression_not_run'].includes(b.code) && asked.some((ref) => b.text.includes(` ${ref} `)))).map(({ code, text }) => ({ code, text }))
  if (candidates.some((n) => nodeRef(n) !== nodeRef(node))) missing.push({ code: 'part_not_approved', text: PARTS })
  const ending = await ends(ctx, node)
  return { does: { 可见范围: AUDIENCES[v['scope'] as Audience], ...await wayBack(ctx, node), ...ending, ...(v['revalidate_at'] ? { 复验日期: v['revalidate_at'].toISOString() } : {}), 说明: PUBLISHED(v, ending) }, notices: [...await opening(ctx, v), ...notices], missing }
}

export async function previewApproval(ctx: Ctx, i: ApproveInput): Promise<Confirm> {
  const { node, v, until, had, renewing, past, passes, notices, basis } = await check(ctx, i), known = await mayName(ctx, past.map((r) => formatRef(node.id, r))), ending = await ends(ctx, node)
  i.basis = basis
  if (passes.length) await noteShown(ctx, node)
  return { preview: { 版本: formatRef(node.id, node.revision), 标题: v['title'], 作者: v['author_alias'], 可见范围: AUDIENCES[v['scope'] as Audience], ...scopeOf(v), 内容: v['payload'], 补充信息: v['details'] ?? null, ...await wayBack(ctx, node), ...ending, ...(past.length ? { 已停用的新版本: [...known] } : {}),
    独立复验: (await said(ctx, passes)).map((r) => ({ 样本: r['sample_digest'], ...(r['rubric_ref'] === STANDARD.ref ? { 评分规则: STANDARD_NAME } : {}), 理由: r['reasons'] })), 复验日期: (until ?? had)?.toISOString() ?? '没有设置', ...(renewing ? { 原复验日期: had?.toISOString() ?? '没有设置' } : {}), 理由: i.reason, ...(notices.length ? { 注意: notices } : {}), 说明: renewing ? '只更改复验日期。内容、可见范围和推荐都不变。' : past.length ? '确认后，这个旧版本重新可以推荐。已停用的新版本不会恢复，内容和可见范围都不变。' : PUBLISHED(v, ending) } }
}

export async function approveVersion(ctx: Ctx, i: ApproveInput) {
  await lockGraph(ctx)
  await ctx.tx.one('SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 FOR UPDATE', [parseNode(i.ref, 'asset').id, parseNode(i.ref, 'asset').revision])
  const { node, v, until, had, renewing, past, passes, basis } = await check(ctx, i), ref = formatRef(node.id, node.revision)
  if (i.basis !== basis) return fail('CONFIRMATION_REQUIRED', '你确认之后，复验意见有变化。请重新查看并确认。')
  const at = (until ?? had)?.toISOString() ?? null
  if (past.length) {
    await ctx.tx.run('INSERT INTO restorations(org_id,asset_id,revision,past,reason,actor) VALUES (app_org(),$1,$2,$3,$4,$5)', [node.id, node.revision, past, i.reason, ctx.user.id])
    await ctx.audit('version.restored', ref, { past })
    return { ref, status: 'verified', revalidate_at: at, message: '已恢复这个旧版本，它重新可以推荐。已停用的新版本仍然停用。' }
  }
  if (renewing) {
    await ctx.tx.run('UPDATE asset_versions SET revalidate_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [node.id, node.revision, until])
    await ctx.tx.run('INSERT INTO revalidations(org_id,asset_id,revision,previous_at,revalidate_at,reviews,reason,actor) VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7)', [node.id, node.revision, had, until, passes.map((p) => p.review_id), i.reason, ctx.user.id])
    if (had && had <= ctx.now) await ctx.enqueue('impact.rebuild', `renewed:${ref}:${at}`, {})      // what it held up is free again
    await ctx.audit('version.revalidation_set', ref, { reviews: passes.map((p) => p.review_id), revalidate_at: at })
    return { ref, status: 'verified', revalidate_at: at, message: '已更新复验日期。版本内容和推荐没有变化。' }
  }
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=now(), revalidate_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [node.id, node.revision, until ?? had])
  const stopped = await endWrongBefore(ctx, node.id, node.revision)
  await ctx.audit('version.approved', ref, { reviews: passes.map((p) => p.review_id) })
  return { ref, status: 'verified', revalidate_at: at, ...(stopped ? { stopped } : {}), message: stopped ? '已批准。说过不对的旧版本已经停用。' : v['scope'] === 'restricted' ? '已批准。可以打开它的人现在能在网站上看，智能体只能通过 A2A Companion 读取。推荐没有变化。' : v['scope'] === 'callable' ? '已批准。全员现在能找到它，步骤仍只给维护人和审核人。推荐没有变化。' : '已批准。可见范围内的同事现在能搜索和查看，推荐没有变化。',
    next: v['scope'] === 'org' ? '不用再做什么。同事做这类工作时，智能体可以找到它。发现问题时，维护人可以用 suspend_version 停用。' : v['scope'] === 'restricted' ? `我们不会通知任何人。请本人把这个地址发给可以打开它的人：${doUrl(ctx.env, `version/${ref}`)}` : '不用再做什么。目前没有获准的远端能力，所以还不能使用它。' }
}
