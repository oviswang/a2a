import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { decide, estimate, runMatrix, type Safeguards } from '#domain/evaluation/policy.ts'
import { compare, summarize, type PlanView, type RunRow } from '#domain/evaluation/summary.ts'

const reference = fileURLToPath(new URL('../../reference/acceptance', import.meta.url))
const python = (code: string): any => JSON.parse(execFileSync('python3', ['-B', '-c', `import sys,json,itertools\nsys.path.insert(0,${JSON.stringify(reference)})\nfrom check_v9 import policy,matrix\n${code}`], { encoding: 'utf8' }))

test('decide() agrees with the reference policy for every combination of flags', () => {
  const expected = python(`print(json.dumps([[list(f),u,policy(known=f[0],hard_pass=f[1],independent=f[2],approved=f[3],adequate=f[4],noninferior=f[5],rights=f[6],unspent=u)] for f in itertools.product([True,False],repeat=7) for u in (-1,0,1,5)]))`) as [boolean[], number, string][]
  assert.equal(expected.length, 512)
  for (const [f, unspent, want] of expected) {
    const s: Safeguards = { known: f[0]!, hardPass: f[1]!, independent: f[2]!, approved: f[3]!, adequate: f[4]!, noninferior: f[5]!, rights: f[6]!, unspent }
    assert.equal(decide(s), want, JSON.stringify(s))
  }
})

test('the planned run matrix matches the reference: 72 runs for 3 tasks, 120 for 5', () => {
  for (const n of [3, 5]) {
    const mine = runMatrix(['env1', 'env2'], Array.from({ length: n }, (_, i) => String(i)), ['M0', 'M1', 'M2', 'M3'], 3)
    const theirs = python(`print(json.dumps(matrix(${n})))`) as [string, number, string, number][]
    assert.equal(mine.length, n === 3 ? 72 : 120)
    assert.deepEqual(new Set(mine.map((s) => `${s.env}/${s.task}/${s.arm}/${s.repeat - 1}`)), new Set(theirs.map((t) => t.join('/'))))
  }
})

const plan = (tasks: number, repeats = 1): PlanView => ({ env_ids: ['e'], arms: ['M2', 'M3'], tasks: Array.from({ length: tasks }, (_, i) => `t${i}`), repeats, minBenefit: 2, margin: 1, minSaving: 0.1 })
const run = (task: string, arm: string, x: Partial<RunRow> = {}): RunRow => ({ run_id: `${task}-${arm}-${x.repeat ?? 1}-${x.attempt ?? 1}`, env_id: 'e', task, arm, repeat: 1, attempt: 1, state: 'recorded', passed: true, hard_failure: false, quality: 80, minutes: 10, cost_minor: 100, contaminated: null, observed_fingerprint: null, ...x })

test('repeats never add independent units, and too few units stay inconclusive', () => {
  const p = plan(2, 5), rows = p.tasks.flatMap((t) => ['M2', 'M3'].flatMap((a) => Array.from({ length: 5 }, (_, i) => run(t, a, { repeat: i + 1, quality: a === 'M3' ? 95 : 80 }))))
  const d = compare(p, rows, 'e', 'M3', 'M2')
  assert.equal(d.paired_units, 2); assert.equal(d.quality.n, 2); assert.equal(d.quality.mean, 15)
  assert.equal(d.quality.finding, 'inconclusive'); assert.ok(d.reasons.includes('too_few_units'))
})

test('directions: more quality is better, less cost and time is better', () => {
  const p = plan(5), rows = p.tasks.flatMap((t) => [run(t, 'M2'), run(t, 'M3', { quality: 90, minutes: 5, cost_minor: 200 })])
  const d = compare(p, rows, 'e', 'M3', 'M2')
  assert.equal(d.quality.finding, 'better'); assert.equal(d.minutes.finding, 'better'); assert.equal(d.cost_minor.finding, 'worse')
  assert.equal(d.minutes.relative, -0.5); assert.equal(d.cost_minor.relative, 1)
})

test('an interval that crosses the registered threshold is reported as inconclusive', () => {
  const p = plan(5), gains = [12, -9, 8, -4, 9], rows = p.tasks.flatMap((t, i) => [run(t, 'M2'), run(t, 'M3', { quality: 80 + gains[i]! })])
  const d = compare(p, rows, 'e', 'M3', 'M2')
  assert.ok(d.quality.mean! > p.minBenefit); assert.equal(d.quality.finding, 'inconclusive'); assert.equal(d.quality.noninferior, false)
})

test('unknown cost stays unknown, a zero baseline has no relative change, and a retry cannot replace the first result', () => {
  const p = plan(5), rows = p.tasks.flatMap((t) => [run(t, 'M2', { cost_minor: 0 }), run(t, 'M3')])
  assert.equal(compare(p, rows, 'e', 'M3', 'M2').cost_minor.relative, null)
  rows.push(run('t0', 'M3', { attempt: 2, quality: 100, cost_minor: 50 }))
  let arm = summarize(p, rows)[0]!.arms[1]!
  assert.equal(arm.quality_mean, 80); assert.equal(arm.cost_minor, 550)
  rows.push(run('t1', 'M3', { attempt: 2, passed: null, quality: null, state: 'cost_unknown', cost_minor: null }))
  arm = summarize(p, rows)[0]!.arms[1]!
  assert.equal(arm.cost_minor, null); assert.equal(arm.known_cost_minor, 550); assert.equal(arm.no_result, 1)
  assert.equal(compare(p, rows, 'e', 'M3', 'M2').cost_minor.finding, 'inconclusive')
})

test('one task alone has no interval', () => assert.deepEqual(estimate([3]), { n: 1, mean: 3, low: null, high: null }))
