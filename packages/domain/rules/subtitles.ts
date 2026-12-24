/**
 * Subtitle boundary rule. Cues are half-open [start, end) in integer milliseconds.
 * Rule 1 is the demo's old rule, which wrongly reports touching cues; rule 2 is the corrected one.
 */
export type RuleVersion = 1 | 2
export interface Cue { id: string; track: string; start: number; end: number }
export interface Overlap { cue: string; overlaps: string; track: string }

export const validSpan = (start: unknown, end: unknown): boolean =>
  Number.isSafeInteger(start) && Number.isSafeInteger(end) && (start as number) >= 0 && (start as number) < (end as number)

/** null means the input is not two valid spans; it is neither a pass nor an overlap. */
export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number, rule: RuleVersion = 2): boolean | null {
  if (!validSpan(aStart, aEnd) || !validSpan(bStart, bEnd)) return null
  const from = Math.max(aStart, bStart), to = Math.min(aEnd, bEnd)
  return rule === 1 ? from <= to : from < to
}

export type PairCase = readonly [number, number, number, number, boolean | null]
/** Reruns recorded samples; every case is reported so a failure can be looked at, not averaged away. */
export function runPairs(cases: readonly PairCase[], rule: RuleVersion): { passed: number; total: number; cases: { expected: boolean | null; observed: boolean | null; pass: boolean }[] } {
  const out = cases.map(([a, b, c, d, expected]) => { const observed = overlaps(a, b, c, d, rule); return { expected, observed, pass: observed === expected } })
  return { passed: out.filter((c) => c.pass).length, total: out.length, cases: out }
}

/**
 * Checks each track on its own. Remembering the cue with the greatest end so far, rather than
 * the previous cue, is what catches a long cue that contains several later ones.
 */
export function findOverlaps(cues: readonly Cue[]): { overlaps: Overlap[]; invalid: string[] } {
  const found: Overlap[] = [], longest = new Map<string, Cue>()
  const valid = cues.filter((c) => validSpan(c.start, c.end))
  for (const c of [...valid].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const prior = longest.get(c.track)
    if (prior && c.start < prior.end) found.push({ cue: c.id, overlaps: prior.id, track: c.track })
    if (!prior || c.end > prior.end) longest.set(c.track, c)
  }
  return { overlaps: found, invalid: cues.filter((c) => !validSpan(c.start, c.end)).map((c) => c.id) }
}
