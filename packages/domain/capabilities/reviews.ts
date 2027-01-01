/** Review opinions, and settling a disagreement between them. */
import type { Confirm, Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail } from '#core/errors.ts'
import { scoreOnly } from '#contracts/kinds.ts'
import { digestOf, doUrl, formatRef, newId, parseRef, type Json } from '#core/util.ts'
import { assetVersion, isKeeper, lacking, mayDecide, refusesPurpose, type Node } from '#domain/access.ts'
import { offered } from '#domain/assets/caution.ts'
import { refuseWhole } from '#domain/assets/common.ts'
import { readDelivery } from '#domain/evaluation/delivery.ts'
import { authorsOf, capabilityOf, ifVisible, lockDefault, lockGraph, mayReview, named, nodeParams, nodeRef, NODES, parseNode, requiredNodes, unjudged, visibleNode, yetToJudge } from './graph.ts'
import { heldBack } from './author.ts'
import { blind, counterexamples, mayName, regressionRefs, standing, type Group } from './state.ts'
import { breaksPrivacy, requireStandard, STANDARD, STANDARD_NAME, withPoints } from './standard.ts'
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
const SHOWN = '你已经看过别人的意见，所以这次检查只作参考，不算独立检查。'
export const ACCOUNT_NOTE = '系统按账号判断独立性，不能识别同一个人的第二个账号；评审账号已留存，供维护人核对。'

/** That somebody was shown what others said of an unapproved version before they gave an opinion of their own. It stays with their reading of it in the ledger: whatever they record afterwards is no independent check. */
export async function noteShown(ctx: Ctx, target: Node): Promise<void> {
  if ((await unjudged(ctx, [target])).size && !await wasShown(ctx, [target])) await ctx.audit('asset.read', formatRef(target.id, target.revision), { opinions: true })
}
export const wasShown = async (ctx: Ctx, nodes: Node[]): Promise<boolean> => !!await ctx.tx.one(`SELECT 1 FROM audit_log WHERE org_id=app_org() AND actor=$1 AND action='asset.read' AND object_ref=ANY($2) AND detail->'opinions'='true' LIMIT 1`, [ctx.user.id, nodes.filter((n) => n.type === 'asset').map((n) => formatRef(n.id, n.revision))])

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
  return { ...(x.form ? { 形式: FORM[x.form] ?? '未知形式' } : {}), 模板: x.template, 必需检查: x.required_checks, 一并加载的资料: await named(ctx, (x.context_refs as string[]).map((r) => parseNode(r, 'asset')), (n) => formatRef(n.id, n.revision)), 适用环境: envs.length ? envs : '不限' }
}

/** The reasons are what the next person learns from. A total alone tells nobody what to change. */
function checkReasons(reasons: string): void {
  checkText(reasons, 'reasons')
  if (scoreOnly(reasons)) fail('INVALID', '请用文字写明理由，不能只写分数。')
}
const leaked = async (ctx: Ctx, sample: string): Promise<boolean> => !!await ctx.tx.one('SELECT 1 FROM leaked_samples WHERE org_id=app_org() AND sample_digest=$1', [sample])

const moved = (): never => fail('CONFIRMATION_REQUIRED', '你确认之后，评审对象已有变化。请重新查看并确认。')
/** The required parts and any stop recorded against them. A judgement approved before either changed says nothing about what is there now. */
async function basisOf(ctx: Ctx, nodes: Node[], envId: string | undefined): Promise<string> {
  const stops = await ctx.tx.rows(`SELECT s.capability_id, s.capability_revision, s.env_id, s.task_scope, s.state, s.updated_at::text AS at FROM ${NODES} JOIN adaptation_state s ON s.org_id=app_org() AND n.t='capability' AND s.capability_id=n.i AND s.capability_revision=n.r
    WHERE s.state IN ('quarantined','retest','retired') AND ($4::text IS NULL OR s.env_id=$4)`, [...nodeParams(nodes), envId ?? null])
  return digestOf([nodes.map(nodeRef).sort(), stops.map((s) => Object.values(s).join(' ')).sort()])
}

/** For which work, languages and markets a version claims to hold, for whoever judges it. A version that names none is left as it is. */
export const scopeOf = (v: Row): Record<string, Json> => (Object.values(v['applicability'] ?? {}).some((x) => Array.isArray(x) && x.length) ? { 适用范围: v['applicability'] } : {})

