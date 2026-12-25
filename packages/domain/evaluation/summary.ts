/** Turns recorded runs into per-environment, per-arm results. Pure: takes rows, returns numbers. */
import { estimate, mean, MIN_UNITS, runMatrix, type Estimate } from './policy.ts'

/** Why a run ended without a result. */
export const NO_RESULT = ['timeout', 'refused', 'missing_credential', 'env_unknown'] as const

export interface PlanView {
  env_ids: string[]; arms: string[]; tasks: string[]; repeats: number
  /** Pre-registered, in quality units: least useful gain, and largest tolerated loss. */
  minBenefit: number; margin: number
  /** Least useful relative saving of cost or time, 0–1. */
  minSaving: number
}
export interface RunRow {
  run_id: string; env_id: string; task: string; arm: string; repeat: number; attempt: number; state: string
  passed: boolean | null; hard_failure: boolean; quality: number | null; minutes: number | null; cost_minor: number | null
  contaminated: string | null; observed_fingerprint: string | null; no_result_reason?: string | null
}
export type Finding = 'better' | 'worse' | 'within_margin' | 'inconclusive'
export interface Delta {
  comparison: string; paired_units: number
  quality: Estimate & { direction: 'higher_is_better'; finding: Finding; noninferior: boolean }
  cost_minor: Estimate & { direction: 'lower_is_better'; relative: number | null; finding: Finding }
  minutes: Estimate & { direction: 'lower_is_better'; relative: number | null; finding: Finding }
  /** Tasks where the baseline passed more often than the candidate, or the candidate broke a hard rule. */
  regressions: string[]; reasons: string[]
}
export interface ArmResult {
  arm: string; units: number; planned_units: number; repeats: number; recorded_attempts: number; failed_attempts: number; no_result: number; hard_failures: number
  no_result_reasons: Record<string, number>
  passed_slots: number; missing_slots: number; contaminated_attempts: number; quality_mean: number | null
  /** Null while any attempt's cost is unknown; known_cost_minor is then only a lower bound. */
  cost_minor: number | null; known_cost_minor: number; minutes: number
}

