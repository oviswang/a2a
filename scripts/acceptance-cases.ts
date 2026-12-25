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

export interface Versions { commit: string; changed: boolean; package_lock_sha256: string; node: string; postgresql: string; playwright: string; chromium: string; pg_dump: string; python: string; claude_code: string; codex: string; os: string }
/** What one job of a run saw. `skipped` names the reason of each. */
export interface Part { shard: { i: number; of: number }; files: string[]; at: string; versions: Versions; tests: Outcome[]; crashed: Outcome[]; failures: string[]; skipped: string[] }

/** Which files the i-th of n jobs runs: the largest first, each to the job with the least so far. The same on every machine. */
export function shardOf(files: { file: string; size: number }[], i: number, of: number): string[] {
  if (!Number.isInteger(i) || !Number.isInteger(of) || i < 1 || i > of) throw new Error(`no such part: ${i}/${of}`)
  const jobs = Array.from({ length: of }, () => ({ size: 0, files: [] as string[] }))
  for (const f of [...files].sort((a, b) => b.size - a.size || (a.file < b.file ? -1 : 1))) { const least = jobs.reduce((a, b) => (b.size < a.size ? b : a)); least.size += f.size; least.files.push(f.file) }
  return jobs[i - 1]!.files.sort()
}
/** One result of all parts. They must be of one commit and one set of versions, and together have run every file exactly once. */
export function merged(parts: Part[], files: string[]): Part {
  const [first] = parts; if (!first) throw new Error('no part to merge')
  for (const p of parts) if (JSON.stringify(p.versions) !== JSON.stringify(first.versions)) throw new Error(`part ${p.shard.i} is of another commit or other versions than part ${first.shard.i}`)
  const ran = parts.flatMap((p) => p.files), wrong = [...files.filter((f) => ran.filter((r) => r === f).length !== 1), ...ran.filter((r) => !files.includes(r))]
  if (wrong.length) throw new Error(`not run exactly once: ${wrong.join(' ')}`)
  const of = <T>(pick: (p: Part) => T[]): T[] => parts.flatMap(pick)
  return { shard: { i: 1, of: 1 }, files, at: parts.map((p) => p.at).sort().at(-1)!, versions: first.versions, tests: of((p) => p.tests), crashed: of((p) => p.crashed), failures: of((p) => p.failures), skipped: of((p) => p.skipped) }
}