const DIMENSION: Record<string, string> = { task_kinds: '任务', languages: '语言', markets: '市场' }
/** Refuses a version, loaded for the caller, that they may not measure this work by now. Without a target, only what holds for any. */
export async function requireRubric(ctx: Ctx, rules: Row, n: Node | null): Promise<void> {
  if (rules['kind'] !== 'judgment') fail('INVALID', '评分规则必须是一条判断标准，要写明标准、正例和反例。')
  const q = { id: rules['asset_id'] as string, revision: rules['revision'] as number }, own = [q]
  // A judgment under review may be measured by its own text; otherwise an organization could never approve its first one.
  if (n && nodeRef(n) === nodeRef({ type: 'asset', ...q })) return
  if (!rules['access'].usable || (await lacking(ctx, own)).size) fail('PRECONDITION', '这条判断标准目前不能使用，请换用已批准并在有效期内的标准。')
  if (await refusesPurpose(ctx, own, 'internal_review')) fail('PRECONDITION', '这条判断标准的许可不包含内部复核，不能用来评审。')
  // Search says of it that nobody should start using it: vetoed, disputed, or its own reviews do not count any more.
  if (!await offered(ctx, q)) fail('PRECONDITION', '这条判断标准目前不能用来评审：它自己或它依赖的资料评审有分歧、评审已失效，或有未解决的问题。请换用另一条标准，或先重新独立评审它。')
  if (!n) return
  const c = n.type === 'delivery' ? await capabilityOf(ctx, n) : n
  const out = (await ctx.tx.one(`SELECT outside_scope((SELECT applicability FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2), (SELECT applicability FROM ${c.type}_versions WHERE org_id=app_org() AND ${c.type}_id=$3 AND revision=$4)) AS dims`, [q.id, q.revision, c.id, c.revision]))!['dims'] as string[]
  if (out.length) fail('PRECONDITION', `这条判断标准没有覆盖评审对象的${out.map((d) => DIMENSION[d]).join('、')}。请换用适用范围覆盖它的标准，或先发布适用范围更宽的新版标准。`, { outside: out })
}

async function assess(ctx: Ctx, i: ReviewInput) {
  const target = parseNode(i.target)
  refuseWhole(ctx, await visibleNode(ctx, target))
  const nodes = await requiredNodes(ctx.tx, target.type === 'delivery' ? [target, await capabilityOf(ctx, target)] : [target])
  const author = (await authorsOf(ctx.tx, nodes)).has(ctx.user.id), qualified = await mayReview(ctx, nodes)
  if (!qualified && !author) return fail('FORBIDDEN', '你没有被指定评审这个版本。')
  await requireEnv(ctx, i.env_id)
  if (i.baseline_rev !== undefined) await visibleNode(ctx, { ...target, revision: i.baseline_rev })
  const general = i.rubric_ref === STANDARD.ref
  if (general) await requireStandard(ctx, target)
  else {
    const rubric = parseRef(i.rubric_ref) ?? fail('INVALID', '评分规则必须写明固定版本，例如 judgment@1。')
    await requireRubric(ctx, await assetVersion(ctx, rubric.id, rubric.revision, 'can_see'), target)
  }
  if (await leaked(ctx, i.sample_digest)) fail('PRECONDITION', '这个样本的答案已经泄露，请换一个新样本。')
  checkReasons(i.reasons); checkText(i.cases, 'cases', false)
  const ids = i.cases.map((c) => c.id)
  if (new Set(ids).size !== ids.length) fail('INVALID', '用例编号重复。')
  if (i.verdict !== 'not_run' && !i.cases.some((c) => c.result !== 'not_run')) fail('INVALID', '没有实际运行的用例，只能记为未运行。')
  if (i.verdict === 'pass' && i.cases.some((c) => c.must_pass && c.result === 'not_run')) fail('INVALID', '有必过用例未运行，不能记为通过。')
  if (general) i.cases = withPoints(i)
  const kind = i.reviewer_kind ?? 'human', shown = kind === 'human' && !author && await wasShown(ctx, nodes)
  if (shown) i.blind = false
  return { target, nodes, kind, author, shown, hard: i.hard_failure || i.cases.some((c) => c.must_pass && c.result === 'fail') || general && breaksPrivacy(i.cases), qualified: qualified && !author || isKeeper(ctx), independent: kind === 'human' && ctx.org.trusted && qualified && !author && !shown }
}

