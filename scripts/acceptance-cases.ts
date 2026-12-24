/** Which acceptance cases the test sources claim, and what a run proves about them. Kept apart from the runner so it can be tested. */
export interface Outcome { ok: boolean; file: string; name: string; error?: string }

const ids = (prefix: string): string[] => [...prefix.matchAll(/\[([A-Z]\d+)\]/g)].map((m) => m[1]!)
export const idsOf = (name: string): string[] => ids(/^(\[[A-Z]\d+\])+/.exec(name)?.[0] ?? '')
/** One entry per test that carries the id, read from the source: a file that crashes reports nothing about its own tests. */
export const claimed = (source: string): string[] => [...source.matchAll(/\btest\(\s*['"`]((?:\[[A-Z]\d+\])+)/g)].flatMap((m) => ids(m[1]!))

/** Results by case id. A test that never reported, or a file that failed as a whole, counts as a failure of every id it claims. */
export function outcomes(sources: Record<string, string>, tests: Outcome[], crashed: Outcome[]): Map<string, Outcome[]> {
  const by = new Map<string, Outcome[]>(), add = (id: string, o: Outcome) => { by.set(id, [...(by.get(id) ?? []), o]) }
  for (const t of tests) for (const id of idsOf(t.name)) add(id, t)
  for (const [file, source] of Object.entries(sources)) {
    const claims = claimed(source), crash = crashed.find((c) => c.file === file)
    for (const id of new Set(claims)) {
      if (crash) add(id, crash)
      else if ((by.get(id) ?? []).filter((t) => t.file === file).length < claims.filter((c) => c === id).length) add(id, { ok: false, file, name: `a test for ${id} in ${file} gave no result` })
    }
  }
  return by
}

/** One short line about a failure. Connection strings are taken out, because this goes into a file that is kept. */
export const why = (error: unknown): string => String((error as { cause?: { message?: string } })?.cause?.message ?? (error as { message?: string })?.message ?? error ?? '')
  .split('\n')[0]!.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').trim().slice(0, 160)
