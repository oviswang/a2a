/** Review opinions, and settling a disagreement between them. */
import type { Confirm, Ctx } from '#core/types.ts'
import { fail } from '#core/errors.ts'
import { digestOf, formatRef, newId, parseRef, type Json } from '#core/util.ts'
import { assetVersion, isKeeper, type Node } from '#domain/access.ts'
import { readDelivery } from '#domain/evaluation/delivery.ts'
import { authorsOf, ifVisible, lockDefault, lockGraph, mayReview, named, nodeParams, nodeRef, NODES, parseNode, requiredNodes, visibleNode } from './graph.ts'
import { standing, type Group } from './state.ts'
import { checkText } from './text.ts'

export type Kind = 'human' | 'model' | 'program'
export type Verdict = 'pass' | 'fail' | 'not_run'
export interface ReviewCase { id: string; result: Verdict; must_pass?: boolean; expected?: Json; observed?: Json; note?: string }
export interface ReviewInput {
  target: string; baseline_rev?: number; env_id?: string; sample_digest: string; rubric_ref: string; verdict: Verdict
  hard_failure: boolean; blind: boolean; holdout: boolean; cases: ReviewCase[]; reasons: string; reviewer_kind?: Kind
  /** Set by the preview, never by the caller: what the person was judging when they approved. */
  basis?: string
}
const RESULT: Record<Verdict, string> = { pass: '通过', fail: '未通过', not_run: '未运行' }
const KIND: Record<Kind, string> = { human: '真人评审', model: '模型辅助意见', program: '程序检查' }
export const ACCOUNT_NOTE = '系统按账号判断独立性，不能识别同一个人的第二个账号；评审账号已留存，供维护人核对。'

export async function requireEnv(ctx: Ctx, envId: string | undefined): Promise<void> {
  if (envId && !await ctx.tx.one('SELECT 1 FROM environments WHERE org_id=app_org() AND env_id=$1', [envId])) fail('NOT_FOUND', '没有找到这个环境，请先登记。')
}

/** How a person recognises an environment. Without one, an opinion counts everywhere, so that is said outright. */
export async function environmentName(ctx: Ctx, envId: string | undefined): Promise<string> {
  const e = envId && await ctx.tx.one('SELECT provider, model, model_revision, client, client_version, confidence FROM environments WHERE org_id=app_org() AND env_id=$1', [envId])
  if (!e) return '未指定，对所有环境都算数'
  return `${e['provider']} ${e['model']} ${e['model_revision'] ?? '版本未知'} · ${e['client']} ${e['client_version'] ?? '版本未知'}（${e['confidence'] === 'verified' ? '已核实' : '客户端自报'}）`
}

export const FORM: Record<string, string> = { full: '完整', compact: '精简', context_only: '仅上下文' }
/** What members would be handed, in full, so that nobody passes or recommends a form they have not seen. */
export async function deliveryContent(ctx: Ctx, d: Node): Promise<Json> {
  const x = await readDelivery(ctx, d)
  const envs = []; for (const id of x.env_ids as string[]) envs.push(await environmentName(ctx, id))
  return { 形式: FORM[x.form] ?? '未知形式', 模板: x.template, 必需检查: x.required_checks, 一并加载的资料: await named(ctx, (x.context_refs as string[]).map((r) => parseNode(r, 'asset')), (n) => formatRef(n.id, n.revision)), 适用环境: envs.length ? envs : '不限' }
}

