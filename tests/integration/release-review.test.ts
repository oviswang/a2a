/** What a review of the whole release found: one matter is told once, in words that are true of it, whichever way it is told, and it is not kept up when there is nothing left to do about it. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { submit } from './assets-fixtures.ts'
import type { Session } from '../harness.ts'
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
