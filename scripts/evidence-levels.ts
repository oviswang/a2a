/**
 * node scripts/evidence-levels.ts [--check]   Writes reports/evidence-levels.csv: how far every client and every acceptance case is proven.
 * Nothing here is claimed by hand. A client starts at its instructions, a probe with the real program raises it to `protocol`, and only a
 * record in reports/real-runs/*.json raises anything further. The two ways to connect are proven apart: `native` is the address added to the client
 * itself, which the website shows, `companion` our own program on the person's computer. `partly` says that real people walked some of a case, which does not settle it.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
// @ts-expect-error The Companion is plain JavaScript without types.
import * as matrix from '../packages/companion-core/probe/matrix.mjs'
// @ts-expect-error As above.
import { records } from '../packages/companion-core/src/capabilities.mjs'

export const LEVELS = matrix.LEVELS as string[], higher = matrix.higher as (a: string, b: string) => string, levelOf = matrix.levelOf as (r: Run) => string, realRuns = matrix.realRuns as () => Run[], native = () => matrix.nativePassed(matrix.nativeProbe()) as { client: string }[]

export type Route = 'native' | 'companion'
export interface Run { record: string; people: number; handover: boolean; content: string; independent_review: boolean; business_receipt: string | null; clients: { agent: string; route: Route; client?: string; version?: string; runtime?: string }[]; cases: Record<string, 'whole' | 'part'> }
export interface Row { kind: 'client' | 'case'; id: string; route: Route | ''; level: string; partly: string; needs: string; evidence: string }
export interface Sources { agents: { id: string; state: string }[]; probed: { client: string }[]; native: { client: string }[]; plan: string[]; blocked: Record<string, { level: string; needs: string; evidence?: string }>; runs: Run[] }

/** The directory lists what a person installs, the probe names the program it started. */
const PROBED: Record<string, string> = { claude_code: 'claude-code', codex: 'codex-cli' }

export function levels({ agents, probed, native, plan, blocked, runs }: Sources): Row[] {
  const best = (from: string, of: Run[]): string => of.map(levelOf).reduce(higher, from), cited = (of: Run[], or: string) => (of.length ? of.map((r) => r.record).join(' ') : or)
  return [
    ...agents.flatMap((a): Row[] => {
      const by = (route: Route) => runs.filter((r) => r.clients.some((c) => c.agent === a.id && c.route === route)), at = (p: { client: string }) => PROBED[p.client] === a.id, tried = probed.some(at), direct = native.some(at), said = a.state === 'none' ? 'none' : 'instructions'
      const row = (route: Route, from: string, or: string): Row => ({ kind: 'client', id: a.id, route, level: best(from, by(route)), partly: '', needs: '', evidence: cited(by(route), or) })
      return [row('native', direct ? 'protocol' : said, direct ? 'reports/v9.2.2/native-probe.json' : said === 'none' ? '' : 'site/agents.json'), ...(tried || by('companion').length ? [row('companion', tried ? 'protocol' : 'instructions', tried ? 'reports/client-matrix.csv' : '')] : [])]
    }),
    ...plan.map((id): Row => {
      const of = (how: string) => runs.filter((r) => r.cases[id] === how), base = blocked[id]?.level ?? 'protocol', level = best(base, of('whole')), partly = best(level, of('part'))
      return { kind: 'case', id, route: '', level, partly: partly === level ? '' : partly, needs: blocked[id]?.needs ?? 'protocol', evidence: cited([...of('whole'), ...of('part')], blocked[id] ? blocked[id].evidence ?? 'config/blocked.json' : 'reports/acceptance-latest.csv') }
    }),
  ]
}

const root = new URL('../', import.meta.url), text = (p: string) => readFileSync(new URL(p, root), 'utf8')
export const current = (): Row[] => levels({
  agents: JSON.parse(text('site/agents.json')).agents, probed: records(), native: native(), blocked: JSON.parse(text('config/evidence-levels.json')).blocked_cases, runs: realRuns(),
  plan: text('reference/acceptance/plan.csv').trim().split('\n').slice(1).map((l) => l.split(',')[0]!),
})
export const csv = (rows: Row[]): string => ['kind,id,route,level,partly,needs,evidence', ...rows.map((r) => [r.kind, r.id, r.route, r.level, r.partly, r.needs, r.evidence].join(','))].join('\n') + '\n'

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = current(), out = new URL('reports/evidence-levels.csv', root)
  if (process.argv.includes('--check')) { if (readFileSync(out, 'utf8') !== csv(rows)) { console.error('reports/evidence-levels.csv is out of date: run node scripts/evidence-levels.ts'); process.exit(1) } }
  else writeFileSync(out, csv(rows))
  for (const kind of ['client', 'case']) console.log(`${kind}s: ${LEVELS.map((l) => `${l} ${rows.filter((r) => r.kind === kind && r.level === l).length}`).join(', ')}`)
}
