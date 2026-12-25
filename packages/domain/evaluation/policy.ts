/** Pure evaluation arithmetic and safeguards. No database, no clock. */

export interface Safeguards { known: boolean; hardPass: boolean; independent: boolean; approved: boolean; unspent: number; adequate: boolean; noninferior: boolean; rights: boolean }
export type Verdict = 'BLOCK' | 'RETEST' | 'HOLD' | 'ELIGIBLE_FOR_MANUAL_DECISION'
/** Same order as reference/acceptance/check_v9.py policy(): nothing later can outweigh rights or a hard failure. */
export function decide(s: Safeguards): Verdict {
  if (!s.rights || !s.hardPass) return 'BLOCK'
  if (!s.known || s.unspent <= 0 || !s.adequate) return 'RETEST'
  if (!s.independent || !s.approved || !s.noninferior) return 'HOLD'
  return 'ELIGIBLE_FOR_MANUAL_DECISION'
}

export interface Slot { env: string; task: string; arm: string; repeat: number }
/** Every planned execution: environments × tasks × arms × repeats. */
export const runMatrix = (envs: readonly string[], tasks: readonly string[], arms: readonly string[], repeats: number): Slot[] =>
  envs.flatMap((env) => tasks.flatMap((task) => arms.flatMap((arm) => Array.from({ length: repeats }, (_, i) => ({ env, task, arm, repeat: i + 1 })))))

/** Fewer independent tasks than this never support changing anything, however clean they look. */
export const MIN_UNITS = 5

const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042]
export const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
export interface Estimate { n: number; mean: number | null; low: number | null; high: number | null }
/** 95% t interval over independent tasks. One task has no interval. */
export function estimate(xs: readonly number[]): Estimate {
  const n = xs.length, m = mean(xs)
  if (m === null || n < 2) return { n, mean: m, low: null, high: null }
  const half = (T95[n - 2] ?? 2.042) * Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1) / n)
  return { n, mean: m, low: m - half, high: m + half }
}

export interface Interval { units: number; low: number; high: number }
/**
 * 95% Wilson interval for a share. `units` counts independent works, which may be fewer than the
 * tasks behind the share: a work done twice says no more than one. Null when there is no share.
 */
export function shareInterval(rate: number | null, units: number): Interval | null {
  if (rate === null || units < 1) return null
  const z2 = 1.96 ** 2, mid = rate + z2 / (2 * units), half = 1.96 * Math.sqrt(rate * (1 - rate) / units + z2 / (4 * units ** 2)), all = 1 + z2 / units
  return { units, low: Math.max(0, (mid - half) / all), high: Math.min(1, (mid + half) / all) }
}
