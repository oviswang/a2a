/**
 * Runs every test and appends one row per acceptance case to reports/acceptance.csv.
 * PASS: every test carrying the case id passed, and at least one exists. FAIL: any of them failed,
 * gave no result, or sits in a file that failed as a whole.
 * BLOCKED: listed in config/blocked.json with the missing real-world evidence. Otherwise NOT_RUN.
 * Earlier rows are never rewritten; reports/acceptance-latest.csv holds only the newest run.
 *
 * With --out <dir> nothing in the repository is written: <dir> gets acceptance.csv, run.json and evidence-levels.csv. For parallel jobs:
 *   node scripts/acceptance.ts --shard 1/4 --out <dir>     runs a quarter of the files and writes <dir>/part-1-of-4.json
 *   node scripts/acceptance.ts --merge <dir>               makes the report of the parts in <dir>; a missing or foreign part is an error
 * --jobs <n> is how many files run at a time, 4 unless said.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, globSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { run } from 'node:test'
import { parseArgs } from 'node:util'
import pg from 'pg'
import { merged, outcomes, shardOf, why, type Outcome, type Part, type Versions } from './acceptance-cases.ts'
import { csv as levelsCsv, current } from './evidence-levels.ts'

const { values: args } = parseArgs({ options: { shard: { type: 'string' }, out: { type: 'string' }, merge: { type: 'string' }, jobs: { type: 'string', default: '4' } } })
if (args.shard && !args.out) throw new Error('--shard needs --out')
if (args.merge && (args.shard || args.out)) throw new Error('--merge takes no other option')
const out = args.out && resolve(args.out), parts = args.merge && resolve(args.merge)
process.chdir(new URL('..', import.meta.url).pathname)
const text = (p: string) => readFileSync(p, 'utf8')
const plan = text('reference/acceptance/plan.csv').trim().split('\n').slice(1).map((l) => l.split(',')).map(([id, stage]) => ({ id: id!, stage: stage! }))
const blocked = JSON.parse(text('config/blocked.json')) as Record<string, string>
const files = globSync(['tests/**/*.test.ts', 'tests/**/*.test.mjs']).sort()

const said = (command: string, ...a: string[]): string => { try { return /\d+(\.\d+)+/.exec(execFileSync(command, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))?.[0] ?? 'unknown' } catch { return 'not installed' } }
/** What this run stands on. The commit in full, so that a report can only belong to one state of the code. */
async function versions(): Promise<Versions> {
  const db = new pg.Client({ connectionString: process.env['TEST_DATABASE_URL']! }); await db.connect()
  const postgresql = (await db.query('SHOW server_version')).rows[0].server_version as string; await db.end()
  let playwright = 'not installed', chromium = 'not installed'
  if (process.env['SKIP_BROWSER'] !== '1') try { const load = createRequire(import.meta.url); playwright = load('playwright/package.json').version; const b = await load('playwright').chromium.launch(); chromium = b.version(); await b.close() } catch { /* the tests that need it fail by themselves */ }
  return {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), changed: !!execFileSync('git', ['status', '--porcelain', '--', '.', ':!reports'], { encoding: 'utf8' }).trim(),
    package_lock_sha256: createHash('sha256').update(readFileSync('package-lock.json')).digest('hex'), node: process.versions.node, postgresql, playwright, chromium,
    pg_dump: said('pg_dump', '--version'), python: said('python3', '--version'), claude_code: said('claude', '--version'), codex: said('codex', '--version'), os: `${process.platform}-${process.arch}`,
  }
}

async function runTests(mine: string[], shard: Part['shard']): Promise<Part> {
  process.env['TEST_DATABASE_URL'] ??= execFileSync('bash', ['scripts/pg-local.sh', 'start'], { encoding: 'utf8' }).trim()
  const part: Part = { shard, files: mine, at: '', versions: await versions(), tests: [], crashed: [], failures: [], skipped: [] }
  // The pages open in six browser windows at a time and have a limit of their own, so nothing else runs beside them.
  const alone = mine.filter((f) => f.endsWith('site.test.ts')), rest = mine.filter((f) => !alone.includes(f))
  for (const group of [alone, rest]) if (group.length) for await (const e of run({ files: group, concurrency: Number(args.jobs), timeout: 180_000 })) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue
    const d = e.data as { name: string; file?: string; skip?: unknown; todo?: unknown; details?: { type?: string; error?: unknown } }
    const whole = mine.find((f) => d.name.endsWith(f))
    if (d.details?.type === 'suite' || whole) {
      if (e.type === 'test:fail') { part.failures.push(d.name); if (whole) part.crashed.push({ ok: false, file: whole, name: `${whole} failed as a whole`, error: why(d.details?.error) }) }
      continue
    }
    const skipped = d.skip !== undefined || d.todo !== undefined, ok = e.type === 'test:pass' && !skipped, file = (d.file ?? '').replace(`${process.cwd()}/`, '')
    if (skipped) part.skipped.push(`${file}: ${d.name} | ${typeof d.skip === 'string' && d.skip ? d.skip : 'no reason given'}`)
    else if (!ok) part.failures.push(`${file}: ${d.name} | ${why(d.details?.error)}`)
    part.tests.push({ ok, file, name: d.name, ...(ok ? {} : { error: skipped ? 'skipped' : why(d.details?.error) }) })
  }
  return { ...part, at: new Date().toISOString() }
}
const tell = (p: Pick<Part, 'failures' | 'skipped'>) => { for (const f of p.failures) console.error(`  ${f}`); for (const f of p.skipped) console.error(`  skipped: ${f}`) }

