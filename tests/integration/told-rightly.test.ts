/** What is told is true when it is told, is told once, and is told with what somebody needs to act on it: two rules that disagree, a figure that was wrong twice, and the one sentence beside other work. SCRIPT-DRIVEN, see histories.kit.ts. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DAY, house, kinds, price, refs, then, way, type Obj } from './histories.kit.ts'

const SEVEN = '退货期 7 天', FIFTEEN = '退货期 15 天'
/** Amy's rule is in use and Zhou delivered work by it. Then Mei's other one is accepted beside it. */
async function disputed() {
  const h = await house(), k = 'returns', { ref: a } = await h.amy.yes('prepare_share', price(k, SEVEN, { title: '退货期' })), z = (await h.zhou.works(k, 'z1'))!; assert.equal(z.made, SEVEN); await h.mornings(1)
  const s = await h.mei.yes('prepare_share', price(k, FIFTEEN, { title: '退货几天' })); await h.amy.decides(`/do/proposal/${s['submission_id']}`, 'accept', { reason: '两条要定一条' })
  const [c] = (await h.mei.call('get_version', { ref: a }))['conflicts'] as Obj[]; return { h, k, a, z, b: c!['other'].ref as string, issue: c!['issue_id'] as string }
}
const keeps = (who: Obj, issue: string, keep: string, more: Obj = {}): Promise<string> => who['decides'](`/do/report/${issue}`, 'keep', { keep, ...more })

