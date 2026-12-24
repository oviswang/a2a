/**
 * Runs every test and appends one row per acceptance case to reports/acceptance.csv.
 * PASS: every test carrying the case id passed, and at least one exists. FAIL: any of them failed,
 * gave no result, or sits in a file that failed as a whole.
 * BLOCKED: listed in config/blocked.json with the missing real-world evidence. Otherwise NOT_RUN.
 * Earlier rows are never rewritten; reports/acceptance-latest.csv holds only the newest run.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, globSync, readFileSync, writeFileSync } from 'node:fs'
import { run } from 'node:test'
import pg from 'pg'
import { outcomes, why, type Outcome } from './acceptance-cases.ts'

process.chdir(new URL('..', import.meta.url).pathname)
process.env['TEST_DATABASE_URL'] ??= execFileSync('bash', ['scripts/pg-local.sh', 'start'], { encoding: 'utf8' }).trim()
const text = (p: string) => readFileSync(p, 'utf8')
const plan = text('reference/acceptance/plan.csv').trim().split('\n').slice(1).map((l) => l.split(',')).map(([id, stage]) => ({ id: id!, stage: stage! }))
const blocked = JSON.parse(text('config/blocked.json')) as Record<string, string>
const files = globSync(['tests/**/*.test.ts', 'tests/**/*.test.mjs']).sort()
const tests: Outcome[] = [], crashed: Outcome[] = [], failures: string[] = []

for await (const e of run({ files, concurrency: 4, timeout: 180_000 })) {
  if (e.type !== 'test:pass' && e.type !== 'test:fail') continue
  const d = e.data as { name: string; file?: string; skip?: unknown; todo?: unknown; details?: { type?: string; error?: unknown } }
  const whole = files.find((f) => d.name.endsWith(f))
  if (d.details?.type === 'suite' || whole) {
    if (e.type === 'test:fail') { failures.push(d.name); if (whole) crashed.push({ ok: false, file: whole, name: `${whole} failed as a whole`, error: why(d.details?.error) }) }
    continue
  }
  const skipped = d.skip !== undefined || d.todo !== undefined, ok = e.type === 'test:pass' && !skipped, file = (d.file ?? '').replace(`${process.cwd()}/`, '')
  if (!ok) failures.push(`${skipped ? 'skipped: ' : ''}${file}: ${d.name}${skipped ? '' : ` | ${why(d.details?.error)}`}`)
  tests.push({ ok, file, name: d.name, ...(ok ? {} : { error: skipped ? 'skipped' : why(d.details?.error) }) })
}
const seen = outcomes(Object.fromEntries(files.map((f) => [f, text(f)])), tests, crashed)
const db = new pg.Client({ connectionString: process.env['TEST_DATABASE_URL']! }); await db.connect()
const postgres = (await db.query('SHOW server_version')).rows[0].server_version as string; await db.end()

const cell = (s: string) => /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim() + (execFileSync('git', ['status', '--porcelain', '--', '.', ':!reports'], { encoding: 'utf8' }).trim() ? '+local' : '')
const at = new Date().toISOString(), environment = `local synthetic; node ${process.versions.node}; PostgreSQL ${postgres}; commit ${commit}`
const rows = plan.map(({ id, stage }) => {
  const t = seen.get(id) ?? []
  if (blocked[id] && !t.some((x) => !x.ok)) return [id, stage, 'BLOCKED', '', environment, t.length ? `${at} partial: ${[...new Set(t.map((x) => x.file))].join(' ')}` : at, blocked[id]!]
  if (!t.length) return [id, stage, 'NOT_RUN', '', '', at, 'no test covers the whole expectation']
  const ran = [...new Set(t.map((x) => x.file))]
  return [id, stage, t.every((x) => x.ok) ? 'PASS' : 'FAIL', `node --test ${ran.join(' ')}`, environment, `${at} ${t.length} test(s)`, t.every((x) => x.ok) ? '' : t.filter((x) => !x.ok).map((x) => (x.error ? `${x.name}: ${x.error}` : x.name)).join(' | ')]
})
const unknown = [...seen.keys()].filter((id) => !plan.some((p) => p.id === id))
if (unknown.length) failures.push(`unknown case ids: ${unknown.join(' ')}`)
const body = rows.map((r) => r.map(cell).join(',')).join('\n') + '\n', head = 'id,stage,status,command,environment,evidence,reason\n'
if (!existsSync('reports/acceptance.csv')) writeFileSync('reports/acceptance.csv', text('reference/acceptance/plan.csv').trimEnd() + '\n')
appendFileSync('reports/acceptance.csv', body); writeFileSync('reports/acceptance-latest.csv', head + body)
const count = (s: string) => rows.filter((r) => r[2] === s).length
console.log(`${tests.length} tests, ${failures.length} not passed; cases: PASS ${count('PASS')}, FAIL ${count('FAIL')}, BLOCKED ${count('BLOCKED')}, NOT_RUN ${count('NOT_RUN')}`)
for (const f of failures) console.error(`  ${f}`)
process.exit(failures.length || count('FAIL') ? 1 : 0)
