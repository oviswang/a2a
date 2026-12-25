/** Approving one version so that members can find and read it. Says nothing about what is recommended. */
import type { Confirm, Ctx } from '#core/types.ts'
import { fail, notFound } from '#core/errors.ts'
import { digestOf, formatRef } from '#core/util.ts'
import { assetVersion, type Node } from '#domain/access.ts'
import { authorsOf, lockGraph, nodeRef, parseNode, requireMaintainer } from './graph.ts'
import { inspect } from './state.ts'
import { checkText } from './text.ts'

export interface ApproveInput {
  ref: string; reason: string
  /** Set by the preview, never by the caller: the reviews the maintainer was shown. */
  basis?: string
}

/** Everything that must hold. Runs for the preview and again, under the lock, when it takes effect. */
async function check(ctx: Ctx, i: ApproveInput) {
  checkText(i.reason, 'reason')
  const node: Node = parseNode(i.ref, 'asset')
  if (node.type !== 'asset') return fail('INVALID', '能力版本通过 set_default 确认。这里只批准单份资料，例如 skill@2。')
  const v = await assetVersion(ctx, node.id, node.revision, 'can_see')
  await requireMaintainer(ctx, 'asset', node.id)
  if (v['status'] !== 'candidate') return fail('PRECONDITION', '只能批准候选版本。', { version_status: v['status'] })
  if ((await authorsOf(ctx.tx, [node])).has(ctx.user.id)) return fail('FORBIDDEN', '你参与了这个版本，不能自己批准。请联系组织所有者或其他维护人。')
  const { blockers, block, candidates, passes, notices } = await inspect(ctx, node, { promoting: true }), found = passes(() => true)
  if (candidates.some((n) => nodeRef(n) !== nodeRef(node))) block('unavailable', 'part_not_approved', '它依赖的资料还没有批准，请先处理那些资料。')
  if (!found.length) block('unverified', 'no_independent_pass', '还没有独立真人复验通过。')
  if (blockers.length) return fail('NOT_READY', '还不能批准。', { reasons: blockers.map(({ code, text }) => ({ code, text })) })
  if (!v.access.can_read) return notFound()
  return { node, v, passes: found, notices, basis: digestOf(found.map((p) => p.review_id).sort()) }
}

export async function previewApproval(ctx: Ctx, i: ApproveInput): Promise<Confirm> {
  const { node, v, passes, notices, basis } = await check(ctx, i)
  i.basis = basis
  const said = await ctx.tx.rows('SELECT reasons, sample_digest FROM reviews WHERE org_id=app_org() AND review_id=ANY($1) ORDER BY created_at, review_id', [passes.map((p) => p.review_id)])
  return { preview: { 版本: formatRef(node.id, node.revision), 标题: v['title'], 作者: v['author_alias'], 可见范围: { org: '组织内全体成员', restricted: '仅限获准的人', callable: '全员可以找到，步骤只给维护人和审核人' }[v['scope'] as string]!, 内容: v['payload'], 补充信息: v['details'] ?? null,
    独立复验: said.map((r) => ({ 样本: r['sample_digest'], 理由: r['reasons'] })), 理由: i.reason, ...(notices.length ? { 注意: notices } : {}), 说明: '批准后，可见范围内的同事能搜索和查看。不会改变任何推荐。' } }
}

export async function approveVersion(ctx: Ctx, i: ApproveInput) {
  await lockGraph(ctx)
  await ctx.tx.one('SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 FOR UPDATE', [parseNode(i.ref, 'asset').id, parseNode(i.ref, 'asset').revision])
  const { node, passes, basis } = await check(ctx, i), ref = formatRef(node.id, node.revision)
  if (i.basis !== basis) return fail('CONFIRMATION_REQUIRED', '你确认之后，复验意见有变化。请重新查看并确认。')
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [node.id, node.revision])
  await ctx.audit('version.approved', ref, { reviews: passes.map((p) => p.review_id) })
  return { ref, status: 'verified', message: '已批准。可见范围内的同事现在能搜索和查看，推荐没有变化。' }
}
