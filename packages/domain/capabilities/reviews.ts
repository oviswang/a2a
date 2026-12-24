/** Review opinions, and settling a disagreement between them. */
import type { Confirm, Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { newId, parseRef, type Json } from '#core/util.ts'
import { assetVersion, type Node } from '#domain/access.ts'
import { authorsOf, lockGraph, mayReview, nodeRef, parseNode, requiredNodes, visibleNode } from './graph.ts'
import { standing, type Group } from './state.ts'
import { checkText } from './text.ts'

export type Kind = 'human' | 'model' | 'program'
export type Verdict = 'pass' | 'fail' | 'not_run'
export interface ReviewCase { id: string; result: Verdict; must_pass?: boolean; expected?: Json; observed?: Json; note?: string }
export interface ReviewInput {
  target: string; baseline_rev?: number; env_id?: string; sample_digest: string; rubric_ref: string; verdict: Verdict
  hard_failure: boolean; blind: boolean; holdout: boolean; cases: ReviewCase[]; reasons: string; reviewer_kind?: Kind
}
const KIND: Record<Kind, string> = { human: '真人评审', model: '模型辅助意见', program: '程序检查' }
export const ACCOUNT_NOTE = '系统按账号判断独立性，不能识别同一个人的第二个账号；评审账号已留存，供维护人核对。'

export async function requireEnv(ctx: Ctx, envId: string | undefined): Promise<void> {
  if (envId && !await ctx.tx.one('SELECT 1 FROM environments WHERE org_id=app_org() AND env_id=$1', [envId])) fail('NOT_FOUND', '没有找到这个环境，请先登记。')
}

async function assess(ctx: Ctx, i: ReviewInput) {
  const target = parseNode(i.target)
  await visibleNode(ctx, target)
  const nodes = await requiredNodes(ctx.tx, target.type === 'delivery' ? [target, await deliveredCapability(ctx, target)] : [target])
  const author = (await authorsOf(ctx.tx, nodes)).has(ctx.user.id), qualified = await mayReview(ctx, nodes)
  if (!qualified && !author) return fail('FORBIDDEN', '你没有被指定评审这个版本。')
  await requireEnv(ctx, i.env_id)
  if (i.baseline_rev !== undefined) await visibleNode(ctx, { ...target, revision: i.baseline_rev })
  const rubric = parseRef(i.rubric_ref) ?? fail('INVALID', '评分规则必须写明固定版本，例如 judgment@1。')
  await assetVersion(ctx, rubric.id, rubric.revision, 'can_see')
  checkText(i.reasons, 'reasons'); checkText(i.cases, 'cases', false)
  const ids = i.cases.map((c) => c.id)
  if (new Set(ids).size !== ids.length) fail('INVALID', '用例编号重复。')
  if (i.verdict !== 'not_run' && !i.cases.some((c) => c.result !== 'not_run')) fail('INVALID', '没有实际运行的用例，只能记为未运行。')
  if (i.verdict === 'pass' && i.cases.some((c) => c.must_pass && c.result === 'not_run')) fail('INVALID', '有必过用例未运行，不能记为通过。')
  const kind = i.reviewer_kind ?? 'human'
  return { target, kind, author, hard: i.hard_failure || i.cases.some((c) => c.must_pass && c.result === 'fail'), independent: kind === 'human' && ctx.org.trusted && qualified && !author }
}
async function deliveredCapability(ctx: Ctx, d: Node): Promise<Node> {
  const r = await ctx.tx.one('SELECT capability_id, capability_revision FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [d.id, d.revision])
  return { type: 'capability', id: r!['capability_id'], revision: r!['capability_revision'] }
}

export async function previewReview(ctx: Ctx, i: ReviewInput): Promise<Confirm> {
  const a = await assess(ctx, i)
  return { preview: { 评审对象: i.target, 方式: KIND[a.kind], 结论: i.verdict, 否决项未过: a.hard, 保留样本: i.holdout, 盲评: i.blind, 用例: i.cases.length, 理由: i.reasons,
    计为独立复验: a.independent, 说明: a.author ? '你参与了这个版本，意见只作参考。' : a.kind === 'human' ? '确认即表示这是你本人作出的判断。' : '只作参考，不能代替真人复验。' } }
}
export async function saveReview(ctx: Ctx, i: ReviewInput) {
  await lockGraph(ctx)                                       // the reviewed parts cannot change under the reviewer
  const a = await assess(ctx, i), id = newId('review')
  await ctx.tx.run(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,baseline_rev,env_id,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,hard_failure,blind,holdout,cases,reasons)
    VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [id, a.target.type, a.target.id, a.target.revision, i.baseline_rev ?? null, i.env_id ?? null, i.sample_digest, i.rubric_ref, ctx.user.id, a.kind, a.independent, i.verdict, a.hard, i.blind, i.holdout, JSON.stringify(i.cases), i.reasons])
  const group = (await standing(ctx.tx, [a.target], i.env_id ?? null)).find((g) => g.open && g.sample === i.sample_digest)
  await ctx.audit('review.recorded', nodeRef(a.target), { review_id: id, kind: a.kind, independent: a.independent, verdict: i.verdict, hard_failure: a.hard })
  return { review_id: id, target: nodeRef(a.target), reviewer_id: ctx.user.id, reviewer_kind: a.kind, verdict: i.verdict, hard_failure: a.hard, independent: a.independent,
    counts_as: a.independent && i.verdict !== 'not_run' ? '独立复验意见' : '辅助意见', needs_adjudication: !!group, note: ACCOUNT_NOTE }
}

export interface AdjudicateInput { target: string; sample_digest: string; env_id?: string; verdict: 'pass' | 'fail'; reasons: string }
async function dispute(ctx: Ctx, i: AdjudicateInput): Promise<{ target: Node; group: Group }> {
  const target = parseNode(i.target)
  await visibleNode(ctx, target)
  const nodes = await requiredNodes(ctx.tx, target.type === 'delivery' ? [target, await deliveredCapability(ctx, target)] : [target])
  if ((await authorsOf(ctx.tx, nodes)).has(ctx.user.id)) return fail('FORBIDDEN', '你参与了这个版本，不能裁定它的评审。')
  if (!await mayReview(ctx, nodes)) return fail('FORBIDDEN', '你没有被指定评审这个版本。')
  await requireEnv(ctx, i.env_id)
  checkText(i.reasons, 'reasons')
  const group = (await standing(ctx.tx, [target], i.env_id ?? null)).find((g) => g.open && g.sample === i.sample_digest)
  if (!group) return fail('PRECONDITION', '这个样本没有待裁定的独立评审分歧。')
  if (group.opinions.some((o) => o.reviewer_id === ctx.user.id)) return fail('FORBIDDEN', '裁定人不能是已经给出意见的评审人。')
  return { target, group }
}
export async function previewAdjudication(ctx: Ctx, i: AdjudicateInput): Promise<Confirm> {
  const { group } = await dispute(ctx, i)
  const said = await ctx.tx.rows('SELECT verdict, reasons FROM reviews WHERE org_id=app_org() AND review_id=ANY($1) ORDER BY created_at, review_id', [group.opinions.map((o) => o.review_id)])
  return { preview: { 对象: i.target, 已有意见: said.map((r) => ({ 结论: r['verdict'], 理由: r['reasons'] })), 你的裁定: i.verdict, 理由: i.reasons, 说明: '双方意见都会保留。' } }
}
export async function saveAdjudication(ctx: Ctx, i: AdjudicateInput) {
  await lockGraph(ctx)
  const { target, group } = await dispute(ctx, i), id = newId('ruling'), settles = group.opinions.map((o) => o.review_id)
  await ctx.tx.run(`INSERT INTO adjudications(org_id,adjudication_id,target_type,target_id,target_rev,sample_digest,adjudicator_id,verdict,reasons,settles) VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, target.type, target.id, target.revision, i.sample_digest, ctx.user.id, i.verdict, i.reasons, settles])
  await ctx.audit('review.adjudicated', nodeRef(target), { adjudication_id: id, verdict: i.verdict, settles })
  return { adjudication_id: id, target: nodeRef(target), verdict: i.verdict, settles, kept: '双方意见均已保留。', note: ACCOUNT_NOTE }
}

/**
 * Opinions as a keeper may read them. Someone who could still give a first independent opinion on
 * an unapproved version sees none until they have, unless there is already a dispute to settle.
 */
export async function opinionsFor(ctx: Ctx, target: Node, nodes: Node[], undecided: boolean) {
  const rows = await ctx.tx.rows(`SELECT r.*, m.alias FROM reviews r LEFT JOIN memberships m ON m.org_id=r.org_id AND m.user_id=r.reviewer_id
    WHERE r.org_id=app_org() AND r.target_type=$1 AND r.target_id=$2 AND r.target_rev=$3 ORDER BY r.created_at, r.review_id`, [target.type, target.id, target.revision])
  const disputed = (await standing(ctx.tx, [target], null)).some((g) => g.open)
  if (undecided && rows.length && !disputed && !rows.some((r) => r['reviewer_id'] === ctx.user.id) && !(await authorsOf(ctx.tx, nodes)).has(ctx.user.id)) {
    return { opinions: [], rulings: [], opinions_note: '已有他人意见。请先独立评审，提交后再查看。' }
  }
  const rulings = await ctx.tx.rows(`SELECT a.*, m.alias FROM adjudications a LEFT JOIN memberships m ON m.org_id=a.org_id AND m.user_id=a.adjudicator_id
    WHERE a.org_id=app_org() AND a.target_type=$1 AND a.target_id=$2 AND a.target_rev=$3 ORDER BY a.created_at`, [target.type, target.id, target.revision])
  return {
    opinions: rows.map((r) => ({ review_id: r['review_id'], reviewer_id: r['reviewer_id'], reviewer: r['alias'], reviewer_kind: r['reviewer_kind'], independent: r['independent'], verdict: r['verdict'], hard_failure: r['hard_failure'],
      blind: r['blind'], holdout: r['holdout'], env_id: r['env_id'], sample_digest: r['sample_digest'], rubric_ref: r['rubric_ref'], cases: r['cases'], reasons: r['reasons'], at: r['created_at'] })),
    rulings: rulings.map((a) => ({ adjudication_id: a['adjudication_id'], adjudicator_id: a['adjudicator_id'], adjudicator: a['alias'], verdict: a['verdict'], reasons: a['reasons'], settles: a['settles'], sample_digest: a['sample_digest'], at: a['created_at'] })),
  }
}
