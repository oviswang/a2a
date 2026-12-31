/**
 * E08 of reports/r5.0 replayed, its five kinds and one new variant of each: what one person needs from another, from the first question to the one who comes after. SCRIPT-DRIVEN, see histories.kit.ts.
 * Of each: who started, who may decide, whether it reached them, whether the decision came back, what everybody hears in the days after, and what the next person gets without asking.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { about, house, kinds, price, refs, then, type House, type Obj } from './histories.kit.ts'

const rows = async (h: House, sql: string, args: unknown[] = []): Promise<string[]> => (await h.w.sql(sql, args)).map((r: Obj) => Object.values(r).join(' ').replaceAll('user_', ''))
const chain = (h: House, id: string) => rows(h, 'SELECT action, actor_id FROM request_events WHERE request_id=$1 ORDER BY id', [id]), asked = (h: House) => rows(h, `SELECT status FROM requests UNION ALL SELECT 'question' FROM questions`)
/** The person tells their agent what to answer, reads the page and presses once. */
const answers = async (p: House['yang'], to: 'request' | 'question', id: string, more: Obj): Promise<Obj> => p.yes('send_reply', { to, id, version: to === 'question' ? 1 : (await p.call('send_reply', { to, id }))['request'].version, ...more })

test('kind 1, the answer is there: the work goes on with it, nobody is asked and nobody hears anything', async () => {
  const h = await house(), k = 'studio_day'; await h.amy.yes('prepare_share', price(k, '场地每天 800 元')); await h.mornings(1)
  const m = (await h.lin.works(k, 'l1'))!; assert.equal(m.made, '场地每天 800 元'); assert.deepEqual(await asked(h), []); assert.deepEqual(await h.mornings(7), {}); await h.staysHere(k); h.told('E08-1')
})
test('kind 1, variant: the answer that is there is for another market. It is not taken for one, the keeper decides, and both rules go on side by side', async () => {
  const h = await house(), { lin, amy, zhou, yang } = h, k = 'rush_fee', of = (market: string, fee: string) => price(k, `${market} 加急另收 ${fee} 元`, { title: `${market} 加急费`, applicability: about(k, { markets: [market] }) })
  await amy.yes('prepare_share', of('SG', '50')); assert.equal((await zhou.works(k, 'z1', { market: 'SG' }))!.made, 'SG 加急另收 50 元')
  assert.equal(await lin.works(k, 'l1', { market: 'TH' }), null, 'nothing is made with the wrong one'); const ask = { text: '泰国的单子加急收多少？', task_kind: k, market: 'TH' }
  assert.equal((await lin.call('leave_question', ask))['before_sending']?.method, undefined, 'and it is not said to be the answer'); const { question_id } = await lin.yes('leave_question', ask)
  assert.deepEqual(kinds(await h.mornings(1)), { amy: ['question'], mei: ['question'] }, 'it reached those who may decide'); assert.equal((await lin.receipt(question_id))['status'], 'waiting'); assert.equal((await yang.raw('send_reply', { to: 'question', id: question_id, version: 1, outcome: 'decided', text: '免' }))['code'], 'FORBIDDEN', 'a member decides nothing')
  await amy.yes('prepare_share', { ...of('TH', '80'), answers: { question_id, version: 1 } })
  assert.deepEqual(kinds(await h.mornings(7)), { lin: ['own_answer'] }, 'once, and nobody else'); assert.equal((await lin.receipt(question_id))['status'], 'answered')
  assert.deepEqual([(await yang.works(k, 'y1', { market: 'TH' }))!.made, (await zhou.works(k, 'z2', { market: 'SG' }))!.made], ['TH 加急另收 80 元', 'SG 加急另收 50 元']); assert.deepEqual(await asked(h), ['question'], 'the next one did not have to ask'); await h.staysHere(k); h.told('E08-1 variant')
})

