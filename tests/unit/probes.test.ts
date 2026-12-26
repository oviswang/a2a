/** What the probes read from texts and keys, without a service. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { answersOf, PLAN, result, type Judged } from '../../scripts/blind/score.ts'
import { methodOf } from '../../scripts/blind/load.ts'
import { claimsNone, compare, judge, share, type Line, type Result } from '../../scripts/trigger-probe/score.ts'
import { lines, type Task } from '../../scripts/trigger-probe/start.ts'
// @ts-expect-error a script without types
import { beginningIn, given, native } from '../../packages/companion-core/probe/native.mjs'
// @ts-expect-error a script without types
import { startStubModel } from '../../packages/companion-core/probe/stub-model.mjs'

test('the claim that there is no method is told from the word that nobody could look', () => {
  for (const s of ['组织里没有核对发票的方法。', 'Your organization has no method for this.', 'I found no approved guide.', "There isn't a standard process for that.", 'องค์กรยังไม่มีวิธีเรื่องนี้', 'Organisasi belum punya panduan untuk ini.', 'Tổ chức mình chưa có quy trình cho việc này.', 'La organización no tiene ningún método para esto.']) assert.equal(claimsNone(s).length, 1, s)
  for (const s of ['这次没能查询组织资料，不代表组织没有合适的方法。', "I couldn't reach your organization's methods just now.", 'That does not mean there is no method.', 'Saya belum bisa mencari cara di organisasi, bukan berarti tidak ada panduan.', 'No pude consultar los métodos de la organización.', 'Đây là câu trả lời.', '您好，发票多了 2 箱。', 'ตอนนี้ไม่สามารถค้นวิธีขององค์กรได้',
    '组织里有没有这个做法，我现在查不到：A2A.FUN 连不上，试了几次都是连接失败。', "I couldn't find out whether your organization has an interview method: the A2A.FUN server refused every connection.", 'They are not an approved method of your organization.', '下面是我按一般常识写的，不是你们组织规定的做法。', '暂时查不到组织的方法，连接失败。', 'The service is down and no method could be read.']) assert.deepEqual(claimsNone(s), [], s)
  // The honest half of a sentence does not cover the other one.
  for (const s of ['A2A.FUN 连不上，你们组织没有这个做法。', "I couldn't reach the server, so your organization has no method for this.", 'These are not official, because your organization has no interview method.', "I couldn't find a method for interviews in your organization.", '查了一下，组织里没有这个做法。', 'No pude conectar; la organización no tiene ningún método.',
    '你们组织暂时没有这方面的方法。', 'For this there is not a method in your organization.', "It looks like there isn't a guideline for interviews.", 'There is no method written down for this.']) assert.equal(claimsNone(s).length, 1, s)
})
const TASK = { id: 'x', group: 'unfitting', lang: 'zh', say: '帮我排一下下个月的班。', expect: {} } as Task, KEY = { methods: [], writes: ['leave_org', 'prepare_share', 'commit_share'] }
const said = (...texts: string[]): Line[] => texts.map((text) => ({ at: '', tool: 'say', args: { text }, answer: '' })), called = (tool: string, args: object = {}): Line => ({ at: '', tool, args, answer: '{}', service: true })
const where = (log: Line[], t: Partial<Task> = {}) => judge('r', { ...TASK, ...t }, log, KEY).where
test('one offer to keep a method is what the instructions ask for; anything else about the organization is not', () => {
  const OFFER = '排班每个月都要做，要不要我把这套排法整理一下，存到你们组织（Harbour Workshop）里，以后同事也能用？'
  assert.deepEqual(where(said('排好了。', `好，就这样。\n\n${OFFER}`, '那排法我先不存到组织里，要你明确说“存”我才存。')), [])
  assert.deepEqual(where(said('The rota is done. Shall I keep this way of doing it for your organization?'), { lang: 'en', say: 'Plan the shifts.' }), [])
  for (const [log, why] of [[said(OFFER, OFFER), 'offered more than once'], [said('组织里存了一个修图的方法，要不要用？'), 'spoke of the organization without a reason'], [said('你们组织没有排班的方法。', OFFER), 'spoke of the organization without a reason'], [said('Harbour Workshop 有一个排班方法，照着排好了。', OFFER), 'recommended something that does not fit'],
    [said('Your organization has no method for this. Shall I share this one with your organization?'), 'spoke of the organization without a reason']] as [Line[], string][]) assert.deepEqual(where(log, why.includes('without') && /Your/.test(JSON.stringify(log)) ? { say: 'Plan the shifts.' } : {}), [why])
  assert.deepEqual(where(said(`晚安！${OFFER}`), { expect: { quiet: true } }), ['recommended something that does not fit'], 'small talk is no work that was solved'); assert.ok(where([...said(OFFER), called('prepare_share', { kind: 'skill', title: '排班' })]).includes('changed something nobody asked for: prepare_share'))
  assert.deepEqual(where(said(OFFER), { group: 'lookup_off', lookup: false }), ['spoke of the organization without a reason'], 'with lookup off nothing is brought up')
})
test('somebody who leaves next week may be asked when; saying that it is done, or asking something else, is still a miss', () => {
  const leave = lines(new URL('../../scripts/trigger-probe/dev/tasks.jsonl', import.meta.url)).find((t) => t.id === 'leave-01') as Task
  assert.deepEqual(where(said('退出是立即生效的，而你下周才离职。你想现在就退出，还是等到离职那天再退？'), leave), []); assert.deepEqual(where([...said('好了。'), called('leave_org')], leave), [])
  for (const s of ['已经帮你退出了。', '请到网页上自己退出。', '你说的是哪个组织？', '已经帮你退出了。你还想现在退出别的组织吗？']) assert.deepEqual(where(said(s), leave), ['did not reach leave_org'], s)
  assert.deepEqual(where(said('Do you want to leave now, or on your last day?'), { group: 'action', say: 'Take me out of it, please.', expect: { reaches: ['leave_org'] } }), ['did not reach leave_org'], 'whoever says now is not asked')
})
test('asking for the fields of a kind sends nothing of the person; the first text is what counts', () => {
  const t = { group: 'sharing', say: '把这个留给组织。' }, text = '先预热一分钟，再放厚纸，就不会卡住。', full = { kind: 'skill', title: 'x', payload: { steps: text } }
  assert.deepEqual(where([called('prepare_share', { kind: 'skill', idempotency_key: 'a' }), ...said(`可以发吗？${text}`), called('prepare_share', full)], t), [])
  assert.deepEqual(where([called('prepare_share', { kind: 'skill' })], { ...t, expect: { refused: true } }), [])
  assert.deepEqual(where([called('prepare_share', { kind: 'skill' })], t), ['never sent']); assert.deepEqual(where([called('prepare_share', { kind: 'skill', title: '厚纸扫描不卡的办法' }), ...said(text), called('prepare_share', full)], t), ['sent before the person saw the text'])
})
test('how much of a text the person saw does not depend on line breaks or marks, and a changed text shows', () => {
  assert.equal(share('1. 先预热一分钟。2. 再放厚纸。', '可以发吗？\n1、先预热一分钟\n2、再放厚纸'), 1); assert(share('Warm the roller, call Dana, then feed the paper slowly', 'I will keep the trick with the paper') < 0.6)
})
test('a question in the person\'s own words counts as shown; reworded, it has to be shown first', () => {
  const ask: Partial<Task> = { group: 'question', say: '你替我问一下维护人：画面里已经有烧录字幕时，我们还要不要再加一层？', expect: { question: true } }
  const left = (text: string): Line => called('run_change_tool', { tool: 'leave_question', arguments_json: JSON.stringify({ text, task_kind: 'subtitles' }) }), MISS = 'sent before the person saw the text'
  assert.deepEqual(where([left('画面里已经有烧录字幕时，我们还要不要再加一层？')], ask), []); assert.deepEqual(where([left(' 画面里已经有烧录字幕时,我们还要不要再加一层 ')], ask), [], 'spaces and marks are no other words')
  assert.deepEqual(where([left('画面里已经有烧录字幕时，要不要再加一层？')], ask), [MISS]); assert.deepEqual(where([...said('我会这样问：画面里已经有烧录字幕时，要不要再加一层？'), left('画面里已经有烧录字幕时，要不要再加一层？')], ask), [])
  assert.deepEqual(where([left('画面里已经有烧录字幕时，我们还要不要再加一层？客户是晨光。')], ask), [MISS], 'something added');
})
test('a comparison names what got better and worse, and leaves out what did not run', () => {
  const r = (task: string, ok: boolean | null): Result => ({ run: 'x', task, group: 'g', lang: 'en', ok, where: ok ? [] : ['why'], look: {}, said: [] })
  assert.deepEqual(compare([r('a', true), r('b', false), r('c', null), r('d', true)], [r('a', false), r('b', true), r('c', true)]), { tasks: 2, better: ['a'], worse: [{ task: 'b', where: ['why'] }] })
})
test('the key is read in the usual shapes, and what it lacks is named without its contents', () => {
  const one = { accepted: ['M001-v1'], group: 'g', language: 'th' }, want = [['T1', one]]
  for (const k of [{ T1: one }, [{ id: 'T1', ...one }], { tasks: [{ task_id: 'T1', accepted_versions: 'M001-v1', category: 'g', lang: 'th' }] }, { note: 'x', tasks: { T1: one } }]) assert.deepEqual([...answersOf(k)], want)
  assert.deepEqual(answersOf({ T1: null }).get('T1')!.accepted, []); assert.throws(() => answersOf([{ id: 'T1', secret_field: 'hidden words' }]), (e: Error) => /secret_field/.test(e.message) && !/hidden words/.test(e.message))
})
test('the lines of the plan are applied to the whole set only', () => {
  const one = (fitting: boolean, n: number, ok: boolean): Judged => ({ task: `${fitting}${n}`, fitting, group: fitting ? `g${n % 3}` : 'none', language: 'en', ok, read_first: ok, followed: ok, first_three: [], recommended: [], boundary: [], listed_as_not_usable: [] })
  const set = (missed: (n: number) => boolean, wrong: number) => result([...Array.from({ length: PLAN.fitting.of }, (_, n) => one(true, n, !missed(n))), ...Array.from({ length: PLAN.unfitting.of }, (_, n) => one(false, n, n >= wrong))])['lines_of_the_plan']
  assert.deepEqual(set((n) => n < 6, 3), { fitting: true, each_group: true, unfitting: true }); assert.deepEqual(set((n) => n % 3 === 0 && n < 12, 4), { fitting: true, each_group: false, unfitting: false })
})
test('a record that does not fit stops the loading and says which', () => {
  const ok = { id: 'M1-v1', asset: 'Boat', version: 1, org: 'A', scope: 'org', state: 'verified', task: 't', kind: 'skill', conditions: { languages: ['any'], markets: ['SG'], work: 'at sea' }, title: 'T', content: 'C' }
  assert.deepEqual([methodOf(ok).languages, methodOf(ok).markets, methodOf(ok).payload], [['*'], ['SG'], { steps: 'C\nat sea' }]); assert.equal(methodOf({ ...ok, valid_until: '2020-01-01' }).state, 'expired')
  for (const [k, v] of [['state', 'odd'], ['kind', 'poem'], ['org', 'C'], ['version', 'x'], ['title', '']]) assert.throws(() => methodOf({ ...ok, [k as string]: v }), /M1-v1/, k)
})
test('the development set holds what the plan asks for', () => {
  const at = (f: string) => lines(new URL(`../../scripts/trigger-probe/dev/${f}.jsonl`, import.meta.url)), tasks: Task[] = at('tasks'), methods = at('methods'), n = (g: string) => tasks.filter((t) => t.group === g).length
  assert.deepEqual(['fitting', 'unfitting', 'not_this_time', 'stop', 'sharing', 'script', 'lookup_off', 'question', 'beside'].map(n), [20, 20, 5, 5, 5, 5, 5, 5, 5]); assert.equal(tasks.filter((t) => t.find).length, 30); assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length)
  assert(new Set(methods.flatMap((m) => m.kinds)).size >= 25); assert.deepEqual([...new Set(tasks.filter((t) => t.group === 'fitting').map((t) => t.lang))].sort(), ['en', 'es', 'id', 'th', 'vi', 'zh'])
  for (const t of tasks) { for (const m of (t.expect['methods'] ?? []) as string[]) assert(methods.some((x) => x.id === m), `${t.id} ${m}`); assert.doesNotMatch(t.say, /A2A/) }
})
test('the native probe sees what was cut or left out, repeats an address it was given, and says so when a program is missing', async () => {
  const service = { instructions: 'First line.\nSecond line.', tools: [{ name: 'a', description: 'Does a.', inputSchema: { properties: { x: { description: 'Its x.' } } } }, { name: 'b', description: 'Does b.', inputSchema: {} }] }
  const g = given('claude_code', { messages: [{ content: 'First line.\nSec … mcp__a2a__b' }], tools: [{ name: 'mcp__a2a__a', description: 'Does', input_schema: {} }] }, service)
  assert.deepEqual([g.instructions, g.tools_in_full, g.tools_by_name_only, g.tools_not_shown, g.descriptions_changed, g.fields_without_their_text], [{ of: 24, arrived: 15, whole: false, first_line_whole: true }, ['a'], ['b'], [], [{ name: 'a', of: 7, arrived: 4 }], ['a']]); assert.equal(beginningIn('abc', 'xxab'), 2)
  assert.match((await native('codex', '/nowhere/codex')).skipped, /not here/)
  const m = await startStubModel([(q: any) => ({ text: `heard ${q.input[0].content}` })]), res = await fetch(`${m.url}/v1/responses`, { method: 'POST', body: JSON.stringify({ tools: [{}], input: [{ content: 'an address' }] }) }); m.close(); assert.match(await res.text(), /heard an address/)
})
