/**
 * What the person has said in the conversation about their own old work is kept at once, for what they named and nothing else, and a reminder of a stopped version names the work that used it.
 * SCRIPT-DRIVEN, see histories.kit.ts: this shows what an agent is told and what the service does with it, not that a model would do so.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { estimateHigh } from '#domain/assets/common.ts'
import { getOp } from '#domain/registry.ts'
import { put } from './assets-fixtures.ts'
import { DAY, house, price, then, way, type House, type Obj } from './histories.kit.ts'

type Person = House['zhou']
const TITLE = '海报怎么排', WRONG = '左边会被裁掉'
/** One recorded use, by the name that the person gave the work. */
const made = async (h: House, who: Person, ref: string, task_alias: string, delivery_id?: string): Promise<string> => { h.w.advance(1); return (await who.call('report_use', { explicit: true, ref, purpose: 'internal_production', task_alias, ...(delivery_id ? { delivery: { project: 'story', delivery_id, revision: 1 } } : {}) }))['use_id'] }
/** A colleague's report about the version, dealt with. */
async function corrected(h: House, ref: string, issue_type: string, changed: string): Promise<string> {
  const { issue_id } = await h.mei.call('record_learning_event', { source: 'ci', event_id: `e-${issue_type}`, target: `asset:${ref}`, issue_type, severity: 'normal', attempt_alias: `a-${issue_type}` }); h.w.advance(1)
  await h.mei.call('close_issue', { issue_id, changed, follow_up_by: 'mei', watch_until: new Date(+h.w.clock + 30 * 86_400_000).toISOString() }); h.w.advance(1); return issue_id
}
async function poster() { const h = await house(), p = way('poster', TITLE, '贴左边'), { ref: one } = await h.lin.yes('prepare_share', p); return { h, p, one, replace: async () => { h.w.advance(1); const r = await h.lin.yes('prepare_share', then(p, one, '居中', WRONG)); h.w.advance(1); return r['ref'] as string } } }
/** Two people with as much finished work with the same versions: one under three long names, one under a single short one. What the names cost may show in nothing but the names. */
const LONG = ['春季', '夏季', '秋季'].map((x) => `${x}海报要在三家门店里同时换上的那一批`), SHORT = ['图', '图', '图']
const bare = (xs: Obj[]): Obj[] => xs.map(({ own_work: _, more_work: __, ...x }) => x)
const other = async (who: Person, more: Obj = {}): Promise<Obj> => who.call('suggest_assets', { task_kind: 'something_else', ...more }), rows = (h: House) => h.w.sql('SELECT use_id, issue_id, result, note FROM use_rechecks ORDER BY id')