export async function previewReview(ctx: Ctx, i: ReviewInput): Promise<Confirm> {
  const a = await assess(ctx, i), ref = nodeRef(a.target), parts: Node[] = []
  // An author may comment without being allowed to see every other part; those are not named.
  for (const n of a.nodes) if (nodeRef(n) !== ref && await ifVisible(visibleNode(ctx, n))) parts.push(n)
  i.basis = await basisOf(ctx, a.nodes, i.env_id)
  const due = await toTest(ctx, a.nodes), ran = new Map(i.cases.map((c) => [c.id, RESULT[c.result]]))
  const whole = await visibleNode(ctx, a.target.type === 'delivery' ? await capabilityOf(ctx, a.target) : a.target)
  return { preview: { 评审对象: (await named(ctx, [a.target]))[0]!, ...scopeOf(whole), ...(a.target.type === 'delivery' ? { 交付内容: await deliveryContent(ctx, a.target) } : {}), 一并评审的必要资料: await named(ctx, parts), 对比版本: i.baseline_rev ?? null, 环境: await environmentName(ctx, i.env_id), 样本: i.sample_digest, 评分规则: i.rubric_ref === STANDARD.ref ? STANDARD_NAME : (await named(ctx, [parseNode(i.rubric_ref, 'asset')], (n) => formatRef(n.id, n.revision)))[0]!, ...(i.rubric_ref === STANDARD.ref ? { 标准内容: STANDARD.points.map((x) => x.zh) } : {}),
    方式: KIND[a.kind], 结论: RESULT[i.verdict], 否决项未过: a.hard, 保留样本: i.holdout, 盲评: i.blind && '是，由评审人自己声明，系统没有核实',
    用例: i.cases.map((c) => ({ 编号: c.id, 结果: RESULT[c.result], 必须通过: c.must_pass ?? false, 预期: c.expected ?? null, 实际: c.observed ?? null, 说明: c.note ?? null })), ...(due.length ? { 应测样本: due.map((ref) => ({ 编号: ref, 结果: ran.get(ref) ?? '没有列入用例' })) } : {}), 理由: i.reasons, 理由给谁看: a.kind === 'human' && a.independent && a.target.type === 'asset' ? '维护人、其他评审人和这个版本的作者。作者看不到你的名字。' : a.target.type === 'asset' ? '维护人和其他评审人。' : '维护人。',
    计为独立复验: a.independent, 说明: a.hard && a.qualified && a.kind !== 'model' ? '确认后，这个版本会停止推荐，而且不能撤销，只能提交新版本。' : a.author ? '你参与了这个版本，意见只作参考。' : a.shown ? SHOWN : a.kind === 'human' ? '确认即表示这是你本人作出的判断。' : '只作参考，不能代替真人复验。' } }
}
/** Failures this version has to be shown to handle: the samples of the change it came from, and critical counterexamples. Only the ones this person may know about. */
export async function toTest(ctx: Ctx, nodes: Node[]): Promise<string[]> {
  const refs = [...(await regressionRefs(ctx.tx, nodes)), ...(await counterexamples(ctx.tx, nodes)).filter((c) => c.critical)].map((x) => x.ref)
  return [...await mayName(ctx, refs)].sort()
}
export async function saveReview(ctx: Ctx, i: ReviewInput) {
  await lockGraph(ctx)                                       // the reviewed parts cannot change under the reviewer
  const a = await assess(ctx, i), id = newId('review')
  // An emergency stop either lands before the check below or is recorded as later than this review.
  for (const c of [...new Set(a.nodes.filter((n) => n.type === 'capability').map((n) => n.id))].sort()) await lockDefault(ctx, c)
  if (i.basis !== await basisOf(ctx, a.nodes, i.env_id)) return moved()
  await ctx.tx.run(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,baseline_rev,env_id,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,qualified,verdict,hard_failure,blind,holdout,cases,reasons,shown_to_author)
    VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,true)`,
    [id, a.target.type, a.target.id, a.target.revision, i.baseline_rev ?? null, i.env_id ?? null, i.sample_digest, i.rubric_ref, ctx.user.id, a.kind, a.independent, a.qualified, i.verdict, a.hard, i.blind, i.holdout, JSON.stringify(i.cases), i.reasons])
  // To whoever wrote it, that others disagree is not said while somebody has yet to judge.
  const group = a.author && (await heldBack(ctx, [a.target])).size ? undefined : (await standing(ctx.tx, [a.target], i.env_id ?? null)).find((g) => g.open && g.sample === i.sample_digest)
  await ctx.audit('review.recorded', nodeRef(a.target), { review_id: id, kind: a.kind, independent: a.independent, verdict: i.verdict, hard_failure: a.hard })
  return { review_id: id, target: nodeRef(a.target), reviewer_id: ctx.user.id, reviewer_kind: a.kind, verdict: i.verdict, hard_failure: a.hard, independent: a.independent,
    counts_as: a.independent && i.verdict !== 'not_run' ? '独立复验意见' : '辅助意见', needs_adjudication: !!group, note: ACCOUNT_NOTE, ...(a.target.type === 'asset' ? { next: await nextAfter(ctx, a, i.verdict, !!group) } : {}) }
}
/** Who does what now. Rests on this check alone, and on a disagreement that the answer names anyway: what others said is read with get_version. */
async function nextAfter(ctx: Ctx, a: Awaited<ReturnType<typeof assess>>, verdict: ReviewInput['verdict'], split: boolean): Promise<string> {
  const page = doUrl(ctx.env, `version/${nodeRef(a.target).slice('asset:'.length)}`)
  if (a.hard) return '这个版本不能批准。请作者改好后提交新版本。'
  if (split) return `检查结论不一致。请一位没有参与制作、也没有检查过的同事裁定：${page}`
  if (verdict === 'not_run') return '还没有结论。真正试用后，请再登记一次。'
  if (verdict === 'fail') return '请作者按理由修改，再提交新版本。'
  if (!a.independent && !a.shown) return `这次检查只作参考。还需要一位没有参与制作的同事检查：${page}`
  const v = await assetVersion(ctx, a.target.id, a.target.revision, 'can_see')
  return await mayDecide(ctx, v['asset_id'], v['author_id'], v['scope']) ? `可以打开这里看看是否能批准：${page}` : `请维护人打开这里决定是否批准：${page}`
}

export interface AdjudicateInput { target: string; sample_digest: string; env_id?: string; verdict: 'pass' | 'fail'; reasons: string; basis?: string }
async function dispute(ctx: Ctx, i: AdjudicateInput): Promise<{ target: Node; group: Group; basis: string }> {
  const target = parseNode(i.target)
  await visibleNode(ctx, target)
  const nodes = await requiredNodes(ctx.tx, target.type === 'delivery' ? [target, await capabilityOf(ctx, target)] : [target])
  if ((await authorsOf(ctx.tx, nodes)).has(ctx.user.id)) return fail('FORBIDDEN', '你参与了这个版本，不能裁定它的评审。')
  if (!await mayReview(ctx, nodes)) return fail('FORBIDDEN', '你没有被指定评审这个版本。')
  await requireEnv(ctx, i.env_id)
  checkReasons(i.reasons)
  const group = (await standing(ctx.tx, [target], i.env_id ?? null)).find((g) => g.open && g.sample === i.sample_digest)
  if (!group) return fail('PRECONDITION', '这个样本没有待裁定的独立评审分歧。')
  if (group.opinions.some((o) => o.reviewer_id === ctx.user.id)) return fail('FORBIDDEN', '裁定人不能是已经给出意见的评审人。')
  return { target, group, basis: digestOf([await basisOf(ctx, nodes, i.env_id), group.opinions.map((o) => o.review_id).sort()]) }
}
export async function previewAdjudication(ctx: Ctx, i: AdjudicateInput): Promise<Confirm> {
  const { target, group, basis } = await dispute(ctx, i)
  i.basis = basis
  const said = await ctx.tx.rows('SELECT verdict, env_id, reasons, hard_failure, rubric_ref, cases FROM reviews WHERE org_id=app_org() AND review_id=ANY($1) ORDER BY created_at, review_id', [group.opinions.map((o) => o.review_id)])
  const opinions: Json[] = []
  // Each side's criteria and the cases they judged differently: usually the disagreement is about one of these.
  const rule = async (ref: string): Promise<Json> => ref === STANDARD.ref ? STANDARD_NAME : (await ifVisible(named(ctx, [parseNode(ref, 'asset')], () => ref)))?.[0] ?? '你无权查看的版本'
  const results = (id: string) => said.map((r, n) => ({ n, c: (r['cases'] as ReviewCase[]).find((c) => c.id === id) }))
  const split = [...new Set(said.flatMap((r) => (r['cases'] as ReviewCase[]).map((c) => c.id)))].filter((id) => new Set(results(id).map(({ c }) => c?.result)).size > 1)
  for (const [n, r] of said.entries()) opinions.push({ 意见: n + 1, 评分规则: await rule(r['rubric_ref']), 结论: RESULT[r['verdict'] as Verdict], 否决项未过: r['hard_failure'], 环境: await environmentName(ctx, r['env_id'] ?? undefined), 理由: r['reasons'] })
  return { preview: { 对象: (await named(ctx, [target]))[0]!, 样本: i.sample_digest, 环境: i.env_id ? await environmentName(ctx, i.env_id) : '未指定，见各条意见', 已有意见: opinions, 结果不同的用例: split.map((id) => ({ 编号: id, 各方判断: results(id).map(({ n, c }) => ({ 意见: n + 1, 结果: c ? RESULT[c.result] : '没有列入用例', 预期: c?.expected ?? null, 实际: c?.observed ?? null, 说明: c?.note ?? null })) })), 你的裁定: RESULT[i.verdict], 理由: i.reasons, 说明: '双方意见都会保留。' } }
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
 * an unapproved version sees none until they have, except the two sides of a dispute that they could settle.
 * Whoever wrote it sees none but their own until everybody has judged it, see author.ts.
 */
export async function opinionsFor(ctx: Ctx, target: Node, nodes: Node[], undecided: boolean) {
  const rows = await ctx.tx.rows(`SELECT r.*, m.alias FROM reviews r LEFT JOIN memberships m ON m.org_id=r.org_id AND m.user_id=r.reviewer_id
    WHERE r.org_id=app_org() AND r.target_type=$1 AND r.target_id=$2 AND r.target_rev=$3 ORDER BY r.created_at, r.review_id`, [target.type, target.id, target.revision])
  const author = (await authorsOf(ctx.tx, nodes)).has(ctx.user.id), open = undecided ? await yetToJudge(ctx, target, nodes) : null, held = undecided && (await heldBack(ctx, [target])).size > 0
  const dispute = new Set(open ? (await standing(ctx.tx, [target], null)).filter((g) => g.open).flatMap((g) => g.opinions.map((o) => o.review_id)) : []), may = rows.filter((r) => held ? r['reviewer_id'] === ctx.user.id : !open || dispute.has(r['review_id']) || (open.length && r['reviewer_id'] === ctx.user.id))
  // Said whether or not there are any: that a first opinion exists would already tell what the version still waits for.
  const note = held ? { opinions_note: '还有人没有检查，所以这里不显示意见，也不说明有没有。' } : !open || dispute.size && !open.length ? {} : { opinions_note: open.length ? `${blind(open)[2]}${dispute.size ? '有分歧的意见可以查看。' : ''}` : '这里不显示他人的意见，也不说明有没有。请先独立评审，提交后再查看。' }
  const rulings = await ctx.tx.rows(`SELECT a.*, m.alias FROM adjudications a LEFT JOIN memberships m ON m.org_id=a.org_id AND m.user_id=a.adjudicator_id
    WHERE a.org_id=app_org() AND a.target_type=$1 AND a.target_id=$2 AND a.target_rev=$3 AND NOT $4 ORDER BY a.created_at`, [target.type, target.id, target.revision, !!open || held]), keeper = isKeeper(ctx)
  const known = await mayName(ctx, [...new Set(rows.map((r) => r['rubric_ref'] as string))]).then((s) => s.add(STANDARD.ref))
  const gone = new Map((await ctx.tx.rows('SELECT sample_digest, reason FROM leaked_samples WHERE org_id=app_org() AND sample_digest=ANY($1)', [rows.map((r) => r['sample_digest'])])).map((r) => [r['sample_digest'], r['reason']]))
  // Whoever wrote part of it reads what was said, never who said it, keeper or not. Their own opinions stay theirs.
  const name = (id: string, alias: string | null, as: [string, string]) => (author && id !== ctx.user.id ? { [as[0]]: null, [as[1]]: null } : { [as[0]]: id, [as[1]]: alias })
  // How a sample leaked may name who reviewed on it, so a keeper who wrote part of it is not told.
  // The words of an earlier reviewer, who was told that only keepers read them.
  const words = (r: Row) => (keeper || r['shown_to_author'] || r['reviewer_id'] === ctx.user.id ? { cases: r['cases'], reasons: r['reasons'] } : { cases: r['cases'].map(({ note, ...c }: ReviewCase) => c), reasons: null })
  return {
    ...note, opinions: may.map((r) => ({ review_id: r['review_id'], ...name(r['reviewer_id'], r['alias'], ['reviewer_id', 'reviewer']), reviewer_kind: r['reviewer_kind'], independent: r['independent'], can_veto: r['qualified'], verdict: r['verdict'], hard_failure: r['hard_failure'],
      blind: r['blind'], holdout: r['holdout'], env_id: r['env_id'], sample_digest: r['sample_digest'], sample_leaked: gone.has(r['sample_digest']), ...(keeper && !author && gone.has(r['sample_digest']) ? { leak_reason: gone.get(r['sample_digest']) } : {}), rubric_ref: known.has(r['rubric_ref']) ? r['rubric_ref'] : 'not_shown', ...words(r), at: r['created_at'] })),
    rulings: rulings.map((a) => ({ adjudication_id: a['adjudication_id'], ...name(a['adjudicator_id'], a['alias'], ['adjudicator_id', 'adjudicator']), verdict: a['verdict'], reasons: a['reasons'], settles: a['settles'], sample_digest: a['sample_digest'], at: a['created_at'] })),
  }
}

export interface LeakInput { sample_digest: string; reason: string }
/** What rests on this sample. Versions the keeper may not see are left out. */
async function leakOf(ctx: Ctx, i: LeakInput): Promise<{ reviews: number; versions: Node[] }> {
  checkText(i.reason, 'reason')
  if (await leaked(ctx, i.sample_digest)) return fail('CONFLICT', '这个样本已经登记过泄露。')
  const rows = await ctx.tx.rows(`SELECT target_type AS type, target_id AS id, target_rev AS revision, count(*)::int AS n FROM reviews WHERE org_id=app_org() AND sample_digest=$1 AND independent AND reviewer_kind='human' AND verdict<>'not_run' GROUP BY 1,2,3 ORDER BY 1,2,3`, [i.sample_digest])
  let reviews = 0; const versions: Node[] = []
  for (const { n, ...node } of rows) if (await ifVisible(visibleNode(ctx, node as Node))) { versions.push(node as Node); reviews += n }
  return { reviews, versions }
}
export async function previewLeak(ctx: Ctx, i: LeakInput): Promise<Confirm> {
  const { reviews, versions } = await leakOf(ctx, i)
  return { preview: { 样本: i.sample_digest, 作废的独立复验: reviews, 受影响的版本: await named(ctx, versions), 理由: i.reason, 说明: '确认后，用这个样本得出的独立复验都不再算数，这个样本也不能再用于评审。这些版本要换新样本重新复验。有必须通过的用例没过的，那条记录继续有效。不能撤销。' } }
}
export async function saveLeak(ctx: Ctx, i: LeakInput) {
  await lockGraph(ctx)
  const { reviews, versions } = await leakOf(ctx, i)
  await ctx.tx.run('INSERT INTO leaked_samples(org_id,sample_digest,reason,marked_by) VALUES (app_org(),$1,$2,$3)', [i.sample_digest, i.reason, ctx.user.id])
  await ctx.audit('sample.leaked', `sample:${i.sample_digest}`, { reviews })
  return { sample_digest: i.sample_digest, voided_reviews: reviews, versions: versions.map(nodeRef), message: '已登记。请换新样本，重新独立复验这些版本。' }
}
