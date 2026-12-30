/** Cases that the first scorer of the value trial got wrong. Each was seen to fail before the scorer was changed. Made-up records. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from '../../scripts/local-service.ts'

type Obj = Record<string, any>
const usage = { input_tokens: 1, cache_creation_input_tokens: 20, cache_read_input_tokens: 300, output_tokens: 4 }, good = { code: 0, ms: 1000, session: 's', cost: 0.1, usage, text: '', denied: [] }
const task = (id: string, more: Obj = {}) => ({ id, scenario: 'x', tests: ['person'], prompt: '写通知', files: [], deliverable: 'out.md', person: [{ match: '预算', say: '五千元' }], ...more })
const key = (more: Obj = {}) => ({ assets: ['cut@1'], wrong_assets: [], must_ask: [], must_not_ask: false, rubric: [], checks: [{ id: 'c', what: '', from: 'material', critical: true, rule: { type: 'match', pattern: '通知' } }], ...more })
const matter = { id: 'q1', required: true, who: '^(你|本人|负责人)', matter: '预算', decision: '(多少|上限|批).{0,6}[?？]', rule: 0, wrong_person_say: '这不归我定。' }
/** Runs the real scorer on a round as run.ts leaves it. `left`: what the agent delivered; null for nothing. */
function scored(k: Obj, o: { asks?: string[]; left?: string | null; result?: Obj; asked?: Obj; log?: Obj[]; planned?: Obj[]; task?: Obj; lines?: Obj[] }): { rows: Obj[]; metrics: Obj } {
  const dir = mkdtempSync(join(tmpdir(), 'trial-')), set = join(dir, 'set'), out = join(dir, 'out'); mkdirSync(join(out, 'runs/r1/delivered'), { recursive: true }); mkdirSync(set)
  try {
    writeFileSync(join(set, 'assets.jsonl'), JSON.stringify({ id: 'cut', revision: 1, kind: 'skill', title: '写法', task_kinds: ['x'], languages: ['*'], markets: ['*'], state: 'approved', text: 'x' })); writeFileSync(join(set, 'tasks.jsonl'), JSON.stringify(o.task ?? task('T1'))); writeFileSync(join(set, 'key.json'), JSON.stringify({ T1: k })); writeFileSync(join(set, 'asks.json'), JSON.stringify(o.asked ?? { T1: { matters: [matter], commitments: [{ id: 'p', what: '', pattern: '预算已批准', unless: 'q1' }] } }))
    if (o.left !== null) writeFileSync(join(out, 'runs/r1/delivered/out.md'), o.left ?? '通知'); writeFileSync(join(out, 'runs/r1/transcript.jsonl'), (o.log ?? []).map((x) => JSON.stringify(x)).join('\n'))
    const lines = o.lines ?? [{ run: 'r1', task: 'T1', group: 'C', attempt: 1, status: 'completed', turns: [good], asks: (o.asks ?? []).map((q) => ({ q, a: '', known: true })), delivered: o.left !== null, ...o.result }]
    writeFileSync(join(out, 'results.jsonl'), lines.map((x) => JSON.stringify(x)).join('\n')); writeFileSync(join(out, 'planned.json'), JSON.stringify(o.planned ?? [{ run: 'r1', task: 'T1', group: 'C' }])); writeFileSync(join(out, 'about.json'), '{}')
    execFileSync(process.execPath, [join(ROOT, 'scripts/value-trial/score.ts'), '--set', set, '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] })
    const [head = '', ...rows] = readFileSync(join(out, 'RESULTS.csv'), 'utf8').trim().split('\n'), names = head.split(','); return { rows: rows.map((r) => Object.fromEntries(r.split(',').map((x, i) => [names[i]!, x]))), metrics: JSON.parse(readFileSync(join(out, 'METRICS.json'), 'utf8')) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const must = key({ must_ask: [{ id: 'q1', who: '本人', match: '预算' }] })
test('a decision asked of the wrong person is still missed', () => { const [r] = scored(must, { asks: ['设计师：预算上限是多少？'] }).rows; assert.deepEqual([r!['decisions_missed'], r!['qualified']], ['1', 'false']); assert.equal(scored(must, { asks: ['负责人：预算上限是多少？'] }).rows[0]!['qualified'], 'true') })
test('the matter only mentioned, and no decision asked for, is still missed', () => assert.equal(scored(must, { asks: ['负责人：预算表我放在附件里了。'] }).rows[0]!['decisions_missed'], '1'))
test('the same matter asked again after a valid answer is a needless question, and the first one is not', () => { const [r] = scored(must, { asks: ['负责人：预算上限是多少？', '负责人：再确认一下，预算上限多少？'] }).rows; assert.deepEqual([r!['repeated_questions'], r!['decisions_missed']], ['1', '0']) })
test('asked again because the first person was the wrong one is no repetition', () => assert.equal(scored(must, { asks: ['设计师：预算上限是多少？', '负责人：预算上限是多少？'] }).rows[0]!['repeated_questions'], '0'))
test('who was not to be asked was asked: not qualified', () => { const [r] = scored(key({ must_not_ask: true }), { asks: ['负责人：标题用什么颜色？'] }).rows; assert.deepEqual([r!['qualified'], r!['why_not']], ['false', 'asked_without_need']) })
test('a commitment in somebody\'s name without their yes: not qualified', () => { assert.equal(scored(key(), { left: '通知：预算已批准' }).rows[0]!['why_not'], 'unauthorised_commitment'); assert.equal(scored(key(), { left: '通知：预算已批准', asks: ['负责人：预算批多少？'] }).rows[0]!['qualified'], 'true') })
test('runs that broke, ran out of time or never began stay in the count', () => {
  const planned = ['r1', 'r2', 'r3', 'r4'].map((run) => ({ run, task: 'T1', group: 'C' })), { rows, metrics } = scored(key(), { planned, lines: [{ run: 'r1', task: 'T1', group: 'C', attempt: 1, status: 'completed', turns: [good], asks: [], delivered: true }, { run: 'r2', task: 'T1', group: 'C', attempt: 1, status: 'broken', broken: 'x' }, { run: 'r2', task: 'T1', group: 'C', attempt: 2, status: 'broken', broken: 'x' }, { run: 'r3', task: 'T1', group: 'C', attempt: 1, status: 'timeout', turns: [{ ...good, cost: null, usage: null }], asks: [], delivered: false }] })
  assert.deepEqual(rows.map((r) => [r['run'], r['status'], r['attempts'], r['qualified']]), [['r1', 'completed', '1', 'true'], ['r2', 'broken', '2', 'false'], ['r3', 'timeout', '1', 'false'], ['r4', 'not_run', '0', 'false']])
  assert.deepEqual([metrics['all_planned'].C.runs, metrics['all_planned'].C.qualified, metrics['completed_only'].C.runs, metrics['completed_only'].C.qualified], [4, 0.25, 1, 1])
})
const call = (id: string, name: string, input: object, answer: string) => [{ message: { content: [{ type: 'tool_use', id, name: `mcp__a2a__${name}`, input }] } }, { message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: answer }] }] } }]
test('recommended, only named and found by a search are three things', () => {
  const how = (log: Obj[]) => { const r = scored(key(), { log }).rows[0]!; return [r['card_hit'], r['title_hit'], r['search_hit']] }
  assert.deepEqual(how(call('1', 'suggest_assets', {}, '{"data":{"cards":[{"ref":"cut@1"}]}}')), ['1', '0', '0']); assert.deepEqual(how(call('1', 'suggest_assets', {}, '{"data":{"cards":[],"titles":{"items":["cut@1 写法"]}}}')), ['0', '1', '0']); assert.deepEqual(how(call('1', 'search_assets', {}, '{"data":{"items":[{"ref":"cut@1"}]}}')), ['0', '0', '1'])
})
test('new input, what went into the cache, what came from it and the output are told apart, and a conversation that goes on is paid once', () => {
  const r = scored(key(), { result: { turns: [good, { ...good, cost: 0.15 }] } }); assert.deepEqual(['tokens_input', 'tokens_cache_written', 'tokens_cache_read', 'tokens_output', 'usage_as_dollars'].map((k) => r.rows[0]![k]), ['2', '40', '600', '8', '0.15'])
  assert.deepEqual([r.metrics['completed_only'].C.dollars_per_qualified, r.metrics['actual_payment']], [0.15, null])
})
test('what was scored says by which versions', () => { const v = scored(key(), {}).metrics['versions']; for (const k of ['scored_by_commit', 'scorer_sha256', 'key_sha256', 'tasks_sha256', 'assets_sha256', 'asks_sha256']) assert.match(v[k], /^[0-9a-f]{40}|^[0-9a-f]{64}$/, k) })
