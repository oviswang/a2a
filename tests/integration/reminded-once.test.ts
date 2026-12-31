/** One thing that happened is told once without being asked, whichever way it is told: by the recurring look or beside a lookup. And what no longer matters is not told at all. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeAskColleagues } from '#domain/connect.ts'
import { put, submit } from './assets-fixtures.ts'
import type { Session } from '../harness.ts'
import { about, next, office, price, type Obj } from './office.kit.ts'

const { w, amy, mei, someone, leaves, answer, receipt, row, heard, on } = await office(), HOUR = 60, DAY = 24 * HOUR
await changeAskColleagues(w.env, mei.user, 'studio', true)
let n = 0
const kind = (): string => `once_${n += 1}`
const look = async (s: Session): Promise<Obj[]> => (await s.call('list_waiting', { scheduled: true })).items
/** The day of somebody who has a recurring look every morning and one piece of work an hour later. What was told, as `day look` and `day work`. */
async function days(s: Session, count: number, { task = 'studio_day', looks = true, each }: { task?: string; looks?: boolean; each?: (day: number) => Promise<unknown> } = {}): Promise<string[]> {
  const told: string[] = []
  for (let d = 0; d < count; d++) {
    await each?.(d); w.advance(14 * HOUR)
    if (looks) for (const x of await look(s)) told.push(`${d} look ${x['kind']}`)
    w.advance(HOUR); const { attention: a } = await s.call('suggest_assets', { task_kind: task }); if (a) told.push(`${d} work${a.requests ? ' requests' : ''}${a.request_replies ? ' request_replies' : ''}${a.replies ? ' replies' : ''}`)
    w.advance(9 * HOUR)
  }
  return told
}
const asks = async (s: Session, input: Obj): Promise<string> => { const p = await s.call('ask_colleague', input); await s.approve(p.intent_id); return (await s.call('ask_colleague', {}, { intentId: p.intent_id })).request_id }
const agrees = async (s: Session, id: string): Promise<void> => { const d = await w.session(s.user.slice(5), 'codex', 'studio'); await d.confirmed('answer_request', { request_id: id, version: (await w.sql('SELECT version FROM requests WHERE request_id=$1', [id]))[0].version, outcome: 'agreed' }) }
await submit(amy, price('studio_day', '场地费每天 80 元'))