test('kind 2, only one person has it: it goes to that one, the answer comes back once, and nobody else learns of either', async () => {
  const h = await house(), { lin, yang } = h, text = '样片 C 的录音原文件存在哪里？', { request_id: id } = await lin.yes('ask_colleague', { to: 'yang', text })
  assert.deepEqual(kinds(await h.mornings(3)), { yang: ['request'] }, 'told once, not every morning'); assert.equal((await lin.receipt(id))['status'], 'waiting')
  for (const p of [h.mei, h.amy, h.zhou, h.ada]) assert.equal((await p.raw('send_reply', { to: 'request', id }))['code'], 'NOT_FOUND')
  await answers(yang, 'request', id, { outcome: 'answered', text: '在“样片 C”文件夹' }); assert.deepEqual(kinds(await h.mornings(7)), { lin: ['own_request'] }); assert.equal((await lin.receipt(id))['answer'], '在“样片 C”文件夹')
  assert.deepEqual(await chain(h, id), ['asked lin', 'read yang', 'answered yang', 'heard lin']); assert.deepEqual(refs(await h.zhou.call('suggest_assets', { task_kind: 'sound_file' })), []); await h.staysHere('sound_file'); h.told('E08-2')
})
test('kind 2, variant: the one who has it leaves before answering. The asker hears that no answer will come, and nothing passes for one', async () => {
  const h = await house(), { lin, yang } = h, { request_id: id } = await lin.yes('ask_colleague', { to: 'yang', text: '样片 D 的授权书在你那里吗？' }); await h.mornings(1); await yang.yes('leave_org', { org_id: 'studio' }); h.gone(yang)
  const heard = await h.mornings(7); assert.deepEqual(kinds(heard), { lin: ['own_request'] }); assert.match(heard['lin']![0]!, /has left/); const r = await lin.receipt(id); assert.deepEqual([r['status'], r['answer']], ['gone', undefined]); assert.deepEqual(await chain(h, id), ['asked lin'])
  await lin.yes('ask_colleague', { to: 'zhou', text: '样片 D 的授权书在你那里吗？' }); assert.deepEqual(kinds(await h.mornings(1)), { zhou: ['request'] }, 'another one is asked only when the person says so'); await h.staysHere('license_paper'); h.told('E08-2 variant')
})

test('kind 3, a promise: not Thursday, then Friday. Only the one who promises can, and until then nothing is agreed', async () => {
  const h = await house(), { lin, yang } = h, { request_id: one } = await lin.yes('ask_colleague', { to: 'yang', text: '样片 E 你能周四交吗？' }); await h.mornings(1)
  for (const p of [h.mei, h.amy, lin]) assert.ok((await p.raw('send_reply', { to: 'request', id: one, version: 1, outcome: 'agreed' }))['code'], `${p.user} cannot promise it for yang`)
  const p = await yang.call('send_reply', { to: 'request', id: one, version: 1, outcome: 'agreed', text: '能' }); assert.equal(p['status'], 'confirmation_required'); const theirs = await lin.page(p['confirm_url'].replace(h.s.origin, '')); assert.match(theirs, /没有找到可访问的内容/); assert.doesNotMatch(theirs, /name="(step|decision)"/, 'nor press for them'); assert.equal((await lin.receipt(one))['status'], 'waiting', 'what the agent prepared is no promise')
  await answers(yang, 'request', one, { outcome: 'declined', text: '周四不行，周五中午可以。' }); assert.deepEqual(kinds(await h.mornings(1)), { lin: ['own_request'] }); assert.equal((await lin.receipt(one))['status'], 'declined', 'an offer in the answer is no yes to it')
  const { request_id: two } = await lin.yes('ask_colleague', { to: 'yang', text: '那样片 E 周五中午交，可以吗？' }); assert.deepEqual(kinds(await h.mornings(1)), { yang: ['request'] }); await answers(yang, 'request', two, { outcome: 'agreed' })
  assert.deepEqual(kinds(await h.mornings(7)), { lin: ['own_request'] }); assert.deepEqual([(await lin.receipt(one))['status'], (await lin.receipt(two))['status']], ['declined', 'agreed']); assert.deepEqual(refs(await h.zhou.call('suggest_assets', { task_kind: 'voice_over' })), [], 'and it is no rule'); await h.staysHere('voice_over'); h.told('E08-3')
})
test('kind 3, variant: no answer by the day that was named. One reminder, one word to the asker, and silence is not taken for a yes', async () => {
  const h = await house(), { lin, yang } = h, day = (n: number) => new Date(+h.w.clock + n * 86_400_000).toISOString().slice(0, 10), { request_id: id } = await lin.yes('ask_colleague', { to: 'yang', text: '样片 F 你能周日看完吗？', answer_by: day(3) })
  const heard = await h.mornings(12); assert.deepEqual(kinds(heard), { lin: ['own_request'], yang: ['request', 'request'] }, JSON.stringify(heard)); assert.match(heard['lin']![0]!, /has not answered yet/); assert.equal((await lin.receipt(id))['status'], 'overdue')
  await answers(yang, 'request', id, { outcome: 'agreed', text: '晚了几天，不过可以。' }); assert.deepEqual(kinds(await h.mornings(5)), { lin: ['own_request'] }); assert.equal((await lin.receipt(id))['status'], 'agreed'); h.told('E08-3 variant')
})