test('of two things to look at again the one that the person spoke of is kept at once in their words, and the answers say so; the one they called unchecked stays open', async () => {
  const { h, one } = await poster(), { zhou, yang } = h, use_id = await made(h, zhou, one, '第七集海报'); assert.equal((await zhou.call('my_affected_uses'))['looked_how'], undefined, 'nothing to look at, nothing to say of it')
  const a = await corrected(h, one, 'overlap', '重叠已经改好'), b = await corrected(h, one, 'too_wide', '行宽已经改好')
  const list = await zhou.call('list_waiting', { limit: 50 }); assert.ok(list['items'].some((x: Obj) => x['kind'] === 'recheck')); for (const words of [/my_affected_uses/, /looked_how/, /without asking/, /only/]) assert.match(list['looked_how'], words)
  const mine = await zhou.call('my_affected_uses'), how = mine['looked_how'] as string, [u] = mine['to_recheck']
  for (const words of [/at once/, /without asking/, /half a sentence/, /record_follow_up/, /not_looked_at/, /use_id/, /exactly the check/, /in their words/, /stay open/, /unclear/, /silence/i, /checked yourself/, /reminder/]) assert.match(how, words); assert.ok(how.length < 1000, `${how.length}`)
  const check = u.corrections.find((c: Obj) => c['issue_id'] === a).check, done = await zhou.call('record_follow_up', { use_id, checks: [check], result: 'no_impact', note: '重叠看过了，没问题' }); assert.deepEqual([done['answered'], done['still_open']], [[a], 1])
  const after = await zhou.call('my_affected_uses'), left = after['to_recheck'][0].corrections; assert.deepEqual(left.map((c: Obj) => [c['issue_id'], c['looked_at']?.note ?? null]), [[b, null], [a, '重叠看过了，没问题']]); assert.ok(after['looked_how'])
  await assert.rejects(zhou.call('record_follow_up', { use_id, result: 'no_impact', note: '重叠看过了，没问题' }), /refresh/, 'without the item it is not guessed'); assert.equal((await rows(h)).length, 1)
  await zhou.call('record_follow_up', { use_id, checks: [left[0].check], result: 'cannot_tell', note: '行宽还要问客户' }); assert.ok((await zhou.call('my_affected_uses'))['looked_how'], 'put aside is still open'); assert.ok((await zhou.call('list_waiting', { limit: 50 }))['looked_how'])
  const [c] = (await zhou.call('my_affected_uses'))['undecided'].items; await zhou.call('record_follow_up', { use_id, checks: [c.check], result: 'corrected', note: '行宽改好了' })
  assert.equal((await zhou.call('my_affected_uses'))['looked_how'], undefined); assert.equal((await zhou.call('list_waiting', { limit: 50 }))['looked_how'], undefined)
  assert.doesNotMatch(JSON.stringify([await yang.call('my_affected_uses'), await h.mei.call('list_issues')]), /没问题|问客户|第七集海报/)
})
test('the same for work with a stopped version, and in the morning; where no work is to be looked at nothing is said of it', async () => {
  const { h, p, one, replace } = await poster(), { zhou, yang, w } = h, use_id = await made(h, zhou, one, '第七集海报'); await h.mornings(1); const two = await replace()
  const morning = await zhou.call('list_waiting', { scheduled: true }); assert.equal(morning['items'][0].kind, 'stopped_use'); assert.match(morning['looked_how'], /my_affected_uses/)
  const mine = await zhou.call('my_affected_uses'); assert.match(mine['looked_how'], /at once/); await zhou.looksBack(use_id, 'no_impact'); assert.equal((await zhou.call('my_affected_uses'))['looked_how'], undefined)
  await made(h, yang, two, '封面'); w.advance(1); await h.lin.yes('prepare_share', then(p, two, '放在中间', '说法改了', { stops_base: { why: '说法改了', past_work: 'not_affected' } })); w.advance(1)
  assert.equal((await yang.call('my_affected_uses'))['looked_how'], undefined); assert.equal((await yang.call('list_waiting', { limit: 50 }))['looked_how'], undefined)
})
test('what the tool says: own old work is kept on the person\'s word, what colleagues read still takes a yes to its exact words', () => {
  const { description } = getOp('record_follow_up')!, [issue, own] = description.split('With use_id instead of issue_id') as [string, string]; assert.ok(description.length <= 1000)
  assert.match(issue, /exact words of note first, and send it only after a yes/); assert.match(own, /at once/); assert.match(own, /without asking/); assert.doesNotMatch(own, /only after a yes/); for (const words of [/silence/, /your own check/, /reminder/, /not looked at/, /unclear/, /no evidence/]) assert.match(own, words)
})