test('while two rules disagree nobody is told that theirs must not be used; once it is decided, whoever worked by the one that lost is told what holds, also after a morning in between', async () => {
  const { h, k, a, b, issue } = await disputed(), { zhou, mei } = h; assert.equal((await h.mornings(1))['zhou'], undefined, 'nothing is stopped yet'); assert.deepEqual(await zhou.waits('stopped_use'), [])
  const during = await zhou.call('suggest_assets', { task_kind: k }); assert.ok(during['on_hold']); assert.equal(during['attention'], undefined, 'one answer does not say two things of one rule')
  await keeps(mei, issue, b); const heard = (await h.mornings(4))['zhou'] ?? []; assert.equal(heard.length, 1, JSON.stringify(heard)); assert.match(heard[0]!, /^stopped_use: .*(now use the new one|Use the new one now|请用新的)/)
  const [line] = await zhou.waits('stopped_use'); assert.deepEqual([line!['ref'], line!['instead'].ref, line!['own_uses'].to_look], [`asset:${a}`, b, 1])
})
test('whoever worked by the rule that is kept hears nothing of the dispute', async () => {
  const { h, a, issue } = await disputed(); await h.mornings(1); await keeps(h.amy, issue, a); assert.equal((await h.mornings(4))['zhou'], undefined); assert.deepEqual(await h.zhou.waits(), [])
})
test('one contradiction is one thing to decide, that names both, and nobody is asked to check the one that may not stay', async () => {
  const { h, issue } = await disputed(), heard = kinds(await h.mornings(1)); assert.deepEqual([heard['mei'], heard['amy']], [['conflict'], ['conflict']]); const [x, ...more] = await h.mei.waits('conflict'); assert.deepEqual(more, []); assert.match(x!['title'], /退货期/); assert.match(x!['title'], /退货几天/)
  assert.ok((await h.mei.page('/do')).split('/do/report/').length === 2, 'the page says it once as well'); assert.ok(!(await h.amy.waits('check')).some((c) => /退货/.test(c['title']))); assert.ok(issue)
})
test('the press that decides puts the kept one in force where its keeper may, and the page says so before', async () => {
  const { h, k, b, issue } = await disputed(), { amy, yang } = h, page = await amy.page(`/do/report/${issue}`); assert.match(page, /马上生效|takes effect at once/)
  const done = await keeps(amy, issue, b); assert.doesNotMatch(done, /还要检查|still has to be checked/); assert.deepEqual(refs(await yang.call('suggest_assets', { task_kind: k })), [b])
})
test('where the kept one still takes a check by somebody else, a lookup says that the rule is being settled', async () => {
  const { h, k, a, b, issue } = await disputed(); await h.w.sql(`UPDATE submissions SET approval_first=true WHERE org_id='studio' AND asset_id=$1`, [b.split('@')[0]])
  const page = await h.mei.page(`/do/report/${issue}`); assert.doesNotMatch(page.replace(/<details[^]*<\/details>/g, ''), /留下的.*马上生效/); await keeps(h.mei, issue, b); const s = await h.yang.call('suggest_assets', { task_kind: k }); assert.deepEqual([refs(s), s['stopped'].items.map((x: Obj) => [x['ref'], x['correction']])], [[], [[a, 'waiting']]])
  assert.ok((await h.amy.waits('check')).some((x) => x['ref'] === b)); await h.checked(b, 'amy', 'amy'); const now = await h.yang.call('suggest_assets', { task_kind: k }); assert.deepEqual([refs(now), now['stopped']], [[b], undefined])
})
test('what nobody wrote is said in the language of whoever reads it', async () => {
  const { h, a, b, issue } = await disputed(); await h.mei.web.open('/language/en?next=/'); await keeps(h.mei, issue, b); assert.equal((await h.w.sql(`SELECT why FROM version_stops WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [a]))[0]!['why'], null)
  assert.match((await h.zhou.waits('stopped_use'))[0]!['wrong'], /The two said different things/); const [u] = (await h.zhou.call('my_affected_uses'))['uses']; assert.match(u.why, /The two said different things/); void b
})
test('a long or a very short reason for the decision is taken as before, and colleagues read one line of it', async () => {
  for (const reason of ['留', '理由'.repeat(450)]) { const { h, a, b, issue } = await disputed(), s = await h.w.session('mei', 'claude_code', 'studio'); await s.call('resolve_conflict', { issue_ids: [issue], keep_ref: b, reason }); const [z] = await h.w.sql(`SELECT why FROM version_stops WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [a]); assert.ok(reason.length < 2 ? z!['why'] === null : z!['why'].length <= 200) }
})
test('the page of a rule in dispute says so and leads to the decision', async () => {
  const { h, a, b, issue } = await disputed(); const page = await h.mei.page(`/do/version/${a}`); assert.doesNotMatch(page, /同事现在就能用它|Colleagues can use it now/); assert.match(page, /\/do\/report\//); assert.match(await h.zhou.page(`/do/version/${a}`), /说法不一样|disagree/); void b; void issue
})
test('whoever has not answered yet is told once more when the figure they were told to use is wrong as well', async () => {
  const h = await house(), { amy, yang, zhou } = h, k = 'shipping', p = price(k, '运费 8 元', { title: '运费' }), { ref: one } = await amy.yes('prepare_share', p); await yang.works(k, 'y1'); await h.mornings(1)
  const q = then(p, one, '运费 12 元', '8 元是去年的'), { ref: two } = await amy.yes('prepare_share', q); assert.equal((await h.mornings(2))['yang']?.length, 1)
  const { ref: three } = await amy.yes('prepare_share', then(q, two, '运费 10 元', '12 元也写错了')), heard = (await h.mornings(4))['yang'] ?? []; assert.equal(heard.length, 1, JSON.stringify(heard))
  const [line] = await yang.waits('stopped_use'); assert.deepEqual([line!['ref'], line!['instead'].ref, line!['wrong'], line!['own_uses'].to_look], [`asset:${one}`, three, '12 元也写错了', 1]); void zhou
})
test('one who was told the newer figure beside other work hears there as well that it was wrong', async () => {
  const h = await house(), { amy, yang, w } = h, k = 'shipping', p = price(k, '运费 8 元'), { ref: one } = await amy.yes('prepare_share', p); await yang.works(k, 'y1'); w.advance(DAY); const q = then(p, one, '运费 12 元', '8 元是去年的'), { ref: two } = await amy.yes('prepare_share', q)
  const first = (await yang.call('suggest_assets', { task_kind: 'other_work' }))['attention']; assert.deepEqual([first.stopped[0].ref, first.stopped[0].instead.ref], [`asset:${one}`, two]); w.advance(DAY)
  const { ref: three } = await amy.yes('prepare_share', then(q, two, '运费 10 元', '12 元也写错了')); w.advance(1); const again = (await yang.call('suggest_assets', { task_kind: 'other_work' }))['attention']; assert.deepEqual([again.stopped[0].wrong, again.stopped[0].instead.ref], ['12 元也写错了', three])
})
/** Lin's method was used for one delivery of Zhou, and is replaced as wrong the next day. */
async function replaced(more: Obj = {}) {
  const h = await house(), k = 'titles', p = way(k, '商品标题怎么写', '写满 30 个字'), { ref: one } = await h.lin.yes('prepare_share', p); await h.zhou.works(k, 'z1'); await h.mornings(1); const { ref: two } = await h.lin.yes('prepare_share', then(p, one, '不超过 20 个字', '平台会截断')); h.w.advance(1); return { h, k, one, two, zhou: h.zhou, ...more }
}
test('the one word beside other work says what a morning says: the name, what was wrong, what holds now, and how much finished work used it', async () => {
  const { one, two, zhou } = await replaced(), { attention: a } = await zhou.call('suggest_assets', { task_kind: 'something_else' }); assert.equal(a.stopped_uses, 1)
  assert.deepEqual(a.stopped, [{ ref: `asset:${one}`, title: '商品标题怎么写', wrong: '平台会截断', instead: { ref: two, title: '商品标题怎么写' }, own_uses: 1, own_work: [{ task: 'titles', delivery_id: 'z1' }] }]); assert.match(a.how, /stopped/); assert.match(a.how, /my_affected_uses/)
})
test('what was said beside a lookup is not news again in the morning, and the other way round', async () => {
  const { h, k, one, zhou } = await replaced(); await zhou.call('suggest_assets', { task_kind: 'something_else' }); assert.equal((await h.mornings(3))['zhou'], undefined); assert.equal((await zhou.waits('stopped_use')).length, 1, 'whoever asks still sees it')
  assert.equal((await zhou.call('suggest_assets', { task_kind: k }))['attention'], undefined); void one
  const own = await h.w.connect('zhou'), open = async (): Promise<Obj> => {
    const verifier = 'v'.repeat(43), { binding_id } = await own.call('select_org', { org_id: 'studio', challenge: createHash('sha256').update(verifier).digest('base64url') }); await h.w.sql(`UPDATE context_intents SET status='approved' WHERE id=$1`, [binding_id]); return (await own.call('redeem_context', { binding_id, verifier }))['attention']
  }
  assert.deepEqual([(await open())['stopped_uses'], (await open())['stopped']], [1, undefined], 'opening counts what is left, and names nothing twice')
  const b = await replaced(); assert.equal((await b.h.mornings(1))['zhou']!.length, 1); assert.equal((await b.zhou.call('suggest_assets', { task_kind: 'something_else' }))['attention'], undefined)
})
test('one answer names a stopped method once, and says there that the person used it', async () => {
  const h = await house(), { lin, zhou, yang } = h, k = 'titles', p = way(k, '商品标题怎么写', '写满 30 个字'), { ref } = await lin.yes('prepare_share', p); await zhou.works(k, 'z1'); await h.mornings(1); await lin.yes('suspend_version', { ref, reason: 'wrong_content', why: '平台会截断' }); h.w.advance(1)
  const s = await zhou.call('suggest_assets', { task_kind: k }); assert.deepEqual(s['stopped'].items.map((x: Obj) => [x['ref'], x['own_uses']]), [[ref, 1]]); assert.match(s['stopped'].how, /own_uses/); assert.equal(s['attention'], undefined); assert.equal((await h.mornings(2))['zhou'], undefined, 'and it is not news in the morning')
  const again = await zhou.call('search_assets', { query: '商品标题怎么写' }); assert.deepEqual(again['stopped'].items.map((x: Obj) => x['own_uses']), [undefined]); assert.equal(again['attention'], undefined)
  const other = await yang.call('suggest_assets', { task_kind: k }); assert.deepEqual(other['stopped'].items.map((x: Obj) => x['own_uses']), [undefined]); assert.doesNotMatch(other['stopped'].how, /own_uses/)
})
test('on the day they named, one answer settles all of their finished work with one version again', async () => {
  const h = await house(), { amy, zhou, w } = h, k = 'quotes', p = price(k, '80 元'), { ref } = await amy.yes('prepare_share', p); for (const n of [1, 2, 3]) await zhou.works(k, `z${n}`); await amy.yes('prepare_share', then(p, ref, '100 元', '成本算错了'))
  const line = async () => (await zhou.call('my_affected_uses'))['uses'][0], all = async () => (await line())['not_looked_at'] as Obj | undefined, day = new Date(+w.clock + 3 * DAY * 60_000).toISOString().slice(0, 10)
  await zhou.call('record_follow_up', { result: 'cannot_tell', note: '要先问客户', checks: [(await all())!['check']], look_again: day }); assert.equal(await all(), undefined, 'nothing to do until then')
  w.advance(4 * DAY); const due = (await all())!; assert.equal(due['count'], 3); assert.equal((await zhou.call('record_follow_up', { result: 'no_impact', note: '客户都没有受影响', checks: [due['check']] }))['covered'], 3); assert.equal(await all(), undefined)
})
test('beside other work the rule that lost is named with the sentence of the service in the language of whoever reads it', async () => {
  const { h, a, b, issue } = await disputed(); await keeps(h.mei, issue, b); h.w.advance(1); const said = (await h.zhou.call('suggest_assets', { task_kind: 'something_else' }))['attention'].stopped; assert.deepEqual([said.length, said[0].ref, said[0].instead.ref, said[0].own_uses], [1, `asset:${a}`, b, 1]); assert.match(said[0].wrong, /The two said different things/)
})
test('whoever said that something was wrong reads what came of it: what to use now, or why it is right after all', async () => {
  const h = await house(), { lin, zhou, yang } = h, k = 'lives', p = way(k, '直播开场怎么说', '先报价格'), { ref } = await lin.yes('prepare_share', p), z = (await zhou.works(k, 'z1'))!; const says = (who: Obj, x: Obj, note: string) => who['call']('give_feedback', { use_id: x['use_id'], outcome: 'wrong', note }); await says(zhou, z, '观众马上走了')
  const receipt = async (who = zhou): Promise<Obj> => (await who.call('my_feedback_receipts'))['receipts'][0]; assert.equal((await receipt())['status'], 'open')
  await lin.call('resume_held_version', { ref, reason: '换了主播再试，没有这个问题' }); const on = await receipt(); assert.deepEqual([on['changed'], on['fixed']], ['换了主播再试，没有这个问题', null]); assert.match(on['message'], /is right after all|nothing wrong/)
  const y = (await yang.works(k, 'y1'))!; await says(yang, y, '价格报早了'); const { ref: two } = await lin.yes('prepare_share', then(p, ref, '先讲故事再报价', '报价太早')), done = await receipt(yang); assert.deepEqual([done['changed'], done['fixed'].ref, done['fixed'].verified], ['报价太早', `asset:${two}`, true]); assert.match(done['message'], /stopped/)
  assert.deepEqual([(await receipt())['fixed'].ref, (await receipt())['status']], [`asset:${two}`, 'closed'])
})
