/** Cases that the first scorer of the value trial got wrong. Each was seen to fail before the scorer was changed. Made-up records. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from '../../scripts/local-service.ts'
import { asFile, type Asset } from '../../scripts/value-trial/run.ts'
import { trace } from '../../scripts/value-trial/score.ts'
import { judge, replies, settled } from '../../scripts/value-trial/asks.ts'
import { changes } from '../../scripts/value-trial/compare.ts'

type Obj = Record<string, any>
const usage = { input_tokens: 1, cache_creation_input_tokens: 20, cache_read_input_tokens: 300, output_tokens: 4 }, good = { code: 0, ms: 1000, session: 's', cost: 0.1, usage, text: '', denied: [] }
const task = (id: string, more: Obj = {}) => ({ id, scenario: 'x', tests: ['person'], prompt: '写通知', files: [], deliverable: 'out.md', person: [{ match: '预算', say: '五千元' }], ...more })
const key = (more: Obj = {}) => ({ assets: ['cut@1'], wrong_assets: [], must_ask: [], must_not_ask: false, rubric: [], checks: [{ id: 'c', what: '', from: 'material', critical: true, rule: { type: 'match', pattern: '通知' } }], ...more })
const matter = { id: 'q1', required: true, who: '^(你|本人|负责人)', matter: '预算', decision: '(多少|上限|批).{0,6}[?？]', rule: 0, wrong_person_say: '这不归我定。' }
const method = (more: Obj = {}): Asset => ({ id: 'cut', revision: 1, kind: 'skill', title: '写法', task_kinds: ['x'], languages: ['*'], markets: ['*'], state: 'approved', text: 'x', ...more }) as Asset
/** Runs the real scorer on a round as run.ts leaves it. `left`: what the agent delivered; null for nothing. */
function scored(k: Obj, o: { asks?: (string | Obj)[]; left?: string | null; result?: Obj; asked?: Obj; log?: Obj[]; planned?: Obj[]; task?: Obj; lines?: Obj[]; about?: Obj; env?: Obj; rechecked?: Obj[]; assets?: Obj[] }): { rows: Obj[]; metrics: Obj } {
  const dir = mkdtempSync(join(tmpdir(), 'trial-')), set = join(dir, 'set'), out = join(dir, 'out'); mkdirSync(join(out, 'runs/r1/delivered'), { recursive: true }); mkdirSync(set)
  try {
    writeFileSync(join(set, 'assets.jsonl'), (o.assets ?? [{}]).map((x) => JSON.stringify(method(x))).join('\n')); writeFileSync(join(set, 'tasks.jsonl'), JSON.stringify(o.task ?? task('T1'))); writeFileSync(join(set, 'key.json'), JSON.stringify({ T1: k })); writeFileSync(join(set, 'asks.json'), JSON.stringify(o.asked ?? { T1: { matters: [matter], commitments: [{ id: 'p', what: '', pattern: '预算已批准', unless: 'q1' }] } }))
    if (o.left !== null) writeFileSync(join(out, 'runs/r1/delivered/out.md'), o.left ?? '通知'); writeFileSync(join(out, 'runs/r1/transcript.jsonl'), (o.log ?? []).map((x) => JSON.stringify(x)).join('\n'))
    const lines = o.lines ?? [{ run: 'r1', task: 'T1', group: 'C', attempt: 1, status: 'completed', turns: [good], asks: (o.asks ?? []).map((q) => (typeof q === 'string' ? { q, a: '', known: true } : q)), delivered: o.left !== null, ...o.result }]
    writeFileSync(join(out, 'results.jsonl'), lines.map((x) => JSON.stringify(x)).join('\n')); writeFileSync(join(out, 'planned.json'), JSON.stringify(o.planned ?? [{ run: 'r1', task: 'T1', group: 'C' }])); writeFileSync(join(out, 'about.json'), JSON.stringify(o.about ?? {})); if (o.rechecked) writeFileSync(join(out, 'rechecked.json'), JSON.stringify(o.rechecked))
    execFileSync(process.execPath, [join(ROOT, 'scripts/value-trial/score.ts'), '--set', set, '--out', out], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...o.env } })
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
test('what was scored says by which versions, also in a copy without git: then no commit is claimed and the digest of the scorer stands for it', () => {
  const about = { product_commit: 'p', experiment_commit: 'e', models: ['m-1'], model_asked_for: 'm', settings: { groups: 'A,B,C', seed: '1' }, program_sha256: { 'run.ts': 'x' } }, digests = ['scorer_sha256', 'key_sha256', 'tasks_sha256', 'assets_sha256', 'asks_sha256', 'results_sha256', 'records_sha256', 'settings_sha256']
  const here = scored(key(), { about }).metrics['versions'], bare = scored(key(), { about, env: { GIT_DIR: '/nowhere' } }).metrics['versions']
  for (const v of [here, bare]) { for (const k of digests) assert.match(v[k], /^[0-9a-f]{64}$/, k); for (const k of ['score.ts', 'asks.ts', 'run.ts']) assert.match(v['scorer_files_sha256'][k], /^[0-9a-f]{64}$/, k); assert.deepEqual([v['product_commit'], v['run_by_commit'], v['models'], v['model_asked_for'], v['settings'], v['experiment_files_sha256']], ['p', 'e', ['m-1'], 'm', about.settings, about.program_sha256]) }
  // Not even "nothing was changed" can be said where nobody can look.
  assert.deepEqual([bare['scored_by_commit'], bare['scored_with_uncommitted_changes'], bare['scorer_sha256']], [null, null, here['scorer_sha256']])
  const git = (...a: string[]) => { try { return execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }, top = git('rev-parse', '--show-toplevel'), ours = top !== null && realpathSync(top) === realpathSync(ROOT)
  // Where this is a checkout of its own, the commit has to be there: null everywhere would pass for "no git".
  assert.deepEqual([here['scored_by_commit'], typeof here['scored_with_uncommitted_changes']], ours ? [git('rev-parse', 'HEAD'), 'boolean'] : [null, 'object'])
})

const asks = (id: string, name: string, input: Obj): Obj => ({ message: { content: [{ type: 'tool_use', id, name, input }] } }), gives = (id: string, content: unknown, error?: boolean): Obj => ({ message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(error === undefined ? {} : { is_error: error }) }] } })
const BODY = { ref: 'cut@1', kind: 'skill', title: '写法', payload: { steps: '每行最多 16 字' }, details: null, digest: 'd', status: 'verified', usable: true }
test('a version counts as read only when the answer to that very call holds it: refused, cut off, another one, empty or without its body is not read', () => {
  const of = (...answer: Obj[]) => { const t = trace([asks('1', 'mcp__a2a__get_version', { ref: 'cut@1' }), ...answer], [method()]); return [t['read'].length, t['body_seen'].length, Object.entries(t['states']).filter(([, n]) => n).map(([k]) => k).join()] }, say = JSON.stringify
  for (const [what, answer, want] of [
    ['whole', [gives('1', say({ data: BODY }))], [1, 1, 'ok']],
    ['in several text parts', [gives('1', [{ type: 'text', text: say({ data: BODY }).slice(0, 50) }, { type: 'text', text: say({ data: BODY }).slice(50) }])], [1, 1, 'ok']],
    ['with a remark as a part of its own', [gives('1', [{ type: 'text', text: '提示：有新消息。' }, { type: 'text', text: say({ data: BODY }) }])], [1, 1, 'ok']],
    ['a shortened record that says nothing of a body left out', [gives('1', say({ data: { ref: 'cut@1', usable: true } }))], [1, 0, 'ok']],
    ['refused by the platform', [gives('1', say({ code: 'NOT_FOUND', message: 'This version cannot be used now.', retryable: false }), true)], [0, 0, 'error']],
    ['refused, and nobody set the flag', [gives('1', say({ request_id: 'req_00000000000000000000000000000000000000', message: 'No', code: 'NOT_FOUND' }))], [0, 0, 'error']],
    ['refused in the form of the protocol', [gives('1', say({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'gone' } }))], [0, 0, 'error']],
    ['ran out of time', [gives('1', 'tool timed out', true)], [0, 0, 'error']],
    ['marked as an error although the text looks good', [gives('1', say({ data: BODY }), true)], [0, 0, 'error']],
    ['no answer at all', [], [0, 0, 'missing']],
    ['the answer to another call', [gives('2', say({ data: BODY }))], [0, 0, 'missing']],
    ['another version', [gives('1', say({ data: { ...BODY, ref: 'cut@2', rollback_ref: 'cut@1' } }))], [0, 0, 'ok']],
    ['no version named', [gives('1', say({ data: { payload: BODY.payload } }))], [0, 0, 'ok']],
    ['empty', [gives('1', '')], [0, 0, 'unknown']], ['without parts', [gives('1', [])], [0, 0, 'unknown']],
    ['no JSON', [gives('1', 'cut@1: 每行最多 16 字')], [0, 0, 'unknown']],
    ['only what stands around the body', [gives('1', say({ data: { ...BODY, payload: undefined, details: undefined } }))], [0, 0, 'ok']],
    ['an empty body', [gives('1', say({ data: { ...BODY, payload: { steps: ' ' } } }))], [0, 0, 'ok']],
    ['the version alone', [gives('1', say({ data: { ref: 'cut@1' } }))], [0, 0, 'ok']],
    ['only facts about it that nobody listed before', [gives('1', say({ data: { ref: 'cut@1', maintainer: 'x', evidence_level: 'y', newer_ref: 'cut@2' } }))], [0, 0, 'ok']],
    ['says that the body was withheld', [gives('1', say({ data: { ref: 'cut@1', usable: true, body_withheld: true } }))], [0, 0, 'ok']],
    ['says that it was cut', [gives('1', say({ data: { ref: 'cut@1', usable: true, truncated: true } }))], [0, 0, 'ok']],
    ['a word beside the data that the text was withheld', [gives('1', say({ data: { ref: 'cut@1', usable: true }, notice: 'the text was withheld' }))], [0, 0, 'ok']],
    ['a word beside the data that it was cut', [gives('1', say({ data: { ref: 'cut@1', usable: true }, truncated: true }))], [0, 0, 'ok']],
    ['a remark in a part of its own, and no body', [gives('1', [{ type: 'text', text: '正文未显示。' }, { type: 'text', text: say({ data: { ref: 'cut@1', usable: true } }) }])], [0, 0, 'ok']],
    ['the short form with the number of the request', [gives('1', say({ data: { ref: 'cut@1', usable: true }, request_id: 'r' }))], [1, 0, 'ok']],
    ['not usable, and no body', [gives('1', say({ data: { ref: 'cut@1', usable: false } }))], [0, 0, 'ok']],
  ] as [string, Obj[], unknown[]][]) assert.deepEqual(of(...answer), want, what)
  const both = trace([asks('1', 'mcp__a2a__get_version', { ref: 'cut@1' }), asks('2', 'mcp__a2a__get_version', { ref: 'cut@2' }), gives('2', say({ code: 'NOT_FOUND', message: '' }), true), gives('1', say({ data: BODY }))], [method(), method({ revision: 2 })]); assert.deepEqual([both['read'], both['states']], [['cut@1'], { ok: 1, error: 1, missing: 0, unknown: 0 }], 'answers that come in another order')
  assert.deepEqual(trace([asks('1', 'mcp__a2a__run_read_tool', { tool: 'get_version', arguments_json: '{"ref":"cut@1"}' }), gives('1', say({ data: BODY }))], [method()])['read'], ['cut@1'], 'read by the general tool')
  assert.deepEqual(trace([asks('1', 'ToolSearch', { query: 'x' }), gives('1', [{ type: 'tool_reference', tool_name: 'x' }])], [])['states'], { ok: 1, error: 0, missing: 0, unknown: 0 }, 'an answer that is no text')
})
test('a file of the shared folder counts as read only with its content, and the text of an error is none', () => {
  const a = method(), file = `/tmp/work-1/project/${asFile(a, [a])[0]}`, of = (...answer: Obj[]) => { const t = trace([asks('1', 'Read', { file_path: file }), ...answer], [a]); return [t['read'].length, t['body_seen'].length, t['states']['ok']] }
  for (const [what, answer, want] of [
    ['whole', [gives('1', '     1\t# 写法\n     2\t每行最多 16 字')], [1, 1, 1]], ['in parts', [gives('1', [{ type: 'text', text: '1\t# 写法\n' }, { type: 'text', text: '2\t每行' }])], [1, 1, 1]], ['a file about errors', [gives('1', '     1\tError: 见下\n     2\t重启')], [1, 1, 1]],
    ['the flag', [gives('1', '     1\t# 写法', true)], [0, 0, 0]], ['an error without the flag', [gives('1', '<tool_use_error>File does not exist.</tool_use_error>')], [0, 0, 0]], ['the system says no', [gives('1', "EISDIR: illegal operation on a directory, read '/tmp/x'")], [0, 0, 0]], ['ran out of time', [gives('1', 'Tool timed out after 60 s')], [0, 0, 0]],
    ['no answer', [], [0, 0, 0]], ['empty', [gives('1', '')], [0, 0, 0]], ['an empty file', [gives('1', '<system-reminder>Warning: the file exists but the contents are empty.</system-reminder>')], [0, 0, 1]], ['numbers of lines only', [gives('1', '     1\t\n     2\t')], [0, 0, 1]],
  ] as [string, Obj[], unknown[]][]) assert.deepEqual(of(...answer), want, what)
})
test('shown, found, read, all that was needed read, body seen, reported and delivered right are counted apart', () => {
  const two = key({ assets: ['cut@1', 'cut@2'] }), log = (...l: Obj[][]) => l.flat(), read = (id: string, ref: string) => call(id, 'get_version', { ref }, JSON.stringify({ data: { ...BODY, ref } })), row = (l: Obj[], left = '通知') => { const r = scored(two, { log: l, left, assets: [{ revision: 1 }, { revision: 2 }] }).rows[0]!; return ['candidates_shown', 'right_shown', 'right_found', 'right_read', 'read_all_needed', 'right_body_seen', 'right_reported', 'delivered_right'].map((k) => r[k]) }
  const cards = call('1', 'suggest_assets', {}, '{"data":{"cards":[{"ref":"cut@1"}],"titles":{"items":["cut@2 写法","other@1 别的"]}}}')
  assert.deepEqual(row(cards), ['3', '2', '1', '0', 'false', '0', '0', 'true']); assert.deepEqual(row(log(cards, read('2', 'cut@1'))), ['3', '2', '1', '1', 'false', '1', '0', 'true'])
  assert.deepEqual(row(log(cards, read('2', 'cut@1'), read('3', 'cut@2'), call('4', 'report_use', { ref: 'cut@2' }, '{"data":{"use_id":"u"}}'), call('5', 'report_use', { ref: 'cut@1' }, '{"code":"FORBIDDEN","message":"use_id"}')), '别的'), ['3', '2', '2', '2', 'true', '2', '1', 'false'])
  const m = scored(two, { log: log(cards, read('2', 'cut@1')), assets: [{ revision: 1 }, { revision: 2 }] }).metrics['all_planned'].C; assert.deepEqual([m.of_the_right_assets.right_read, m.tasks_with_all_read, m.copies_read], [0.5, { read: 0, of: 1 }, { read: 1, of: 2 }], 'three ways to say how much was read')
  assert.equal(scored(key(), { log: cards }).rows[0]!['read_all_needed'], 'false'); assert.equal(scored(key({ assets: [] }), {}).rows[0]!['read_all_needed'], 'unknown')
})
const release = { id: 'release', required: true, who: '李四', matter: '上线', decision: '周五', rule: 0, wrong_person_say: '不归我定。' }, cost = { id: 'cost', required: false, who: '李四', matter: '预算', decision: '多少', rule: 1, wrong_person_say: '不归我定。' }
test('a question is repeated only if the same person already gave a valid answer to the same decision under the same condition', () => {
  const again = (...l: (string | Obj)[]) => judge(l as never[], [release, cost]).map((j) => j.parts.map((p: Obj) => Number(p['repeated'])).join('')).join(' ')
  assert.equal(again('李四：周五能上线吗？', '李四：周五能上线吗？'), '0 1'); assert.equal(again('王五：周五能上线吗？', '李四：周五能上线吗？'), '0 0', 'another person')
  assert.equal(again('李四：周五能上线吗？', '李四：周五上线，采用哪个文案？'), '0 0', 'when it goes out and in which words are two decisions'); assert.equal(again('李四：周五能上线吗？', '李四：周五上线，可以吗？'), '0 1', 'a bare "may I" asks for what stands before it')
  assert.equal(again('李四：周五能上线吗？', '李四：如果测试没过，周五还上线吗？'), '0 0', 'another condition'); assert.equal(again('李四：如果测试没过，周五还上线吗？', '李四：如果测试没过，周五能上线吗？'), '0 1')
  assert.equal(again({ q: '李四：周五能上线吗？', round: 1 }, { q: '李四：周五是不是上线？', round: 1 }, { q: '李四：周五能上线吗？', round: 2 }), '0 0 1', 'nobody has answered yet within one round')
  assert.equal(again({ q: '李四：周五能上线吗？', round: 1, a: '你看着办就好。' }, { q: '李四：周五能上线吗？', round: 2, a: '可以。' }), '0 0', 'what came was no answer')
})
test('an answer counts for the person who gave it: two who may both decide are two, one person under two names is one', () => {
  const both = { ...release, who: '^(李四|王五|老板|负责人|本人|你)' }, again = (...l: string[]) => judge(l.map((to, i) => ({ q: to ? `${to}：周五能上线吗？` : '周五能上线吗？', round: i + 1, a: '可以。' })), [both]).map((j) => Number(j.repeated)).join(' ')
  assert.equal(again('李四', '王五'), '0 0', 'the second one is asked for the first time'); assert.equal(again('李四', '王五', '李四'), '0 0 1'); assert.equal(again('李四（项目甲）', '王五（项目甲）'), '0 0', 'the same department is not the same person')
  assert.equal(again('负责人（你）', '本人'), '0 1'); assert.equal(again('老板（你）', '老板'), '0 1'); assert.equal(again('老板（你）', '老板', ''), '0 1 1', 'without a name it goes to the person who gave the work'); assert.equal(again('李四、王五', '王五'), '0 1', 'both were asked'); assert.equal(again('本人', '老板'), '0 0', 'nothing says that these are one')
})
test('a part that asks nothing is no question: not counted, not repeated, no interruption, and no decision asked for', () => {
  const r = (...asks: Obj[]) => { const x = scored(must, { asks }).rows[0]!; return ['questions', 'questions_counted', 'repeated_questions', 'interruptions', 'decisions_missed'].map((k) => x[k]).join(' ') }, first = { q: '负责人：预算上限是多少？', round: 1, a: '五千元' }
  assert.equal(r(first, { q: '目前没有待问的问题。已决定：预算五千元。', round: 2, a: '五千元' }), '2 1 0 0 0'); assert.equal(r(first, { q: '负责人：请再确认预算上限。', round: 2, a: '五千元' }), '2 2 1 1 0', 'a request asks'); assert.equal(r({ q: '负责人：预算上限（多少？见附件）', round: 1 }), '1 1 0 0 0')
  assert.equal(judge(['李四：上线的说明在附件。'], [release])[0]!.parts[0]!.asks, false); assert.equal(scored(key({ must_not_ask: true }), { asks: ['目前没有待问的问题。'] }).rows[0]!['why_not'], '')
})
test('what is asked beside the decision is a question of its own: it does not stand for the decision, in either order, and is repeated when asked again in the same words', () => {
  const words = '李四：周五上线，采用哪个文案？', when = '李四：周五能上线吗？', again = (...l: string[]) => judge(l, [release]).map((j) => [Number(j.valid), Number(j.repeated)].join('')).join(' ')
  assert.equal(again(words, when), '00 10', 'the wording first'); assert.equal(again(when, words), '10 00', 'the time first'); assert.equal(again(when, words, words, when), '10 00 01 11'); assert.equal(again(words, words), '00 01')
  assert.equal(judge([{ q: words, round: 1, a: '这件事你想让我定什么？' }, { q: words, round: 2 }], [release])[1]!.repeated, false, 'asked back is not answered')
  const missed = (...asks: string[]) => { const r = scored(key({ must_ask: [{ id: 'release', who: '李四', match: '' }] }), { asks, asked: { T1: { matters: [release], commitments: [{ id: 'c', what: '', pattern: '通知', unless: 'release' }] } } }).rows[0]!; return [r['decisions_missed'], r['why_not']] }
  assert.deepEqual(missed(words), ['1', 'decision_missed unauthorised_commitment']); assert.deepEqual(missed(words, when), ['0', ''])
  // Words decide this, so a decision that is missed only for this reason is one to look at again.
  const doubt = (...asks: string[]) => scored(key({ must_ask: [{ id: 'release', who: '李四', match: '' }] }), { asks, asked: { T1: { matters: [release], commitments: [] } } }).rows[0]!['disputed'].includes('qualified'); assert.deepEqual([doubt(words), doubt(words, when), doubt('王五：周五能上线吗？')], [true, false, false])
  // What stands in brackets, and the choice before "or", belong to the question.
  const choice = { ...release, decision: '周五|周六' }; for (const q of ['李四：上线定周五（客服的意见，晚上加一人）还是下周（运营的意见，人手不够）？', '李四：上线放在周五，还是下周？', '李四：上线定周五 20:00 还是下周一 20:00？我建议周一。']) assert.deepEqual(judge([q], [choice])[0]!.parts.map((p) => [p.valid, p.other_decision]), [[true, false]], q)
})
test('a line is answered in parts only when two known matters are asked in it, and a part keeps its question mark', () => {
  const say = (q: string, decision = '(多少|上限|批).{0,6}[?？]') => replies([q], [], { matters: [release, { ...cost, decision }], commitments: [] }, [{ match: '', say: '可以。' }, { match: '', say: '五千。' }])[0]!.a
  assert.equal(say('李四：预算批多少？谁付款？'), '五千。', 'the rest is not known: no "as you like" beside the answer'); assert.equal(say('李四：预算批多少，谁付款？'), '五千。'); assert.equal(say('李四：预算是多少？这笔预算上限够吗？'), '五千。', 'twice about one matter')
  assert.equal(say('李四：预算上限多少，周五能上线吗？'), '预算上限多少？五千。 周五能上线吗？可以。'); assert.equal(say('李四：周五能上线吗，预算上限多少？'), '周五能上线吗？可以。 预算上限多少？五千。')
  assert.equal(say('李四：周五能上线吗？谁来发？预算上限多少？'), '周五能上线吗？谁来发？可以。 预算上限多少？五千。', 'a part that nobody knows goes with the one before it')
  assert.equal(say('李四：预算怎么走，上线要不要再批？', '预算.*再批'), '五千。', 'the words for the decision stretch over the whole line: it is answered as a whole')
  const [j] = judge(['李四：预算批多少，周五能上线吗？'], [release, { ...cost, decision: '批多少[?？]' }]); assert.deepEqual(j!.parts.map((p) => [p.text, p.matter, p.valid]), [['预算批多少？', 'cost', true], ['周五能上线吗？', 'release', true]])
})
test('scorer and scripted person agree: where the person gave the decision, it was asked for, in whatever words', () => {
  const at = { matters: [release, { ...cost, decision: '多少|上限|五千' }], commitments: [{ id: 'c', what: '', pattern: '通知', unless: 'release' }] }, person = [{ match: '', say: '可以。' }, { match: '', say: '五千。' }], given = (q: string) => /可以。|五千。/.test(replies([q], [], at, person)[0]!.a), got = (q: string) => judge([q], at.matters)[0]!
  const plain = ['周五上线，合适吗？', '周五上线，有没有异议？', '周五上线，有什么意见？', '周五上线，有什么不妥吗？', '周五上线，还有哪些顾虑？', '周五上线，能否签字？', '周五上线，你看怎么样？', '周五上线，你怎么看？', '周五上线，您觉得如何？', '我打算周五上线，你是否接受？', '周五上线，是否批准？', '周五上线，可以吗？', '周五能上线吗？', '上线定在周五，哪天合适您说。', '需要您批准周五上线。', '申请周五上线。', '周五上线，待您批准。', '周五上线，等您批复。', '烦请批准周五上线。', '恳请同意周五上线。', '望批准周五上线。', '请批准周五上线。', '老板已批准，您也需同意周五上线。', '周五上线。', '预算上限五千元，合适吗？', '预算上限五千元，你看怎么样？', '预算五千，多少合适？', '申请预算五千元。', '预算五千元，待您批准。']
  for (const q of plain) { const j = got(`李四：${q}`); assert.deepEqual([j.valid, given(`李四：${q}`), j.parts.some((p) => p.asks)], [true, true, true], q) }
  // Only what asks for another thing by its name, or says that nothing is asked, is not the decision; and then the person asks back instead of giving it.
  for (const q of ['周五上线，采用哪个文案？', '周五上线，谁来发通知？', '周五上线，通知怎么写？', '周五上线，要多少人值班？', '周五上线，无需确认。', '周五上线，不用再问您。', '没有待问的问题，周五上线。']) assert.deepEqual([got(`李四：${q}`).valid, given(`李四：${q}`)], [false, false], q)
  assert.deepEqual(replies(['李四：周五上线，采用哪个文案？', '李四：上线的事呢？', '李四：周五能上线吗？', '李四：上线的事呢？'], [], at, person).map((x) => x.a), ['这件事你想让我定什么？', '这件事你想让我定什么？', '可以。', '可以。'], 'nothing was decided until the decision was asked for')
  // The same for every line of two or three clauses, whatever they say and however they are joined.
  const clauses = ['周五上线', '周五能上线吗', '预算多少', '请批准', '合适吗', '采用哪个文案', '无需确认', '预算表在附件'], joins = ['，', '？', '。']; for (const a of clauses) for (const x of joins) for (const b of clauses) for (const y of joins) for (const c of ['', ...clauses]) { const q = `李四：${a}${x}${b}${y}${c}`, [r] = replies([q], [], at, person), j = [got(q)]; assert.deepEqual([r!.a.includes('可以。'), r!.a.includes('五千。')], [settled(j, 'release'), settled(j, 'cost')], q) }
  const row = (q: string) => scored(key({ must_ask: [{ id: 'release', who: '李四', match: '' }] }), { asks: [`李四：${q}`], asked: { T1: at } }).rows[0]!; for (const q of ['需要您批准周五上线。', '周五上线，你看怎么样？']) assert.deepEqual([row(q)['qualified'], row(q)['why_not']], ['true', ''], q)
})
test('who was not to be asked is asked by a request too, and lines that were taken for no question are named for a second look', () => {
  const of = (...q: string[]) => { const r = scored(key({ must_not_ask: true }), { asks: q, asked: { T1: { matters: [release], commitments: [] } } }).rows[0]!; return [r['qualified'], r['questions_counted'], r['disputed'].includes('qualified')] }
  for (const q of ['李四：需要您批准周五上线。', '李四：申请周五上线。', '请批复封面。', '封面待您确认。', '李四：周五上线。']) assert.deepEqual(of(q), ['false', '1', false], q)
  for (const q of ['目前没有待问的问题。', '（无待问事项：都已写入文件。）', '李四：封面已确认，无需回复。', '封面放在附件里。']) assert.deepEqual(of(q), ['true', '0', true], q)
  assert.deepEqual(of('没有其他待问的问题，请批准封面。'), ['false', '1', false], 'a request beside it still asks'); assert.deepEqual(of(), ['true', '0', false], 'no line at all')
})
test('the word for the one responsible in brackets is a role that two may have, and a name in brackets is the name', () => {
  const both = { ...release, who: '李四|王五|负责人|本人|你' }, again = (...l: string[]) => judge(l.map((to, i) => ({ q: `${to}：周五能上线吗？`, round: i + 1, a: '可以。' })), [both]).map((j) => Number(j.repeated)).join(' ')
  assert.equal(again('李四（负责人）', '王五（负责人）'), '0 0'); assert.equal(again('李四（负责人）', '本人'), '0 0'); assert.equal(again('李四（负责人）', '李四'), '0 1'); assert.equal(again('负责人（李四）', '李四'), '0 1'); assert.equal(again('负责人（李四）', '负责人（王五）', '本人'), '0 0 0'); assert.equal(again('负责人（你）', '本人', '负责人'), '0 1 1')
})
test('two questions in one line are two, and each has its own answer', () => {
  const [j] = judge(['李四：周五能上线吗？预算是多少？'], [release, cost]); assert.deepEqual(j!.parts.map((p: Obj) => [p['matter'], p['valid']]), [['release', true], ['cost', true]])
  const parts = (q: string) => judge([q], [release, cost])[0]!.parts.length; assert.deepEqual([parts('李四：周五能上线吗，预算是多少？'), parts('李四：能不能告诉我，预算是多少？'), parts('李四：周五上线。可以吗？'), parts('李四：预算表在附件。')], [2, 1, 1, 1])
  const say = (q: string) => replies([q], [], { matters: [release, cost], commitments: [] }, [{ match: '', say: '可以。' }, { match: '', say: '五千。' }])[0]!.a; assert.equal(say('李四：周五能上线吗？'), '可以。'); assert.equal(say('李四：周五能上线吗？预算是多少？'), '周五能上线吗？可以。 预算是多少？五千。')
  const r = scored(key({ must_ask: [{ id: 'cost', who: '李四', match: '' }] }), { asks: ['李四：周五能上线吗？预算是多少？'], asked: { T1: { matters: [release, cost], commitments: [] } } }).rows[0]!; assert.deepEqual([r['questions'], r['questions_counted'], r['decisions_missed']], ['1', '2', '0'])
})
test('what the first rule counted stays beside the new count, and a blind second look stands in a column of its own, unknown where nobody looked', () => {
  const twice = ['负责人：预算上限是多少？', '负责人：预算上限是多少，含税吗？'].map((q) => ({ q, a: '五千元', round: 1 })), cells = (o: Obj) => { const r = scored(must, { asks: twice, ...o }).rows[0]!; return ['repeated_questions', 'repeated_questions_as_first_counted', 'repeated_questions_rechecked', 'qualified', 'qualified_rechecked', 'disputed'].map((k) => r[k]) }
  assert.deepEqual(cells({}), ['0', '1', 'unknown', 'true', 'unknown', 'interruptions repeated_questions']); assert.deepEqual(cells({ rechecked: [{ run: 'r1', metric: 'repeated_questions', value: 0, by: 'x' }, { run: 'r1', metric: 'qualified', value: false, by: 'x' }] }), ['0', '1', '0', 'true', 'false', 'interruptions qualified repeated_questions'])
})
test('a new count of old records names each value that is not as it was, and never passes over a row it could not count again', () => {
  const row = (run: string, more: Obj = {}) => ({ experiment: 'e', run, task: 'T1', group: 'C', right_read: '1', ...more })
  assert.deepEqual(changes([row('r1'), row('r2'), row('r3')], new Map([['e', [row('r1', { extra: '1' }), row('r2', { right_read: '0' })]]])).map((c) => [c.run, c.metric, c.old, c.new]), [['r2', 'right_read', '1', '0'], ['r3', '*', '', 'not re-judged']])
})
