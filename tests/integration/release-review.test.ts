/** What a review of the whole release found: one matter is told once, in words that are true of it, whichever way it is told, and it is not kept up when there is nothing left to do about it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { share, submit } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { startTestService } from '#service/testing.ts'
import { tell } from '#service/answers.ts'
import { main, readerOf } from './every-page.kit.ts'
import { next, office, price, type Obj } from './office.kit.ts'

const { w, amy, someone, leaves, answer, receipt, heard } = await office(), HOUR = 60, DAY = 24 * HOUR
let n = 0
const kind = (): string => `review_${n += 1}`
await submit(amy, price('any_day', '场地费每天 80 元'))
const look = async (s: Session, more: Obj = {}): Promise<Obj> => s.call('list_waiting', { scheduled: true, ...more }), told = async (s: Session): Promise<Obj[]> => (await look(s)).items
/** So many working days: a look in the morning where they have one, and a piece of work an hour later. What was told, by day. */
async function days(s: Session, count: number, looks = true): Promise<string[]> {
  const out: string[] = []
  for (let d = 0; d < count; d++) {
    w.advance(DAY - HOUR); if (looks) for (const x of await told(s)) out.push(`${d} look ${x['kind']}`)
    w.advance(HOUR); const { attention: a } = await s.call('suggest_assets', { task_kind: 'any_day' }); if (a) out.push(`${d} work ${a.message}`)
  }
  return out
}
const uses = async (s: Session, ref: string, piece = 'k1'): Promise<string> => (await s.call('report_use', { ref, purpose: 'internal_production', task_alias: 'quote', explicit: true, delivery: { project: 'story', delivery_id: piece, revision: 1 } })).use_id
const own = async (s: Session, use_id: string): Promise<Obj> => (await s.call('my_affected_uses', { use_id })).uses.flatMap((u: Obj) => u['own_uses'])[0]
const says = async (s: Session, use_id: string, result: string, more: Obj = {}): Promise<Obj> => s.call('record_follow_up', { use_id, result, note: '对照过了', checks: [(await own(s, use_id))['check']], ...more })
/** A price that somebody used for real work. */
async function priced(s: Session): Promise<{ p: Obj; ref: string; use: string; k: string }> { const k = kind(), p = price(k, '80 元'), { ref } = await submit(amy, p), use = await uses(s, ref); w.advance(1); return { p, ref, use, k } }
/** An ordinary method, used first and held by one word that it is wrong. */
const method = (k: string): Obj => ({ ...share('skill', { title: `${k} 导出`, export_allowed: false, origin: undefined }), applicability: { task_kinds: [k], markets: ['*'], languages: ['*'] } })
const WORDING = { stops_base: { why: '只改了标题', past_work: 'not_affected' } }, STOPPED = /不能继续使用/

test('a day set for looking again is told once by the look, and beside no lookup that a version must not be used', async () => {
  const s = await someone(), { p, ref, use } = await priced(s); await look(s); await submit(amy, next(p, ref, '100 元')); await told(s)
  await says(s, use, 'cannot_tell', { look_again: new Date(+w.clock + 3 * 86_400_000).toISOString().slice(0, 10) })
  assert.deepEqual(await days(s, 9), ['2 look stopped_use'])
})
test('a stopped version is told once: not beside work when the look told it, once without a look, and again only when another one is stopped', async () => {
  const s = await someone(), { p, ref } = await priced(s); await look(s); await submit(amy, next(p, ref, '100 元')); assert.deepEqual(await days(s, 8), ['0 look stopped_use'])
  const k = await someone(), q = await priced(k), two = (await submit(amy, next(q.p, q.ref, '100 元'))).ref, first = await days(k, 8, false); assert.equal(first.length, 1); assert.match(first[0]!, /^0 work .*1 个版本/)
  await uses(k, two, 'k2'); await submit(amy, next(q.p, two, '110 元')); const again = await days(k, 8, false); assert.equal(again.length, 1); assert.match(again[0]!, STOPPED)
})
test('where only the wording changed and the new version can be used, nobody hears of it, and who asks reads nothing about wrong content', async () => {
  const s = await someone(), { p, ref } = await priced(s); await look(s); await submit(amy, { ...next(p, ref, '80 元'), title: '加急的费用，新标题', ...WORDING })
  assert.deepEqual(await days(s, 8), []); assert.ok(!(await s.call('list_waiting')).items.some((x: Obj) => x['ref'] === `asset:${ref}`), 'nothing is to be done about it')
  const u = (await s.call('my_affected_uses')).uses.find((x: Obj) => x['ref'] === `asset:${ref}`); assert.equal(u.past_work, 'not_affected'); assert.doesNotMatch(u.message, /有误|错/)
})

