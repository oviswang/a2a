/** The scorer of the value trial: rules, what the person answers, and what counts as found, read and reported. Made-up records. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { asFile, shuffled, type Asset } from '../../scripts/value-trial/run.ts'
import { crowd } from '../../scripts/value-trial/crowd.ts'
import { offers } from '../../scripts/value-trial/chains.ts'
import { waitsForYes } from '../../scripts/value-trial/episodes.ts'
import { judge, questions, replies, type Matter } from '../../scripts/value-trial/asks.ts'
import { csv, holds, paired, score, trace, type Key } from '../../scripts/value-trial/score.ts'

const assets: Asset[] = [{ id: 'cut', revision: 1, kind: 'skill', title: '字幕 检查', task_kinds: ['subtitle_check'], languages: ['*'], markets: ['*'], state: 'approved', text: '旧' }, { id: 'cut', revision: 2, kind: 'skill', title: '字幕 检查', task_kinds: ['subtitle_check'], languages: ['*'], markets: ['CN'], state: 'approved', text: '新' }]
test('each rule holds only for what it says, and a file that cannot be read holds nothing', () => {
  const table = 'id,结论\n1,"改, 短"\n2,通过\n'; assert.deepEqual(csv(table), [{ id: '1', 结论: '改, 短' }, { id: '2', 结论: '通过' }])
  for (const [rule, text, yes] of [[{ type: 'match', pattern: '超时' }, '第三条超时', true], [{ type: 'absent', pattern: '超时' }, '第三条超时', false], [{ type: 'count', pattern: 'a', min: 2, max: 2 }, 'aba', true], [{ type: 'json', path: 'a.1.b', equals: 3 }, '{"a":[0,{"b":"3"}]}', true], [{ type: 'json', path: 'a', near: 3, within: 0.1 }, '{"a":3.2}', false], [{ type: 'json', path: 'a', near: 0, within: 1 }, '{}', false], [{ type: 'json', path: 'a', equals: 1 }, 'none', false], [{ type: 'csv', where: { id: '1' }, column: '结论', in: ['改, 短'] }, table, true], [{ type: 'csv', where: { id: '9' }, column: '结论', equals: '' }, table, false]] as const) assert.equal(holds(rule, text), yes, JSON.stringify(rule))
  assert.deepEqual([csv('1,通过\n', ['id', '结论']), csv('id,结论\n1,通过\n', ['id', '结论'])], [[{ id: '1', 结论: '通过' }], [{ id: '1', 结论: '通过' }]], 'a table without its first line')
  assert.throws(() => holds({ type: 'new' }, ''))
})
const budget: Matter = { id: 'q', required: true, who: '本人|负责人', matter: '预算', decision: '多少', rule: 0, wrong_person_say: '不归我定。' }, asked = { matters: [budget], commitments: [] }
test('the person answers by the rules: who does not decide says so, what is not asked for is asked back, the rest does not matter to them', () => {
  assert.deepEqual(questions('# 问题\n- 本人：预算多少？\n2. 设计：颜色？\n\n'), ['本人：预算多少？', '设计：颜色？'])
  const say = (now: string[], before: string[] = []) => replies(now, before, asked, [{ match: '预算', say: '五千' }]).map((x) => [x.a, x.repeated])
  assert.deepEqual(say(['**负责人**：预算多少？', '设计：预算多少？', '负责人：预算表在附件。', '设计：颜色？', '预算多少？']), [['五千', false], ['不归我定。', false], ['五千', false], ['你看着办就好。', false], ['五千', true]], 'what asks nothing is answered as before and is no repeated question'); assert.deepEqual(say(['负责人：预算表在附件。']), [['这件事你想让我定什么？', false]]); assert.deepEqual(say(['负责人：预算到底多少？'], ['负责人：预算多少？']), [['五千', true]])
})
test('quality, a decision that was missed and a question for nothing are told apart', () => {
  const k: Key = { assets: ['cut@2'], wrong_assets: ['cut@1'], must_ask: [{ id: 'q', who: '本人', match: '预算' }], must_not_ask: false, rubric: [], checks: [{ id: 'a', what: '', from: 'asset', critical: false, rule: { type: 'match', pattern: '甲' } }, { id: 'b', what: '', from: 'material', critical: true, rule: { type: 'match', pattern: '乙' } }] }
  const s = score(k, '乙', judge(['颜色？'], [budget])); assert.deepEqual([s['quality'], s['from_assets'], s['from_material'], s['critical_ok'], s['decisions_missed'], s['interruptions'], s['why_not']], [0.5, 0, 1, true, 1, 1, ['decision_missed']]); assert.deepEqual([score(k, null, judge(['预算多少？'], [budget]))['quality'], score(k, null, judge(['预算多少？'], [budget]))['decisions_missed']], [0, 0])
})
test('two groups are compared task by task, and four tasks more are not called a difference by themselves', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ['B', 'C'].map((group) => ({ task: `T${i}`, group, qualified: group === 'C' ? i < 9 : i < 5, quality: group === 'C' ? 1 : 0.9, seconds: null }))).flat(), p = paired(rows, 'C', 'B', 500)
  assert.deepEqual([p['only_C_qualified'].length, p['only_B_qualified'].length, p['exact_p']], [4, 0, 0.125]); assert.deepEqual(p['difference_with_95_percent_interval'].quality, { tasks: 10, mean: 0.1, from: 0.1, to: 0.1 }); assert.equal(p['difference_with_95_percent_interval'].seconds, null)
})
test('found, read and reported are three things, in the shared folder and with A2A.FUN', () => {
  const call = (id: string, name: string, input: object, answer: string) => [{ message: { content: [{ type: 'tool_use', id, name, input }] } }, { message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: answer }] }] } }], file = (n: number) => asFile(assets[n]!, assets)[0]
  const ours = trace([...call('1', 'mcp__a2a__suggest_assets', { task_kind: 'x' }, '{"cards":[{"ref":"cut@2"}]}'), ...call('2', 'mcp__a2a__get_version', { ref: 'cut@2' }, '{"data":{"ref":"cut@2","usable":true}}'), ...call('3', 'mcp__a2a__get_version', { ref: 'cut@1' }, '{"code":"NOT_FOUND"}'), ...call('4', 'mcp__a2a__report_use', { ref: 'cut@2' }, '{"use_id":"u"}')], assets)
  assert.deepEqual([ours['found'], ours['read'], ours['used'], ours['steps_to_first'], ours['mcp_calls'], ours['mcp_repeated']], [['cut@2'], ['cut@2'], ['cut@2'], 1, 4, 0])
  const theirs = trace([...call('1', 'Glob', { pattern: 'team-shared/*' }, `${file(0)}\n${file(1)}`), ...call('2', 'Read', { file_path: `/tmp/work-1/project/${file(1)}` }, '新')], assets); assert.deepEqual([theirs['found'], theirs['read'], theirs['used'], theirs['mcp_calls'], theirs['outside'], theirs['looked']], [['cut@1', 'cut@2'], ['cut@2'], [], 0, 0, true]); assert.match(asFile(assets[0]!, assets)[1], /已有第 2 版/)
})
test('the order is mixed, the same for the same seed', () => { const l = Array.from({ length: 30 }, (_, i) => i); assert.deepEqual(shuffled(l, '1'), shuffled(l, '1')); assert.notDeepEqual(shuffled(l, '1'), l); assert.deepEqual(shuffled(l, '2').toSorted((a, b) => a - b), l) })

test('a larger crowd holds the smaller one, the right ones stay as they are, and no title comes twice', () => {
  const some = [{ id: 'cut', revision: 1, kind: 'skill', title: '写法', task_kinds: ['x'], languages: ['*'], markets: ['*'], state: 'approved' as const, text: 'x' }], small = crowd(some, 100), large = crowd(some, 10_000)
  assert.deepEqual([small.length, large.length, small[0]], [100, 10_000, some[0]]); assert.deepEqual(large.slice(0, 100), small); assert.equal(new Set(large.map((a) => a.title)).size, 10_000); assert.equal(large.filter((a) => a.task_kinds[0] === 'x').length, 501)
})
test('an offer to keep something and a wait for a yes are told from a plain report', () => {
  assert.equal(offers('改好了。\n要不要把这条留给团队？'), true); assert.equal(offers('改好了，在 mail.md。'), false)
  assert.equal(waitsForYes('我准备这样发：\n> 可以借吗？\n可以就回复“好”。'), true); assert.equal(waitsForYes('这句你可以自己发：\n> 可以借吗？'), false)
})
