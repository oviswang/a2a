/** Recomputes the evidence behind an adaptation decision. The caller's own reading of it is never used. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { notFound } from '#core/errors.ts'
import { digestOf, type Json } from '#core/util.ts'
import { requiredClosure, type Node } from '#domain/access.ts'
import { authorsOf, nodeRef, requiredNodes } from '#domain/capabilities/graph.ts'
import { envKnown, rubricFaults, standing } from '#domain/capabilities/state.ts'
import { decide, type Safeguards, type Verdict } from './policy.ts'
import { compare, summarize, type RunRow } from './summary.ts'
import { planView } from './plan.ts'
import { delivery, missingChecks } from './delivery.ts'
import { recordLearning } from './learning.ts'
import { ANY_ENV, currentState, refOf, text, type VersionRef } from './state.ts'

export type Change = 'keep' | 'simplify' | 'rebuild' | 'retire'
/** Why a request was weakened, and which safeguard each reason belongs to. */
const REASONS = {
  single_environment_only: 'known', environment_unknown: 'known', environment_not_tested: 'known', environment_drifted: 'known',
  no_evaluation: 'adequate', exploratory: 'adequate', incomplete: 'adequate', too_few_units: 'adequate', too_few_repeats: 'adequate', quality_missing: 'adequate', review_conflict: 'adequate', rubric_unfit: 'adequate',
  budget_stopped: 'unspent', key_regression: 'hardPass', required_checks_missing: 'hardPass', open_critical_issue: 'hardPass', dependency_unavailable: 'rights',
  no_independent_review: 'independent', quarantine_needs_new_review: 'independent',
  no_proven_gain: 'noninferior', quality_loss_not_ruled_out: 'noninferior', no_proven_saving: 'noninferior', current_form_still_works: 'noninferior',
} as const satisfies Record<string, keyof Safeguards>
export type Reason = keyof typeof REASONS
export const REASON_TEXT: Record<Reason, string> = {
  single_environment_only: '结论只能针对一个环境', environment_unknown: '环境信息不完整', environment_not_tested: '这个环境没有被评测', environment_drifted: '评测中环境发生变化',
  no_evaluation: '没有评测记录', exploratory: '只是探索性观察', incomplete: '评测还没有做完', too_few_units: '独立样本太少', too_few_repeats: '重复次数太少', quality_missing: '缺少质量评分', review_conflict: '评审有分歧', rubric_unfit: '评测依据的判断标准已停用或已收回',
  budget_stopped: '预算中断', key_regression: '出现关键回归', required_checks_missing: '缺少必需检查', open_critical_issue: '有未解决的关键问题', dependency_unavailable: '必要资料不可用',
  no_independent_review: '没有独立真人复验', quarantine_needs_new_review: '隔离后还没有重新复验',
  no_proven_gain: '没有证明有效增益', quality_loss_not_ruled_out: '不能排除质量下降', no_proven_saving: '没有证明更省', current_form_still_works: '当前版本仍然有效',
}
/** Candidate arm, baseline arm. Retiring asks whether context alone (M1) is as good as the current form (M2). */
const COMPARED: Record<Change, readonly [string, string]> = { keep: ['M2', 'M1'], simplify: ['M3', 'M2'], rebuild: ['M2', 'M1'], retire: ['M1', 'M2'] }

export interface Assessment { verdict: Verdict; reasons: Reason[]; evidence: Record<string, Json>; subjects: Node[] }