/** One planned execution after retries. The first attempt that produced a result is the result; every clean attempt's cost counts. */
interface Outcome { passed: boolean; quality: number | null; cost: number | null; minutes: number; hard: boolean }
const isRecorded = (r: RunRow) => r.state !== 'reserved'
const key = (env: string, task: string, arm: string, repeat: number) => JSON.stringify([env, task, arm, repeat])
function groupBy<T>(xs: readonly T[], by: (x: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const x of xs) { const k = by(x), g = out.get(k); if (g) g.push(x); else out.set(k, [x]) }
  return out
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

export const COMPARISONS: readonly (readonly [string, string])[] = [['M1', 'M0'], ['M2', 'M1'], ['M3', 'M2'], ['W1', 'W0'], ['W2', 'W1']]

export function outcomes(rows: readonly RunRow[]): Map<string, Outcome> {
  const bySlot = groupBy(rows.filter((r) => isRecorded(r) && !r.contaminated), (r) => key(r.env_id, r.task, r.arm, r.repeat))
  const out = new Map<string, Outcome>()
  for (const [k, attempts] of bySlot) {
    const first = attempts.toSorted((a, b) => a.attempt - b.attempt).find((r) => r.passed !== null)
    if (first) out.set(k, {
      passed: first.passed!, quality: first.quality, hard: attempts.some((r) => r.hard_failure),
      cost: attempts.some((r) => r.cost_minor === null) ? null : sum(attempts.map((r) => r.cost_minor!)), minutes: sum(attempts.map((r) => r.minutes ?? 0)),
    })
  }
  return out
}

/** Paired by task and repeat inside one environment, then averaged so that each task counts once. */
export function compare(plan: PlanView, rows: readonly RunRow[], env: string, candidate: string, baseline: string): Delta {
  const got = outcomes(rows), q: number[] = [], c: number[] = [], m: number[] = [], baseCost: number[] = [], baseMinutes: number[] = [], regressions: string[] = [], reasons = new Set<string>()
  let paired = 0
  for (const task of plan.tasks) {
    const hard = rows.some((r) => r.env_id === env && r.task === task && r.arm === candidate && !r.contaminated && r.hard_failure)
    const pairs = Array.from({ length: plan.repeats }, (_, i) => [got.get(key(env, task, candidate, i + 1)), got.get(key(env, task, baseline, i + 1))] as const)
      .filter((p): p is readonly [Outcome, Outcome] => !!p[0] && !!p[1])
    if (pairs.length < plan.repeats) reasons.add('incomplete')
    if (hard || sum(pairs.map(([a]) => +a.passed)) < sum(pairs.map(([, b]) => +b.passed))) regressions.push(task)
    if (!pairs.length) continue
    paired++
    if (pairs.every(([a, b]) => a.quality !== null && b.quality !== null)) q.push(mean(pairs.map(([a, b]) => a.quality! - b.quality!))!)
    else reasons.add('quality_missing')
    if (pairs.every(([a, b]) => a.cost !== null && b.cost !== null)) { c.push(mean(pairs.map(([a, b]) => a.cost! - b.cost!))!); baseCost.push(mean(pairs.map(([, b]) => b.cost!))!) }
    else reasons.add('cost_unknown')
    m.push(mean(pairs.map(([a, b]) => a.minutes - b.minutes))!); baseMinutes.push(mean(pairs.map(([, b]) => b.minutes))!)
  }
  if (paired < MIN_UNITS) reasons.add('too_few_units')
  const solid = !reasons.has('incomplete') && !reasons.has('too_few_units')
  const quality = estimate(q), cost = estimate(c), minutes = estimate(m)
  const measurable = solid && !reasons.has('quality_missing') && quality.low !== null && quality.high !== null
  const noninferior = measurable && quality.low! >= -plan.margin
  const qualityFinding = (): Finding => {
    if (!measurable) return 'inconclusive'
    if (quality.low! >= plan.minBenefit) return 'better'
    if (quality.high! < -plan.margin) return 'worse'
    return noninferior && quality.high! < plan.minBenefit ? 'within_margin' : 'inconclusive'
  }
  const saving = (e: Estimate, base: number[], known: boolean) => {
    const b = mean(base), relative = b && e.mean !== null ? e.mean / b : null            // no relative change against a zero baseline
    const finding: Finding = !solid || !known || e.low === null || e.high === null || relative === null ? 'inconclusive'
      : e.high <= -plan.minSaving * b! ? 'better' : e.low > 0 ? 'worse' : 'inconclusive'
    return { ...e, direction: 'lower_is_better' as const, relative, finding }
  }
  return {
    comparison: `${candidate}-${baseline}`, paired_units: paired,
    quality: { ...quality, direction: 'higher_is_better', finding: qualityFinding(), noninferior },
    cost_minor: saving(cost, baseCost, !reasons.has('cost_unknown')), minutes: saving(minutes, baseMinutes, true),
    regressions, reasons: [...reasons],
  }
}

export function summarize(plan: PlanView, rows: readonly RunRow[]) {
  const got = outcomes(rows)
  return plan.env_ids.map((env) => {
    const here = rows.filter((r) => r.env_id === env)
    const arms = plan.arms.map((arm): ArmResult => {
      const mine = here.filter((r) => r.arm === arm && isRecorded(r)), clean = mine.filter((r) => !r.contaminated)
      const slots = runMatrix([env], plan.tasks, [arm], plan.repeats).map((s) => ({ task: s.task, o: got.get(key(env, s.task, arm, s.repeat)) }))
      const done = slots.filter((s): s is { task: string; o: Outcome } => !!s.o)
      const perTask = [...groupBy(done, (s) => s.task).values()].map((xs) => (xs.every((x) => x.o.quality !== null) ? mean(xs.map((x) => x.o.quality!)) : null))
      const known = sum(clean.map((r) => r.cost_minor ?? 0))
      return {
        arm, units: new Set(done.map((s) => s.task)).size, planned_units: plan.tasks.length, repeats: plan.repeats,
        recorded_attempts: clean.length, failed_attempts: clean.filter((r) => r.passed !== true).length, no_result: clean.filter((r) => r.passed === null).length,
        no_result_reasons: Object.fromEntries([...NO_RESULT, 'not_stated'].map((k) => [k, clean.filter((r) => r.passed === null && (r.no_result_reason ?? 'not_stated') === k).length])),
        hard_failures: clean.filter((r) => r.hard_failure).length, passed_slots: done.filter((s) => s.o.passed).length, missing_slots: slots.length - done.length,
        contaminated_attempts: mine.length - clean.length,
        quality_mean: perTask.length && !perTask.includes(null) ? mean(perTask as number[]) : null,
        cost_minor: clean.some((r) => r.cost_minor === null) ? null : known, known_cost_minor: known, minutes: sum(clean.map((r) => r.minutes ?? 0)),
      }
    })
    return {
      env_id: env, arms, complete: arms.every((a) => a.missing_slots === 0),
      deltas: COMPARISONS.filter(([a, b]) => plan.arms.includes(a) && plan.arms.includes(b)).map(([a, b]) => compare(plan, rows, env, a, b)),
      contaminated: here.filter((r) => r.contaminated).map((r) => ({ run_id: r.run_id, task: r.task, arm: r.arm, repeat: r.repeat, attempt: r.attempt, reason: r.contaminated, cost_minor: r.cost_minor, minutes: r.minutes,
        ...(r.contaminated === 'env_drift' ? { observed_fingerprint: r.observed_fingerprint } : {}) })),
    }
  })
}
