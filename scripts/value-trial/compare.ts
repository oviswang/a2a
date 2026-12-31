/**
 * What another scorer changed on the same records: one line for each row and metric that is not as it was. Old results are only read.
 *   node scripts/value-trial/compare.ts --old <RESULTS.csv with a column experiment> --new <experiment>=<folder with RESULTS.csv>[,…] --to <new file.csv>
 * A row of the old table without a new one gets the line "not re-judged": it keeps its old numbers. Columns that only one of the two has are named and not compared.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { csv } from './score.ts'

type Row = Record<string, string>
export interface Change { experiment: string; run: string; task: string; group: string; metric: string; old: string; new: string }
export function changes(old: Row[], now: Map<string, Row[]>): Change[] {
  return old.flatMap((o) => {
    const at = { experiment: o['experiment']!, run: o['run']!, task: o['task']!, group: o['group']! }, n = now.get(at.experiment)?.find((r) => r['run'] === at.run && r['task'] === at.task && r['group'] === at.group); if (!n) return [{ ...at, metric: '*', old: '', new: 'not re-judged' }]
    return Object.keys(o).filter((k) => k !== 'experiment' && k in n && o[k] !== n[k]).map((k) => ({ ...at, metric: k, old: o[k]!, new: n[k]! }))
  })
}

if (import.meta.filename === process.argv[1]) {
  const { values: v } = parseArgs({ options: { old: { type: 'string' }, new: { type: 'string' }, to: { type: 'string' } } }); if (!v.old || !v.new || !v.to) { console.error('Give --old, --new and --to'); process.exit(2) } if (existsSync(v.to)) throw new Error(`${v.to} is there already`)
  const read = (f: string) => csv(readFileSync(f, 'utf8')) as Row[], old = read(v.old), now = new Map(v.new.split(',').map((x) => { const [name = '', dir = ''] = x.split('='); return [name, read(join(dir, 'RESULTS.csv'))] as const })), out = changes(old, now), had = Object.keys(old[0] ?? {}), has = Object.keys([...now.values()][0]?.[0] ?? {}), cell = (x: string) => (/[",\n]/.test(x) ? `"${x.replaceAll('"', '""')}"` : x)
  writeFileSync(v.to, `${[['experiment', 'run', 'task', 'group', 'metric', 'old', 'new'], ...out.map((c) => [c.experiment, c.run, c.task, c.group, c.metric, c.old, c.new].map(cell))].join('\n')}\n`)
  console.log(JSON.stringify({ rows: old.length, rows_changed: new Set(out.filter((c) => c.metric !== '*').map((c) => c.experiment + c.run)).size, not_rejudged: out.filter((c) => c.metric === '*').length, by_metric: Object.fromEntries([...new Set(out.map((c) => c.metric))].map((m) => [m, out.filter((c) => c.metric === m).length])), only_new: has.filter((k) => !had.includes(k)), only_old: had.filter((k) => k !== 'experiment' && !has.includes(k)) }, null, 1))
}