/** A question, its answer by a rule, and that rule used for real work. */
async function answered(s: Session, more: { read?: boolean; used?: boolean } = {}): Promise<{ p: Obj; ref: string; id: string; k: string }> {
  const k = kind(), p = price(k, '海报改一次 30 元'), id = await leaves(s, k, `${k}，海报改一次多少钱？`), { ref } = await submit(amy, p); await answer(amy, id, 1, { outcome: 'already_answered', ref }); w.advance(1)
  return { p, ref, id, k, ...more }
}
test('whoever heard an answer from the look and used the rule hears of its replacement once, in one item, and not that there is an answer', async () => {
  const s = await someone(); await look(s); const { p, ref, id } = await answered(s); assert.deepEqual((await told(s)).map((x) => [x['kind'], x['ref']]), [['own_answer', id]]); await s.call('get_version', { ref }); await uses(s, ref); w.advance(DAY)
  const two = (await submit(amy, next(p, ref, '海报改一次 40 元'))).ref; w.advance(1); const [x, ...more] = await told(s); assert.deepEqual([more, x!['kind'], x!['instead'].ref], [[], 'stopped_use', two]); assert.doesNotMatch(x!['why'], /有答复了/)
  w.advance(DAY); assert.deepEqual(await told(s), []); w.advance(DAY); assert.deepEqual(await told(s), [])
})
test('whoever used the version before the one that answered them hears once of what holds now', async () => {
  const s = await someone(), k = kind(), p = price(k, '30 元'), one = (await submit(amy, p)).ref; await look(s); await uses(s, one); w.advance(1); const two = (await submit(amy, next(p, one, '35 元'))).ref; await told(s); w.advance(DAY)
  const id = await leaves(s, k, '现在多少钱？'); await answer(amy, id, 1, { outcome: 'already_answered', ref: two }); w.advance(1); assert.equal((await told(s)).length, 1); w.advance(DAY); const three = (await submit(amy, next(p, two, '40 元'))).ref; w.advance(1)
  assert.deepEqual((await told(s)).map((x) => x['instead'].ref), [three]); w.advance(DAY); assert.deepEqual(await told(s), [])
})
test('an answer that the look told is heard: it waits for nobody, and once it is corrected they read that it no longer holds, and what does', async () => {
  const s = await someone(); await look(s); const { p, ref, id } = await answered(s), [first] = await told(s); assert.match(first!['why'], /有答复了/); assert.deepEqual(await heard(s), [], 'nothing is left to do about it')
  w.advance(DAY); assert.deepEqual(await told(s), []); w.advance(DAY); const two = (await submit(amy, next(p, ref, '海报改一次 40 元'))).ref; w.advance(1)
  const [x] = await told(s); assert.deepEqual([x!['kind'], x!['ref'], x!['instead'].ref, x!['instead'].says], ['own_answer', id, two, '海报改一次 40 元']); assert.match(x!['why'], /不再有效/); assert.doesNotMatch(x!['why'], /有答复了/)
  assert.equal((await receipt(s, id))['instead'].says, '海报改一次 40 元')
})
test('an answer from the look that got lost can still be fetched, also with what it said of an answer', async () => {
  const s = await someone(); await look(s); const { id } = await answered(s); await told(s); w.advance(1); const { just_told: j } = await look(s); assert.equal(j.count, 1); assert.deepEqual((await look(s, { cursor: j.cursor })).items.map((x: Obj) => x['ref']), [id])
})
test('a limit counts items: a version with several reasons is one, told whole, and so it is counted afterwards', async () => {
  const s = await someone(), { ref, use, p } = await priced(s), more = await uses(s, ref, 'k3'); await uses(s, ref, 'k4'); await look(s); const d = await w.session('amy', 'codex', 'studio'); await d.call('suspend_version', { ref, reason: 'wrong_content', why: '费用不对' })
  await says(s, use, 'cannot_tell', { look_again: new Date(+w.clock + 86_400_000).toISOString().slice(0, 10) }); await says(s, more, 'cannot_tell'); w.advance(2 * DAY); await submit(amy, next(p, ref, '100 元')); w.advance(1)
  const a = await look(s, { limit: 1 }); assert.deepEqual([a.items.length, a.has_more, a.items[0].ref], [1, false, `asset:${ref}`]); assert.match(a.items[0].why, /做完的工作用过它.*到了你定的日子/); assert.equal((await look(s, { limit: 1 })).just_told.count, 1)
})