test('beside other work the reminder names the finished work itself, the latest three, and that there is more; never a colleague\'s', async () => {
  const { h, one, replace } = await poster(), { zhou, yang } = h; await made(h, yang, one, '杨的封面', 'y-1')
  for (const [n, id] of [['春季海报', 'd-1'], ['夏季海报', 'd-2'], ['秋季海报', undefined], ['冬季海报', 'd-4']] as const) await made(h, zhou, one, n, id)
  await replace(); const { attention: a } = await other(zhou), [x] = a.stopped
  assert.deepEqual([x.own_uses, x.own_work, x.more_work], [4, [{ task: '冬季海报', delivery_id: 'd-4' }, { task: '秋季海报' }, { task: '夏季海报', delivery_id: 'd-2' }], true]); assert.doesNotMatch(JSON.stringify(a), /杨的封面|y-1/)
  for (const words of [/own_work/, /work in hand/, /in this answer/, /in one sentence, after the person's work is done/, /no instruction/]) assert.match(a.how, words)
  const b = (await other(yang))['attention']; assert.deepEqual([b.stopped[0].own_work, b.stopped[0].more_work], [[{ task: '杨的封面', delivery_id: 'y-1' }], undefined])
  h.w.advance(2 * DAY); assert.equal((await other(zhou))['attention'], undefined, 'told once')
})
test('work under one name is named once, a long name is cut, and a name stays one line', async () => {
  const { h, one, replace } = await poster(), { zhou } = h; for (const n of ['同一件事', '同一件事', '长'.repeat(80)]) await made(h, zhou, one, n); await replace()
  const [x] = (await other(zhou))['attention'].stopped; assert.deepEqual([x.own_uses, x.own_work, x.more_work], [3, [{ task: `${'长'.repeat(60)}…` }, { task: '同一件事' }], undefined])
})
test('the one that opens the organization and what waits name it as well, and work that was looked at is not named any more', async () => {
  const { h, one, replace } = await poster(), { zhou, w } = h, first = await made(h, zhou, one, '春季海报', 'd-1'); await made(h, zhou, one, '夏季海报'); await replace()
  const own = await w.connect('zhou'), verifier = 'v'.repeat(43), { binding_id } = await own.call('select_org', { org_id: 'studio', challenge: createHash('sha256').update(verifier).digest('base64url') }); await w.sql(`UPDATE context_intents SET status='approved' WHERE id=$1`, [binding_id])
  assert.deepEqual((await own.call('redeem_context', { binding_id, verifier }))['attention'].stopped[0].own_work, [{ task: '夏季海报' }, { task: '春季海报', delivery_id: 'd-1' }])
  const line = async (): Promise<Obj> => (await zhou.waits('stopped_use'))[0]!; assert.deepEqual((await line())['own_work'], [{ task: '夏季海报' }, { task: '春季海报', delivery_id: 'd-1' }])
  await zhou.looksBack(first, 'no_impact'); assert.deepEqual([(await line())['own_work'], (await line())['own_uses'].to_look], [[{ task: '夏季海报' }], 1])
})
test('where a lookup itself names what was stopped, it names the work there, and only for whoever did it', async () => {
  const { h, one } = await poster(), { lin, zhou, yang, w } = h; await made(h, zhou, one, '春季海报', 'd-1'); await lin.yes('suspend_version', { ref: one, reason: 'wrong_content', why: WRONG }); w.advance(1)
  const s = (await zhou.call('suggest_assets', { task_kind: 'poster' }))['stopped']; assert.deepEqual([s.items[0].own_uses, s.items[0].own_work], [1, [{ task: '春季海报', delivery_id: 'd-1' }]]); assert.match(s.how, /work in hand/)
  const t = (await yang.call('suggest_assets', { task_kind: 'poster' }))['stopped']; assert.deepEqual([t.items[0].own_uses, t.items[0].own_work], [undefined, undefined]); assert.doesNotMatch(t.how, /work in hand|own_work/)
})
test('the names of the work take no card its place', async () => {
  const { h, one } = await poster(), { lin, zhou, yang, w } = h, { ref: good } = await lin.yes('prepare_share', way('poster', '字号怎么定', '标题最大')); for (const who of [zhou, yang]) for (const n of ['春季', '夏季', '秋季']) await made(h, who, one, `${n}海报要在三家门店里同时换上的那一批`)
  await lin.yes('suspend_version', { ref: one, reason: 'wrong_content', why: WRONG }); w.advance(1); const full = await yang.call('suggest_assets', { task_kind: 'poster' }), { stopped } = full; assert.deepEqual([full['cards'].map((c: Obj) => c['ref']), stopped.items[0].own_work.length], [[good], 3])
  const { own_work: _, ...bare } = stopped.items[0], size = estimateHigh(JSON.stringify({ stopped: { items: [bare], how: stopped.how.slice(0, stopped.how.indexOf(' own_work')) } })) + full['cards'][0].est_tokens.total
  const s = await zhou.call('suggest_assets', { task_kind: 'poster', budget_tokens: size + 20 }); assert.deepEqual([s['cards'].map((c: Obj) => c['ref']), s['stopped'].items], [[good], [bare]]); assert.doesNotMatch(s['stopped'].how, /own_work/)
})
test('with little room the names of the work go first, and what was wrong is still said; with less, only what was stopped and how much work used it', async () => {
  const h = await house(), { amy, w } = h, k = 'fees', p = price(k, '加急费 80 元', { title: '加急费' }), { ref: one } = await amy.yes('prepare_share', p), people = [h.zhou, h.yang, h.lin]
  for (const who of people) for (const n of ['春季海报', '夏季海报', '秋季海报']) await made(h, who, one, n, `${n.length}-${n === '春季海报' ? 1 : 2}`)
  w.advance(1); await amy.yes('prepare_share', then(p, one, '加急费 100 元', '成本算错了')); w.advance(1)
  const full = (await other(h.zhou))['attention'], size = estimateHigh(JSON.stringify({ attention: full })); assert.deepEqual([full.stopped[0].own_work.length, full.stopped[0].wrong, full.stopped[0].instead.says], [3, '成本算错了', '加急费 100 元'])
  const less = (await other(h.yang, { budget_tokens: 2 * size - 20 }))['attention']; assert.deepEqual([less.stopped[0].own_work, less.stopped[0].own_uses, less.stopped[0].wrong, less.stopped[0].instead.says], [undefined, 3, '成本算错了', '加急费 100 元']); assert.doesNotMatch(less.how, /own_work/)
  const { own_work: _, ...bare } = less.stopped[0], least = (await other(h.lin, { budget_tokens: 2 * estimateHigh(JSON.stringify({ attention: { ...less, stopped: [bare] } })) - 50 }))['attention']; assert.deepEqual(Object.keys(least.stopped[0]), ['ref', 'title', 'own_uses'])
})

test('names of work with one stopped version never cost what is said of another one that the person used', async () => {
  for (const [cards, stops, whole] of [[2, 2, true], [3, 1, false]] as const) {
    const h = await house(), { lin, amy, w } = h, stop: string[] = [], p = price('caption', '字幕放在画面下方三分之一处，留出商标的位置', { title: '字幕位置' })
    for (let n = 0; n < stops; n++) { stop.push((await lin.yes('prepare_share', way('poster', `海报怎么排${n}`, `贴左边${n}`)))['ref']); w.advance(1) }
    const { ref: caption } = await amy.yes('prepare_share', p); w.advance(1); for (const t of ['字号怎么定', '颜色怎么选', '留白怎么留'].slice(0, cards).map((x) => (whole ? x : `${x}，店里的大海报、手机上的小图和门口的灯箱分别怎么做，谁来看最后一遍，改了以后旧的那些怎么处理`))) { await lin.yes('prepare_share', way('poster', t, '先看一遍原稿，再按店里的尺寸定下来')); w.advance(1) }
    for (const [who, names] of [[h.zhou, LONG], [h.yang, SHORT]] as const) { for (const ref of stop) for (const n of names) await made(h, who, ref, n); await made(h, who, caption, '第三集') }
    for (const ref of stop) { await lin.yes('suspend_version', { ref, reason: 'wrong_content', why: '左边会被裁掉，门店里看不到价格' }); w.advance(1) }
    await amy.yes('prepare_share', then(p, caption, '字幕放在画面上方三分之一处，不要压住商标', '下方会被按钮挡住，客户看不见')); w.advance(1)
    const a = await h.zhou.call('suggest_assets', { task_kind: 'poster' }), b = await h.yang.call('suggest_assets', { task_kind: 'poster' }); assert.equal(a['cards'].length, cards); assert.ok(a['attention'], `${cards} cards: the notice is there`)
    const [x] = a['attention'].stopped; assert.deepEqual([x.wrong, !!x.instead?.says], ['下方会被按钮挡住，客户看不见', whole]); assert.deepEqual(bare(a['attention'].stopped), bare(b['attention'].stopped))
  }
})
test('nor do they cost a title to choose from, whether they stand beside what was stopped or in the notice', async () => {
  for (const notice of [false, true]) {
    const { h, one, replace } = await poster(), { lin, zhou, yang, w } = h
    for (let n = 0; n < 45; n++) await put(w, `m${n}@1`, { title: `门店第${n}种陈列方式怎么做才对`, applicability: { task_kinds: [`kind_${String.fromCharCode(97 + n % 26)}${String.fromCharCode(97 + Math.floor(n / 26))}`], markets: ['*'], languages: ['*'] } } as never)
    for (const [who, names] of [[zhou, LONG], [yang, SHORT]] as const) for (const n of names) await made(h, who, one, n)
    if (notice) await replace(); else { await lin.yes('suspend_version', { ref: one, reason: 'wrong_content', why: WRONG }); w.advance(1) }
    for (const budget of [{}, { budget_tokens: 1000 }]) { const a = await other(zhou, budget), b = await other(yang, budget); assert.deepEqual([a['titles'].items.length, a['titles'].more], [b['titles'].items.length, b['titles'].more]); if (!('budget_tokens' in budget)) assert.ok(a[notice ? 'attention' : 'stopped']); h.w.advance(2 * DAY) }
  }
})
test('the shortest answer of a person is kept as they gave it; what colleagues read still has to say something', async () => {
  const { h, one } = await poster(), { zhou, mei, w } = h, use_id = await made(h, zhou, one, '第七集海报'), a = await corrected(h, one, 'overlap', '重叠已经改好')
  for (const note of ['没问题', '改了', 'OK']) { const check = (await zhou.call('my_affected_uses'))['to_recheck'][0].corrections[0].check; await zhou.call('record_follow_up', { use_id, checks: [check], result: note === '改了' ? 'corrected' : 'no_impact', note }); assert.equal((await rows(h)).at(-1)!['note'], note) }
  const { check } = (await zhou.call('my_affected_uses'))['to_recheck'][0].corrections[0]; for (const note of ['', '  ', '无']) await assert.rejects(zhou.call('record_follow_up', { use_id, checks: [check], result: 'no_impact', note }), /INVALID/)
  w.advance(31 * DAY); await assert.rejects(mei.call('record_follow_up', { issue_id: a, result: 'held', note: '没问题' }), /INVALID/); assert.equal((await mei.call('record_follow_up', { issue_id: a, result: 'held', note: '用了四次，没有再出现' }))['status'], 'closed')
})
test('one answer for all work with a version says what else of that work stays open, and settles none of it', async () => {
  const { h, one, replace } = await poster(), { zhou } = h, ids = [await made(h, zhou, one, '春季海报'), await made(h, zhou, one, '夏季海报')]; await corrected(h, one, 'overlap', '重叠已经改好'); await corrected(h, one, 'too_wide', '行宽已经改好'); await replace()
  const mine = await zhou.call('my_affected_uses'); assert.match(mine['looked_how'], /to_recheck[^.]*for each use/); const all = { checks: [mine['uses'][0].not_looked_at.check], result: 'no_impact', note: '两张都看过了，没问题' }
  const done = await zhou.call('record_follow_up', all); assert.deepEqual([done['covered'], done['still_open']], [2, 4]); const after = await zhou.call('my_affected_uses'); assert.ok(after['to_recheck'].every((u: Obj) => u['corrections'].every((c: Obj) => c['looked_at'] === null)))
  for (const use_id of ids) await zhou.call('record_follow_up', { use_id, checks: after['to_recheck'].find((u: Obj) => u['use_id'] === use_id).corrections.map((c: Obj) => c['check']), result: 'no_impact', note: '两张都看过了，没问题' })
  assert.equal((await zhou.call('my_affected_uses'))['looked_how'], undefined); const x = await poster(); for (const n of ['春季海报', '夏季海报']) await made(x.h, x.h.zhou, x.one, n); await x.replace()
  const only = await x.h.zhou.call('record_follow_up', { ...all, checks: [(await x.h.zhou.call('my_affected_uses'))['uses'][0].not_looked_at.check] }); assert.deepEqual([only['covered'], only['still_open']], [2, undefined])
})
test('where the person only said that they looked, or that it is wrong and not changed yet, the answer says what to do with it', async () => {
  const { h, one } = await poster(), { zhou } = h; await made(h, zhou, one, '第七集海报'); await corrected(h, one, 'overlap', '重叠已经改好'); await corrected(h, one, 'too_wide', '行宽已经改好')
  const how = (await zhou.call('my_affected_uses'))['looked_how'] as string; assert.match(how, /only say that they looked[^.]*ask[^.]*what they found/); assert.match(how, /not changed yet[^.]*keep nothing[^.]*stays open/)
})
test('two pieces of work under the same name and delivery are told apart by their project, and only such are', async () => {
  const { h, one, replace } = await poster(), { zhou } = h; for (const [project, delivery_id] of [['甲店', 'd1'], ['乙店', 'd1'], ['乙店', 'd2']]) { h.w.advance(1); await zhou.call('report_use', { explicit: true, ref: one, purpose: 'internal_production', task_alias: '海报', delivery: { project, delivery_id, revision: 1 } }) }
  await replace(); const want = [{ task: '海报', delivery_id: 'd2' }, { task: '海报', delivery_id: 'd1', project: '乙店' }, { task: '海报', delivery_id: 'd1', project: '甲店' }], [x] = (await other(zhou))['attention'].stopped; assert.deepEqual([x.own_uses, x.own_work], [3, want]); assert.deepEqual((await zhou.waits('stopped_use'))[0]!['own_work'], want)
  const y = await poster(); for (const project of ['甲店', '乙店']) { y.h.w.advance(1); await y.h.zhou.call('report_use', { explicit: true, ref: y.one, purpose: 'internal_production', task_alias: '海报', delivery: { project, delivery_id: 'd1', revision: 1 } }) }
  await y.h.lin.yes('suspend_version', { ref: y.one, reason: 'wrong_content', why: WRONG }); y.h.w.advance(1); assert.deepEqual((await y.h.zhou.call('suggest_assets', { task_kind: 'poster' }))['stopped'].items[0].own_work, want.slice(1))
})