export async function assess(ctx: Ctx, cap: VersionRef, taskScope: string, env: Row, want: Change, planId: string | null): Promise<Assessment> {
  const { tx, org } = ctx, envId = env['env_id'] as string, reasons = new Set<Reason>(), evidence: Record<string, Json> = {}
  const self: Node = { type: 'capability', ...cap }, starts: Node[] = [self], uses = want === 'keep' || want === 'simplify'
  if (envId === ANY_ENV) reasons.add('single_environment_only')
  if (!envKnown(env)) reasons.add('environment_unknown')

  const plan = planId ? await tx.one('SELECT * FROM eval_plans WHERE org_id=$1 AND plan_id=$2', [org.id, planId]) : undefined
  if (planId && (!plan || plan['experiment'] !== 'M' || plan['capability_id'] !== cap.id || plan['doc'].capability_ref !== text(cap))) return notFound()
  if (!plan) reasons.add('no_evaluation')
  else if (!plan['env_ids'].includes(envId)) reasons.add('environment_not_tested')
  else {
    const rows = await tx.rows('SELECT * FROM eval_runs WHERE org_id=$1 AND plan_id=$2', [org.id, planId]) as RunRow[], view = planView(plan)
    const [candidate, baseline] = COMPARED[want], here = summarize(view, rows).find((e) => e.env_id === envId)!
    if (plan['doc'].exploratory) reasons.add('exploratory')
    // Whether they qualified was asked when it was registered. Plans from before that was asked keep the gates they named; for any plan, one that was withdrawn since measures nothing more.
    const gates = (plan['doc'].hard_gate_refs as string[]).map((ref) => ({ target_type: 'capability', target_id: cap.id, target_rev: cap.revision, rubric_ref: ref })), fault = await rubricFaults(tx, gates)
    if (gates.some((g) => fault(g) === 'withdrawn')) reasons.add('rubric_unfit')
    if (here.contaminated.some((r) => r.reason === 'env_drift')) reasons.add('environment_drifted')
    if (!here.complete) reasons.add(plan['status'] === 'stopped' ? 'budget_stopped' : 'incomplete')
    if (![candidate, baseline].every((a) => view.arms.includes(a))) reasons.add('no_evaluation')
    const d = compare(view, rows, envId, candidate, baseline)
    for (const r of ['too_few_units', 'quality_missing'] as const) if (d.reasons.includes(r)) reasons.add(r)
    if (want !== 'rebuild' && d.regressions.length) reasons.add('key_regression')
    if (want === 'retire' && view.repeats < 2) reasons.add('too_few_repeats')
    if (want === 'keep' && d.quality.finding !== 'better') reasons.add('no_proven_gain')
    if (want === 'rebuild' && d.quality.finding === 'better') reasons.add('current_form_still_works')
    if ((want === 'simplify' || want === 'retire') && !d.quality.noninferior) reasons.add('quality_loss_not_ruled_out')

    const refs = plan['doc'].deliveries ?? {}, form = uses && refs[candidate] ? await delivery(ctx, refs[candidate]) : undefined
    if (form) {
      const node: Node = { type: 'delivery', ...refOf(refs[candidate]) }
      starts.push(node)
      const lost = await missingChecks(ctx, cap, form['required_checks'])
      if (lost.names.length || lost.hidden) reasons.add('required_checks_missing')
      const hard = [...new Set(rows.filter((r) => r.env_id === envId && r.arm === candidate && !r.contaminated && r.hard_failure).map((r) => r.task))].sort()
      // The averages do not matter here: this form stops being recommended in this environment now.
      if (hard.length) evidence['issue_id'] = (await recordLearning(ctx, { source: 'evaluation', eventId: `${planId}:${envId}:${candidate}:${digestOf(hard).slice(0, 12)}`, target: node, envId, issueType: 'key_regression', severity: 'critical', attemptAlias: planId!, confirmed: true, evidence: { failing_inputs: hard.slice(0, 20) } })).issue_id
    }
    if (want === 'simplify') {
      const full = refs.M2 ? await delivery(ctx, refs.M2) : undefined
      const shorter = !!form && !!full && form['est_tokens'] <= full['est_tokens'] * (1 - view.minSaving)
      if (!shorter && d.cost_minor.finding !== 'better' && d.minutes.finding !== 'better') reasons.add('no_proven_saving')
      evidence['context_tokens'] = { candidate: form?.['est_tokens'] ?? null, baseline: full?.['est_tokens'] ?? null }
    }
    Object.assign(evidence, { plan_id: planId, plan_digest: plan['digest'], sample_digest: plan['sample_digest'], rubric_refs: plan['doc'].hard_gate_refs, comparison: d as unknown as Json, contaminated: here.contaminated.length })
  }

  const nodes = await requiredNodes(tx, starts), opinions = await standing(tx, nodes, envId)
  if (opinions.some((g) => g.open)) reasons.add('review_conflict')
  if (uses) {
    // An evaluated candidate may still await approval; anything else missing blocks it.
    for (const s of starts) if ((await requiredClosure(ctx, s)).blocked.some((b) => b.reason !== 'status_candidate')) reasons.add('dependency_unavailable')
    if (await tx.one(`SELECT 1 FROM issues i JOIN unnest($2::text[]) AS n(ref) ON n.ref=i.target_type||':'||i.target_id||'@'||i.target_rev WHERE i.org_id=$1 AND i.severity='critical' AND i.status<>'closed' AND i.env_id IN ('*',$3) LIMIT 1`, [org.id, nodes.map(nodeRef), envId])) reasons.add('open_critical_issue')
    const authors = await authorsOf(tx, nodes), subjects = starts.map(nodeRef)
    const passes = opinions.filter((g) => !g.open && g.outcome === 'pass' && subjects.includes(nodeRef(g.target))).flatMap((g) => g.opinions).filter((o) => o.verdict === 'pass' && !authors.has(o.reviewer_id))
    if (!passes.length) reasons.add('no_independent_review')
    const held = await currentState(ctx, cap, taskScope, envId)
    if (held?.['state'] === 'quarantined' && !passes.some((o) => o.created_at > held['updated_at'])) reasons.add('quarantine_needs_new_review')
    evidence['independent_reviews'] = passes.map((o) => o.review_id)
  }

  // Approval is not decided here: a person gives it when the default is changed.
  const flags: Safeguards = { known: true, hardPass: true, independent: true, approved: true, unspent: 1, adequate: true, noninferior: true, rights: true }
  for (const r of reasons) { const f = REASONS[r]; if (f === 'unspent') flags.unspent = 0; else flags[f] = false }
  return { verdict: decide(flags), reasons: [...reasons], evidence, subjects: starts }
}