test('one wrong method is one thing to look at: a doubt that was settled is no correction, and what is said of it is what its author wrote', async () => {
  const s = await someone(), lin = await someone(), k = kind(), p: Obj = { ...price(k, ''), ...method(k) }, { ref } = await submit(lin, p); await look(s); const use = await uses(s, ref); await s.call('give_feedback', { use_id: use, outcome: 'wrong', note: '边角糊了' }); w.advance(DAY); assert.deepEqual(await told(s), [], 'they said so themselves')
  await submit(lin, { ...next(p, ref, ''), details: p['details'], payload: { ...p['payload'], steps: '导出 1080p，码率 12M' }, stops_base: { why: '码率太低会糊' } }); w.advance(1); assert.deepEqual((await told(s)).map((x) => x['kind']), ['stopped_use'])
  const all = await s.call('my_affected_uses'); assert.deepEqual([all.to_recheck, all.uses.length], [[], 1]); assert.equal((await s.call('my_feedback_receipts')).receipts[0].changed, '码率太低会糊')
  await says(s, use, 'corrected'); assert.ok(!(await s.call('list_waiting')).items.some((x: Obj) => ['recheck', 'stopped_use'].includes(x['kind'])))
})
test('the page of a question says what holds now in full, and names a language in words; in English no Chinese is left in what an agent reads', async () => {
  const s = await someone(), k = kind(), p = price(k, '海报改一次 30 元'), id = await leaves(s, k, '海报改一次多少钱？', { language: 'zh' }), { ref } = await submit(amy, p); await answer(amy, id, 1, { outcome: 'already_answered', ref }); await submit(amy, next(p, ref, '海报改一次 40 元'))
  const service = await startTestService(w); try { const page = main(await (await readerOf(service, 'zh')(s.user.slice(5))).open(`/do/question/${id}`)); assert.match(page, /海报改一次 40 元/); assert.match(page, /中文/); assert.doesNotMatch(page, />zh</) } finally { await service.close() }
  for (const [notice, by] of [['已经生效。同事会看到：由负责人本人确认，没有第二个人检查过。', 'Confirmed by'], ['负责人已经确认，现在已经生效。同事会看到：同事提出，由负责人确认，没有经过独立检查。', 'A colleague proposed it']]) { const en = tell(`${notice}在这里查看：https://a2a.test/do/proposal/sub_1`)!; assert.match(en, new RegExp(by!)); assert.doesNotMatch(en, /\p{Script=Han}/u) }
})
test('one answer covers all finished work with one version, in one call and only as it was shown', async () => {
  const s = await someone(), { p, ref } = await priced(s); for (let i = 0; i < 6; i++) await uses(s, ref, `q${i}`); w.advance(1); await submit(amy, next(p, ref, '100 元')); const read = async (): Promise<Obj> => (await s.call('my_affected_uses')).uses.find((u: Obj) => u['ref'] === `asset:${ref}`), u = await read()
  assert.equal(u['not_looked_at'].count, 7); const all = { result: 'no_impact', note: '报价都是当天的价，不用改', checks: [u['not_looked_at'].check] }; await rejects((await someone()).call('record_follow_up', all), 'PRECONDITION')
  const done = await s.call('record_follow_up', all); assert.deepEqual([done.answered_versions, done.covered, done.use_id], [[`asset:${ref}`], 7, undefined]); assert.ok((await read())['own_uses'].every((x: Obj) => x['looked_at'].result === 'no_impact')); assert.equal((await read())['not_looked_at'], undefined)
  assert.ok(!(await s.call('list_waiting')).items.some((x: Obj) => x['kind'] === 'stopped_use')); await rejects(s.call('record_follow_up', all), 'PRECONDITION')
  const two = await someone(), q = await priced(two); await uses(two, q.ref, 'b2'); await submit(amy, next(q.p, q.ref, '100 元')); const v = (await two.call('my_affected_uses')).uses[0]; await says(two, q.use, 'corrected'); await rejects(two.call('record_follow_up', { ...all, checks: [v.not_looked_at.check] }), 'PRECONDITION')
})