if (args.shard) {
  const [i, of] = args.shard.split('/').map(Number) as [number, number], part = await runTests(shardOf(files.map((file) => ({ file, size: statSync(file).size })), i, of), { i, of })
  mkdirSync(out!, { recursive: true }); writeFileSync(join(out!, `part-${i}-of-${of}.json`), JSON.stringify(part, null, 1) + '\n')
  console.log(`part ${args.shard}: ${part.files.length} files, ${part.tests.length} tests, ${part.failures.length} failed, ${part.skipped.length} skipped`); tell(part)
  process.exit(part.failures.length ? 1 : 0)
}

const all = parts ? merged(readdirSync(parts).filter((f) => /^part-\d+-of-\d+\.json$/.test(f)).map((f) => JSON.parse(text(join(parts, f)))), files) : await runTests(files, { i: 1, of: 1 })
const { at, failures, skipped, versions: v } = all, seen = outcomes(Object.fromEntries(files.map((f) => [f, text(f)])), all.tests, all.crashed)
const cell = (s: string) => /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
// The files in the repository name the short commit, as they always did; a report kept outside names it in full.
const kept = out ?? parts, environment = `${kept && process.env['GITHUB_ACTIONS'] ? 'GitHub runner' : 'local'} synthetic; node ${v.node}; PostgreSQL ${v.postgresql}; commit ${kept ? v.commit : execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()}${v.changed ? '+local' : ''}`
const rows = plan.map(({ id, stage }) => {
  const t = seen.get(id) ?? []
  if (blocked[id] && !t.some((x) => !x.ok)) return [id, stage, 'BLOCKED', '', environment, t.length ? `${at} partial: ${[...new Set(t.map((x) => x.file))].join(' ')}` : at, blocked[id]!]
  if (!t.length) return [id, stage, 'NOT_RUN', '', '', at, 'no test covers the whole expectation']
  const ran = [...new Set(t.map((x) => x.file))]
  return [id, stage, t.every((x) => x.ok) ? 'PASS' : 'FAIL', `node --test ${ran.join(' ')}`, environment, `${at} ${t.length} test(s)`, t.every((x) => x.ok) ? '' : t.filter((x) => !x.ok).map((x) => (x.error ? `${x.name}: ${x.error}` : x.name)).join(' | ')]
})
const unknown = [...seen.keys()].filter((id) => !plan.some((p) => p.id === id))
if (unknown.length) failures.push(`unknown case ids: ${unknown.join(' ')}`)
const body = rows.map((r) => r.map(cell).join(',')).join('\n') + '\n', head = 'id,stage,status,command,environment,evidence,reason\n', count = (s: string) => rows.filter((r) => r[2] === s).length
if (kept) {
  mkdirSync(kept, { recursive: true }); writeFileSync(join(kept, 'acceptance.csv'), head + body); writeFileSync(join(kept, 'evidence-levels.csv'), levelsCsv(current()))
  writeFileSync(join(kept, 'run.json'), JSON.stringify({ at, ...v, run: process.env['GITHUB_RUN_ID'] ?? null, tests: all.tests.length, passed: all.tests.filter((t) => t.ok).length, failed: failures, skipped, cases: Object.fromEntries(['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN'].map((s) => [s, count(s)])), blocked, note: 'PASS means that programs with made-up people passed. How far each case is proven with real people is in evidence-levels.csv.' }, null, 2) + '\n')
} else {
  if (!existsSync('reports/acceptance.csv')) writeFileSync('reports/acceptance.csv', text('reference/acceptance/plan.csv').trimEnd() + '\n')
  appendFileSync('reports/acceptance.csv', body); writeFileSync('reports/acceptance-latest.csv', head + body)
}
console.log(`${all.tests.length} tests, ${failures.length + skipped.length} not passed; cases: PASS ${count('PASS')}, FAIL ${count('FAIL')}, BLOCKED ${count('BLOCKED')}, NOT_RUN ${count('NOT_RUN')}`); tell(all)
// A skipped test is never a pass: a case that needs it is FAIL. Where the report is only kept, a skip that no case needs is listed, with its reason.
process.exit(failures.length || count('FAIL') || (!kept && skipped.length) ? 1 : 0)