test('kind 4, the same matter comes up again: what was decided for the first is found by the second, who asks nobody', async () => {
  const h = await house(), { lin, amy, zhou } = h, k = 'rough_cut', words = '有客户想看还没剪完的样片，可以吗？', rule = '可以看，画面加水印，只能来会议室看', { question_id } = await lin.yes('leave_question', { text: words, task_kind: k }); assert.deepEqual(kinds(await h.mornings(2)), { amy: ['question'], mei: ['question'] })
  assert.equal(await zhou.works(k, 'z0'), null, 'before the decision there is nothing to go by'); await amy.yes('prepare_share', { ...price(k, rule, { title: '客户看未剪完的样片' }), answers: { question_id, version: 1 } })
  assert.equal((await zhou.works(k, 'z1'))!.made, rule); assert.deepEqual(await asked(h), ['question']); assert.deepEqual(kinds(await h.mornings(7)), { lin: ['own_answer'] }); const r = await lin.receipt(question_id); assert.deepEqual([r['status'], r['entries'].at(-1).text], ['answered', rule])
  for (const op of ['list_waiting', 'my_feedback_receipts']) assert.ok(!JSON.stringify(await zhou.call(op)).includes(words), 'nor learns that somebody asked'); await h.staysHere(k); h.told('E08-4')
})
test('kind 4, variant: two ask the same before anybody decided. One decision, each hears it once, neither learns of the other, a third does not ask', async () => {
  const h = await house(), { lin, amy, zhou, yang } = h, k = 'late_pickup', a = '器材能晚一天还吗？', b = '周末借的机器周一还行不行？', { question_id: one } = await lin.yes('leave_question', { text: a, task_kind: k }), { question_id: two } = await zhou.yes('leave_question', { text: b, task_kind: k }); await h.mornings(1)
  const { ref } = await amy.yes('prepare_share', { ...price(k, '可以晚一天，不另收钱', { title: '器材晚还' }), answers: { question_id: one, version: 1 } }); assert.equal((await zhou.receipt(two))['status'], 'waiting', 'the other one is not closed because it looks alike'); assert.deepEqual((await amy.waits('question')).map((x) => x['ref']), [two])
  await answers(amy, 'question', two, { outcome: 'already_answered', ref }); assert.deepEqual(kinds(await h.mornings(7)), { lin: ['own_answer'], zhou: ['own_answer'] })
  assert.ok(!JSON.stringify(await lin.call('my_feedback_receipts')).includes(b)); assert.ok(!JSON.stringify(await zhou.call('my_feedback_receipts')).includes(a)); assert.equal((await yang.works(k, 'y1'))!.made, '可以晚一天，不另收钱'); assert.equal((await asked(h)).length, 2); await h.staysHere(k); h.told('E08-4 variant')
})