test('an answer to a question: the look tells it, and the work an hour later does not', async () => {
  const lin = await someone(), k = kind(); await look(lin); const id = await leaves(lin, k, '急单另收多少？'), told = await days(lin, 4, { each: async (d) => { if (d === 1) await answer(amy, id, 1, { outcome: 'no_conclusion', text: '还没有定' }) } })
  assert.deepEqual(told, ['1 look own_answer']); assert.deepEqual(await heard(lin), [], 'nor does it wait for them any more')
  await answer(amy, id, (await row(id))['version'], { outcome: 'no_conclusion', text: '下周定' }); w.advance(1); const [x] = await heard(lin); assert.deepEqual([x!['answer'], x!['answer_text']], ['目前还没有现成的方法。', '下周定'], 'with what was answered, so that nobody has to ask for it')
})
test('an answer that was read already is not told beside the next lookup', async () => {
  const lin = await someone(), id = await leaves(lin, kind(), '急单另收多少？'); await answer(amy, id, 1, { outcome: 'decided', text: '这次免收' }); w.advance(1); await receipt(lin, id); w.advance(1)
  assert.deepEqual(await days(lin, 2, { looks: false }), [])
})
test('without a look the lookup tells an answer, once', async () => {
  const lin = await someone(), id = await leaves(lin, kind(), '急单另收多少？'); await answer(amy, id, 1, { outcome: 'decided', text: '这次免收' }); assert.deepEqual(await days(lin, 4, { looks: false }), ['0 work replies'])
  await answer(amy, id, (await row(id))['version'], { outcome: 'decided', text: '还是要收' }); assert.deepEqual(await days(lin, 2, { looks: false }), ['0 work replies'], 'and a changed answer as well')
})
test('what became of a request is told once, and whoever is asked is reminded after three days and then every week', async () => {
  const lin = await someone(), yang = await someone(); await look(lin); await look(yang); let id = ''
  const mine = await days(lin, 6, { each: async (d) => { if (d === 0) id = await asks(lin, { to: yang.user, text: '样片 C 你能周五交吗？' }); if (d === 2) await agrees(yang, id) } }); assert.deepEqual(mine, ['2 look own_request'])
  const kim = await someone(), zoe = await someone(); await look(zoe); await asks(kim, { to: zoe.user, text: '海报你能负责吗？' }); assert.deepEqual(await days(zoe, 11), ['0 look request', '3 look request', '10 look request'])
})
test('the same without a look, also where the lookups find nothing', async () => {
  for (const task of ['studio_day', 'nothing_here']) {
    const lin = await someone(), yang = await someone(), id = await asks(lin, { to: yang.user, text: `样片 ${task} 你能周五交吗？` })
    assert.deepEqual(await days(yang, 11, { looks: false, task }), ['0 work requests', '3 work requests', '10 work requests'], task); await agrees(yang, id); assert.deepEqual(await days(lin, 5, { looks: false, task }), ['0 work request_replies'], task); assert.deepEqual(await days(yang, 2, { looks: false, task }), [])
  }
})
test('once the date has passed it is said, and whoever was asked is not reminded any more', async () => {
  const lin = await someone(), yang = await someone(); await look(yang); const id = await asks(lin, { to: yang.user, text: '周末的场地你能去看吗？', answer_by: new Date(+w.clock + 2 * 86_400_000).toISOString() })
  assert.deepEqual(await days(yang, 9), ['0 look request', '1 look request'], 'the second time on its last day'); assert.deepEqual(await days(yang, 9, { looks: false }), [])
  const [x] = (await yang.call('list_waiting')).items.filter((i: Obj) => i['ref'] === id); assert.match(x['why'], /请你决定。说好的时间已经过了，仍然可以答复$/)
})
test('an unread answer is told although its version ended and they had used that one', async () => {
  const lin = await someone(), k = kind(), p = price(k, '80 元'), { ref } = await submit(amy, p); await look(lin); await lin.call('report_use', { ref, purpose: 'internal_production', task_alias: 'demo-price', explicit: true })
  const id = await leaves(lin, k, '周末也一样吗？'); await answer(amy, id, 1, { outcome: 'already_answered', ref, text: '周末也一样，按这个收。' }); w.advance(1); const two = await submit(amy, next(p, ref, '95 元')); w.advance(1)
  const [x, ...more] = await look(lin); assert.ok(x); assert.deepEqual([x['kind'], more], ['stopped_use', []], 'one matter, one item'); assert.match(x['why'], /已经停用.*有答复了/); assert.match(x['url'], new RegExp(`question/${id}`)); assert.match(x['answer'], /不再有效。现在请用/); assert.equal(x['answer_text'], undefined, 'an old figure never stands without what holds now'); assert.equal(x['instead'].ref, two.ref)
  w.advance(1); await receipt(lin, id); assert.deepEqual(await heard(lin), [], 'read once, the end of the version is told only as that of what they used')
})
test('a better way is told to nobody who did not ask, a changed fact is, and nothing for ever', async () => {
  const lin = await someone(), k = kind(), a = k.replace('_', '-'), ref = await put(w, `${a}@1`, { about: about(k) }), id = await leaves(lin, k, '怎么断行？'); await answer(amy, id, 1, { outcome: 'already_answered', ref }); await look(lin); w.advance(1); await receipt(lin, id)
  for (const v of [2, 3]) { w.advance(DAY); await put(w, `${a}@${v}`, { about: about(k) }); assert.deepEqual(await look(lin), []); assert.deepEqual(await heard(lin), []) }
  assert.equal((await receipt(lin, id))['instead'].ref, `${a}@3`, 'whoever looks at the answer finds it')
  const kim = await someone(), p = price(kind(), '80 元'), one = await submit(amy, p), old = await leaves(kim, p['applicability'].task_kinds[0], '多少钱？'); await answer(amy, old, 1, { outcome: 'already_answered', ref: one.ref }); w.advance(1); await receipt(kim, old)
  const plain = { ...next(p, one.ref, '88 元'), stops_base: undefined }, two = await submit(amy, plain); w.advance(1); const [x] = await heard(kim); assert.deepEqual([x?.['ref'], x?.['instead'].ref], [old, two.ref]); assert.match(x!['why'], /新版本/); await receipt(kim, old)
  w.advance(200 * DAY); const again = await on(kim.user.slice(5)); await submit(await on('amy', 'codex'), next(p, two.ref, '95 元')); w.advance(1); assert.deepEqual(await heard(again), [])
})