const moved = (): never => fail('CONFIRMATION_REQUIRED', '你确认之后，评审对象已有变化。请重新查看并确认。')
/** The required parts and any stop recorded against them. A judgement approved before either changed says nothing about what is there now. */
async function basisOf(ctx: Ctx, nodes: Node[], envId: string | undefined): Promise<string> {
  const stops = await ctx.tx.rows(`SELECT s.capability_id, s.capability_revision, s.env_id, s.task_scope, s.state, s.updated_at::text AS at FROM ${NODES} JOIN adaptation_state s ON s.org_id=app_org() AND n.t='capability' AND s.capability_id=n.i AND s.capability_revision=n.r
    WHERE s.state IN ('quarantined','retest','retired') AND ($4::text IS NULL OR s.env_id=$4)`, [...nodeParams(nodes), envId ?? null])
  return digestOf([nodes.map(nodeRef).sort(), stops.map((s) => Object.values(s).join(' ')).sort()])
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
  return { target, nodes, kind, author, hard: i.hard_failure || i.cases.some((c) => c.must_pass && c.result === 'fail'), qualified: qualified && !author || isKeeper(ctx), independent: kind === 'human' && ctx.org.trusted && qualified && !author }
}
async function deliveredCapability(ctx: Ctx, d: Node): Promise<Node> {
  const r = await ctx.tx.one('SELECT capability_id, capability_revision FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [d.id, d.revision])
  return { type: 'capability', id: r!['capability_id'], revision: r!['capability_revision'] }
}

export async function previewReview(ctx: Ctx, i: ReviewInput): Promise<Confirm> {
  const a = await assess(ctx, i), ref = nodeRef(a.target), parts: Node[] = []
  // An author may comment without being allowed to see every other part; those are not named.
  for (const n of a.nodes) if (nodeRef(n) !== ref && await ifVisible(visibleNode(ctx, n))) parts.push(n)
  i.basis = await basisOf(ctx, a.nodes, i.env_id)
  return { preview: { 评审对象: (await named(ctx, [a.target]))[0]!, ...(a.target.type === 'delivery' ? { 交付内容: await deliveryContent(ctx, a.target) } : {}), 一并评审的必要资料: await named(ctx, parts), 对比版本: i.baseline_rev ?? null, 环境: await environmentName(ctx, i.env_id), 样本: i.sample_digest, 评分规则: (await named(ctx, [parseNode(i.rubric_ref, 'asset')], (n) => formatRef(n.id, n.revision)))[0]!,
    方式: KIND[a.kind], 结论: RESULT[i.verdict], 否决项未过: a.hard, 保留样本: i.holdout, 盲评: i.blind && '是，由评审人自己声明，系统没有核实',
    用例: i.cases.map((c) => ({ 编号: c.id, 结果: RESULT[c.result], 必须通过: c.must_pass ?? false, 预期: c.expected ?? null, 实际: c.observed ?? null, 说明: c.note ?? null })), 理由: i.reasons,
    计为独立复验: a.independent, 说明: a.hard && a.qualified && a.kind !== 'model' ? '确认后，这个版本会停止推荐，而且不能撤销，只能提交新版本。' : a.author ? '你参与了这个版本，意见只作参考。' : a.kind === 'human' ? '确认即表示这是你本人作出的判断。' : '只作参考，不能代替真人复验。' } }
}
export async function saveReview(ctx: Ctx, i: ReviewInput) {
  await lockGraph(ctx)                                       // the reviewed parts cannot change under the reviewer
  const a = await assess(ctx, i), id = newId('review')
  // An emergency stop either lands before the check below or is recorded as later than this review.
  for (const c of [...new Set(a.nodes.filter((n) => n.type === 'capability').map((n) => n.id))].sort()) await lockDefault(ctx, c)
  if (i.basis !== await basisOf(ctx, a.nodes, i.env_id)) return moved()
  await ctx.tx.run(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,baseline_rev,env_id,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,qualified,verdict,hard_failure,blind,holdout,cases,reasons)
    VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [id, a.target.type, a.target.id, a.target.revision, i.baseline_rev ?? null, i.env_id ?? null, i.sample_digest, i.rubric_ref, ctx.user.id, a.kind, a.independent, a.qualified, i.verdict, a.hard, i.blind, i.holdout, JSON.stringify(i.cases), i.reasons])
  const group = (await standing(ctx.tx, [a.target], i.env_id ?? null)).find((g) => g.open && g.sample === i.sample_digest)
  await ctx.audit('review.recorded', nodeRef(a.target), { review_id: id, kind: a.kind, independent: a.independent, verdict: i.verdict, hard_failure: a.hard })
  return { review_id: id, target: nodeRef(a.target), reviewer_id: ctx.user.id, reviewer_kind: a.kind, verdict: i.verdict, hard_failure: a.hard, independent: a.independent,
    counts_as: a.independent && i.verdict !== 'not_run' ? '独立复验意见' : '辅助意见', needs_adjudication: !!group, note: ACCOUNT_NOTE }
}

export interface AdjudicateInput { target: string; sample_digest: string; env_id?: string; verdict: 'pass' | 'fail'; reasons: string; basis?: string }
async function dispute(ctx: Ctx, i: AdjudicateInput): Promise<{ target: Node; group: Group; basis: string }> {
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
  return { target, group, basis: digestOf([await basisOf(ctx, nodes, i.env_id), group.opinions.map((o) => o.review_id).sort()]) }
}
export async function previewAdjudication(ctx: Ctx, i: AdjudicateInput): Promise<Confirm> {
  const { target, group, basis } = await dispute(ctx, i)
  i.basis = basis
  const said = await ctx.tx.rows('SELECT verdict, env_id, reasons, hard_failure FROM reviews WHERE org_id=app_org() AND review_id=ANY($1) ORDER BY created_at, review_id', [group.opinions.map((o) => o.review_id)])
  const opinions: Json[] = []
  for (const r of said) opinions.push({ 结论: RESULT[r['verdict'] as Verdict], 否决项未过: r['hard_failure'], 环境: await environmentName(ctx, r['env_id'] ?? undefined), 理由: r['reasons'] })
  return { preview: { 对象: (await named(ctx, [target]))[0]!, 样本: i.sample_digest, 环境: i.env_id ? await environmentName(ctx, i.env_id) : '未指定，见各条意见', 已有意见: opinions, 你的裁定: RESULT[i.verdict], 理由: i.reasons, 说明: '双方意见都会保留。' } }
}
export async function saveAdjudication(ctx: Ctx, i: AdjudicateInput) {
  await lockGraph(ctx)
  const { target, group, basis } = await dispute(ctx, i), id = newId('ruling'), settles = group.opinions.map((o) => o.review_id)
  if (i.basis !== basis) return moved()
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
    opinions: rows.map((r) => ({ review_id: r['review_id'], reviewer_id: r['reviewer_id'], reviewer: r['alias'], reviewer_kind: r['reviewer_kind'], independent: r['independent'], can_veto: r['qualified'], verdict: r['verdict'], hard_failure: r['hard_failure'],
      blind: r['blind'], holdout: r['holdout'], env_id: r['env_id'], sample_digest: r['sample_digest'], rubric_ref: r['rubric_ref'], cases: r['cases'], reasons: r['reasons'], at: r['created_at'] })),
    rulings: rulings.map((a) => ({ adjudication_id: a['adjudication_id'], adjudicator_id: a['adjudicator_id'], adjudicator: a['alias'], verdict: a['verdict'], reasons: a['reasons'], settles: a['settles'], sample_digest: a['sample_digest'], at: a['created_at'] })),
  }
}