test('kind 5, what was decided changes: whoever asked and whoever worked by it hears once, and the next one has the new value at once', async () => {
  const h = await house(), { lin, amy, zhou, yang } = h, k = 'overtime_fee', p = price(k, '超时每小时 80 元'), { question_id } = await lin.yes('leave_question', { text: '超时怎么收？', task_kind: k }), { ref: one } = await amy.yes('prepare_share', { ...p, answers: { question_id, version: 1 } })
  const z = (await zhou.works(k, 'z1'))!; await h.mornings(1); await lin.receipt(question_id); assert.equal(z.made, '超时每小时 80 元'); assert.deepEqual(await h.usedForWork(one), ['zhou z1'], 'the old value is in delivered work')
  await amy.yes('prepare_share', then(p, one, '超时每小时 95 元', '从今天起涨价')); assert.deepEqual(kinds(await h.mornings(7)), { lin: ['own_answer'], zhou: ['stopped_use'] })
  const r = await lin.receipt(question_id); assert.match(JSON.stringify(r['entries']), /80 元/); assert.match(r['message'], /no longer|not.*valid|now/i); assert.ok(r['instead'].ref.endsWith('@2')); const [u] = (await zhou.call('my_affected_uses'))['uses']; assert.deepEqual([u.own_uses.map((x: Obj) => [x['delivery'].delivery_id, x['looked_at']]), u.instead.ref], [[['z1', null]], r['instead'].ref], 'and it is not marked as looked at by itself')
  assert.equal((await yang.works(k, 'y1'))!.made, '超时每小时 95 元'); assert.deepEqual(await asked(h), ['question']); await h.staysHere(k); h.told('E08-5')
})
test('kind 5, variant: the change is taken back the next day. The value of before holds again for everybody, and nobody is left with the one in between', async () => {
  const h = await house(), { lin, amy, zhou, yang } = h, k = 'overtime_fee', p = price(k, '超时每小时 80 元'), { question_id } = await lin.yes('leave_question', { text: '超时怎么收？', task_kind: k }), { ref: one } = await amy.yes('prepare_share', { ...p, answers: { question_id, version: 1 } }); await zhou.works(k, 'z1'); await h.mornings(1); await lin.receipt(question_id)
  const { ref: two } = await amy.yes('prepare_share', then(p, one, '超时每小时 95 元', '从今天起涨价')); await yang.works(k, 'y1'); assert.deepEqual(await h.usedForWork(two), ['yang y1']); assert.deepEqual(kinds(await h.mornings(1)), { lin: ['own_answer'], zhou: ['stopped_use'] }); await lin.receipt(question_id)
  assert.equal((await amy.yes('suspend_version', { ref: two, reason: 'wrong_content', why: '涨价取消了', go_back_to: one }))['restored'], one)
  const heard = await h.mornings(7); assert.deepEqual(kinds({ lin: heard['lin']!, yang: heard['yang']! }), { lin: ['own_answer'], yang: ['stopped_use'] }, JSON.stringify(heard)); assert.equal((await lin.receipt(question_id))['ref'], one); assert.equal((await zhou.works(k, 'z2'))!.made, '超时每小时 80 元'); await h.staysHere(k); h.told('E08-5 variant', { zhou_hears_that_80_holds_again: !!heard['zhou'] })
})

test('kind 5, the same variant for whoever had corrected their work to the value in between: they hear that the one of before holds again', async () => {
  const h = await house(), { amy, zhou } = h, k = 'overtime_fee', p = price(k, '超时每小时 80 元'), { ref: one } = await amy.yes('prepare_share', p), z = (await zhou.works(k, 'z1'))!, { ref: two } = await amy.yes('prepare_share', then(p, one, '超时每小时 95 元', '从今天起涨价')); await h.mornings(1); await zhou.looksBack(z.use_id, 'corrected')
  await amy.yes('suspend_version', { ref: two, reason: 'wrong_content', why: '涨价取消了', go_back_to: one }); const heard = await h.mornings(7), row = await zhou.call('my_affected_uses', { use_id: z.use_id }); assert.equal(heard['zhou']?.length, 1, `${JSON.stringify(heard)} ${JSON.stringify(row)}`)
  const [u] = row['uses']; assert.deepEqual([u.ref, u.why, u.instead.ref, u.own_uses.map((x: Obj) => x['use_id'])], [`asset:${two}`, '涨价取消了', one, [z.use_id]]); await zhou.looksBack(z.use_id, 'corrected'); assert.deepEqual([await zhou.waits(), await h.mornings(3)], [[], {}])
})
