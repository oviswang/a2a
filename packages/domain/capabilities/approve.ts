/** Approving one version so that members can find and read it. Says nothing about what is recommended. */
import type { Confirm, Ctx } from '#core/types.ts'
import { fail, notFound } from '#core/errors.ts'
import { digestOf, formatRef } from '#core/util.ts'
import { assetVersion, type Node } from '#domain/access.ts'
import { type Row } from '#core/db.ts'
import { AUDIENCES, type Audience } from '#contracts/kinds.ts'
import { authorsOf, lockGraph, nodeRef, parseNode, requireMaintainer } from './graph.ts'
import { inspect, needsSecond, SECOND } from './state.ts'
import { checkText } from './text.ts'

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
const said = (ctx: Ctx, passes: { review_id: string }[]): Promise<Row[]> => ctx.tx.rows('SELECT reasons, sample_digest FROM reviews WHERE org_id=app_org() AND review_id=ANY($1) ORDER BY created_at, review_id', [passes.map((p) => p.review_id)])

/** Everything that must hold. Runs for the preview and again, under the lock, when it takes effect. */
async function check(ctx: Ctx, i: ApproveInput) {
  checkText(i.reason, 'reason')
  const node: Node = parseNode(i.ref, 'asset')
  if (node.type !== 'asset') return fail('INVALID', '能力版本通过 set_default 确认。这里只批准单份资料，例如 skill@2。')
  const v = await assetVersion(ctx, node.id, node.revision, 'can_see')
  await requireMaintainer(ctx, 'asset', node.id)
  const until = reviewDate(ctx, i.revalidate_at), had = v['revalidate_at'] as Date | null, renewing = v['status'] === 'verified' && !!until
  if (v['status'] !== 'candidate' && !renewing) return fail('PRECONDITION', '只能批准候选版本。', { version_status: v['status'] })
  if ((await authorsOf(ctx.tx, [node])).has(ctx.user.id)) return fail('FORBIDDEN', '你参与了这个版本，不能自己批准。请联系组织所有者或其他维护人。')
  // A first date, or an earlier one, only asks for a look sooner. A later one needs somebody who looked since the version was last accepted.
  const checked = renewing && (await ctx.tx.one('SELECT max(at) AS at FROM revalidations WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND cardinality(reviews)>0', [node.id, node.revision]))!['at'] || v['verified_at']
  if (renewing && (!had || until! < had && had > ctx.now)) return { node, v, until, had, renewing, passes: [], notices: [], basis: digestOf([had]) }
  const { blockers, block, candidates, passes, notices } = await inspect(ctx, node, { promoting: true, accepting: true, redating: !!until }), found = passes((o) => !renewing || !checked || o.created_at > checked)
  if (candidates.some((n) => nodeRef(n) !== nodeRef(node))) block('unavailable', 'part_not_approved', '它依赖的资料还没有批准，请先处理那些资料。')
  if (!found.length) block('unverified', 'no_independent_pass', renewing ? '上次批准以后，还没有新的独立真人复验通过。' : '还没有独立真人复验通过。')
  if (needsSecond(found)) block(...SECOND)
  if (blockers.length) return fail('NOT_READY', '还不能批准。', { reasons: blockers.map(({ code, text }) => ({ code, text })) })
  if (!v.access.can_read) return notFound()
  return { node, v, until, had, renewing, passes: found, notices, basis: digestOf([had, ...found.map((p) => p.review_id).sort()]) }
}

export async function previewApproval(ctx: Ctx, i: ApproveInput): Promise<Confirm> {
  const { node, v, until, had, renewing, passes, notices, basis } = await check(ctx, i)
  i.basis = basis
  return { preview: { 版本: formatRef(node.id, node.revision), 标题: v['title'], 作者: v['author_alias'], 可见范围: AUDIENCES[v['scope'] as Audience], 内容: v['payload'], 补充信息: v['details'] ?? null,
    独立复验: (await said(ctx, passes)).map((r) => ({ 样本: r['sample_digest'], 理由: r['reasons'] })), 复验日期: (until ?? had)?.toISOString() ?? '没有设置', ...(renewing ? { 原复验日期: had?.toISOString() ?? '没有设置' } : {}), 理由: i.reason, ...(notices.length ? { 注意: notices } : {}), 说明: renewing ? '只更改复验日期。内容、可见范围和推荐都不变。' : '批准后，可见范围内的同事能搜索和查看。不会改变任何推荐。' } }
}

export async function approveVersion(ctx: Ctx, i: ApproveInput) {
  await lockGraph(ctx)
  await ctx.tx.one('SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 FOR UPDATE', [parseNode(i.ref, 'asset').id, parseNode(i.ref, 'asset').revision])
  const { node, until, had, renewing, passes, basis } = await check(ctx, i), ref = formatRef(node.id, node.revision)
  if (i.basis !== basis) return fail('CONFIRMATION_REQUIRED', '你确认之后，复验意见有变化。请重新查看并确认。')
  const at = (until ?? had)?.toISOString() ?? null
  if (renewing) {
    await ctx.tx.run('UPDATE asset_versions SET revalidate_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [node.id, node.revision, until])
    await ctx.tx.run('INSERT INTO revalidations(org_id,asset_id,revision,previous_at,revalidate_at,reviews,reason,actor) VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7)', [node.id, node.revision, had, until, passes.map((p) => p.review_id), i.reason, ctx.user.id])
    if (had && had <= ctx.now) await ctx.enqueue('impact.rebuild', `renewed:${ref}:${at}`, {})      // what it held up is free again
    await ctx.audit('version.revalidation_set', ref, { reviews: passes.map((p) => p.review_id), revalidate_at: at })
    return { ref, status: 'verified', revalidate_at: at, message: '已更新复验日期。版本内容和推荐没有变化。' }
  }
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=now(), revalidate_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [node.id, node.revision, until ?? had])
  await ctx.audit('version.approved', ref, { reviews: passes.map((p) => p.review_id) })
  return { ref, status: 'verified', revalidate_at: at, message: '已批准。可见范围内的同事现在能搜索和查看，推荐没有变化。' }
}
