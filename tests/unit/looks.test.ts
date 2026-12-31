/** What the recurring look keeps and tells again, by itself: who told a decision, a deadline that comes near, batches of one moment. No database, so many days go by at once. The way through the service is in tests/integration/reminders*.test.ts. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toTell, type Told, type Waiting } from '#domain/reminders.ts'
import type { Ctx } from '#core/types.ts'

const HOUR = 3_600_000, START = Date.parse('2026-12-24T08:00:00Z')
/** The one row of `reminders` of one person in one organization. */
const office = (seen: string[] = []) => {
  const o = { seen, joined: 1, stopped: false, hour: 0,
    look: (who: string, now: Waiting[], more: { limit?: number; complete?: boolean; again?: string } = {}): Promise<Told | null> => {
      const tx = { one: async (sql: string) => (sql.includes('writes_stopped') ? { yes: o.stopped } : sql.includes('joined_at') ? { joined_at: new Date(o.joined) } : { seen: o.seen }), run: async (_: string, [, lines]: [string, string[]]) => { o.seen = lines; return 1 } }
      return toTell({ tx, user: { id: 'me' }, connection: { id: who }, now: new Date(START + o.hour * HOUR) } as unknown as Ctx, now, () => false, more.limit ?? 20, more.complete ?? true, more.again)
    },
    tells: async (who: string, now: Waiting[], more = {}): Promise<string[]> => [...(await o.look(who, now, more))!.tell] }
  return o
}
const mine = (key: string, more: Partial<Waiting> = {}): Waiting => ({ key, mark: 0, theirs: true, ...more })

test('a decision that one agent told is told once by each other agent of the person, from twelve hours later, and they never answer one another', async () => {
  const o = office(), all = [mine('proposal:a'), { key: 'check:b', mark: 0, theirs: false }], heard: string[] = []; assert.deepEqual(await o.tells('claude', all), ['proposal:a', 'check:b'])
  o.hour = 11 / 60; assert.deepEqual(await o.tells('codex', all), []); o.hour = 11.9; assert.deepEqual(await o.tells('codex', all), [])
  o.hour = 24; const next = (await o.look('codex', all))!; assert.deepEqual([[...next.tell], [...next.open], next.changed.size], [['proposal:a'], ['proposal:a'], 0])
  // Both look morning and evening until the third day, when it is due for whoever comes first; then once a week.
  for (o.hour = 24.1; o.hour < 24 * 18; o.hour += 12) for (const who of ['claude', 'codex']) if ((await o.tells(who, all)).length) heard.push(`${who} ${Math.floor(o.hour / 24)}`)
  assert.deepEqual(heard, ['claude 3', 'claude 10', 'claude 17'])
})
test('three agents: each tells it once, never two of them within twelve hours', async () => {
  const o = office(), all = [mine('proposal:a')], heard: string[] = []; for (; o.hour < 71; o.hour += 6) for (const who of ['one', 'two', 'three']) if ((await o.tells(who, all)).length) heard.push(`${who} ${o.hour}`)
  assert.deepEqual(heard, ['one 0', 'two 12', 'three 24'])
})
test('changed by a colleague: it starts anew for every agent; done and back again as well', async () => {
  const o = office(), a = mine('proposal:a'); await o.tells('claude', [a]); o.hour = 12; assert.deepEqual(await o.tells('codex', [a]), ['proposal:a']); o.hour = 13
  const later = { ...a, mark: 1 }, changed = (await o.look('codex', [later]))!; assert.deepEqual([...changed.changed], ['proposal:a']); o.hour = 14; assert.deepEqual(await o.tells('claude', [later]), []); o.hour = 25; assert.deepEqual(await o.tells('claude', [later]), ['proposal:a']); o.hour = 40; assert.deepEqual(await o.tells('codex', [later]), [])
  await o.tells('codex', []); assert.ok(!o.seen.some((x) => x.includes('proposal:a') && !x.startsWith('batch|'))); assert.deepEqual(await o.tells('codex', [later]), ['proposal:a'])
})
test('who told it stays known while not everything can be looked at, and for what does not fit', async () => {
  const o = office(), a = mine('proposal:a'), b = mine('proposal:b'); await o.tells('claude', [a, b]); o.hour = 1; await o.tells('claude', [], { complete: false }); o.hour = 12
  assert.deepEqual(await o.tells('codex', [a, b], { limit: 1 }), ['proposal:a']); assert.deepEqual(await o.tells('codex', [a, b], { limit: 1 }), ['proposal:b']); assert.deepEqual(await o.tells('codex', [a, b]), []); o.hour = 30; assert.deepEqual([await o.tells('claude', [a, b]), await o.tells('codex', [a, b])], [[], []])
})
test('what an older service kept does not say who told it: no other agent repeats it before the third day', async () => {
  for (const kept of ['proposal:a', 'proposal:a#d0', `proposal:a#d0@${START}`]) { const o = office([kept]), a = mine('proposal:a'); for (const who of ['claude', 'codex']) for (o.hour = 1; o.hour < 70; o.hour += 12) assert.deepEqual(await o.tells(who, [a]), [], kept) }
})
test('a deadline that is less than a day away: told once more, once, whichever agent looks', async () => {
  const o = office(), a = mine('request:a', { by: new Date(START + 60 * HOUR) }), far = mine('request:b', { by: new Date(START + 500 * HOUR) }), all = [a, far, { ...a, key: 'request:c', theirs: false }]
  assert.equal((await o.tells('claude', all)).length, 3); o.hour = 35; assert.deepEqual(await o.tells('claude', all), []); o.hour = 37; const near = (await o.look('claude', all))!; assert.deepEqual([[...near.tell], [...near.open]], [['request:a'], ['request:a']])
  for (const h of [37.1, 45, 48]) { o.hour = h; assert.deepEqual(await o.tells('claude', all), [], String(h)) }
  // First heard within the last day: no second time. Not heard since then, because nobody looked at the weekend: still told.
  const late = office(), soon = mine('request:a', { by: new Date(START + 20 * HOUR) }); await late.tells('claude', [soon]); late.hour = 10; assert.deepEqual(await late.tells('claude', [soon]), [])
  const weekend = office(); await weekend.tells('claude', [a]); weekend.hour = 63; assert.deepEqual(await weekend.tells('claude', [a]), ['request:a']); weekend.hour = 64; assert.deepEqual(await weekend.tells('claude', [a]), [])
})
test('batches of the same moment have names of their own; those that were not fetched again are named until they are, or for ten minutes', async () => {
  const o = office(), all = ['a', 'b', 'c'].map((k) => mine(`proposal:${k}`)); for (const k of ['a', 'b', 'c']) assert.deepEqual(await o.tells('claude', all, { limit: 1 }), [`proposal:${k}`])
  const next = (await o.look('claude', all))!, { cursor, earlier } = next.before!; assert.equal(next.tell.size, 0); assert.equal(new Set([cursor, ...earlier!.map((x) => x.cursor)]).size, 3); assert.deepEqual(earlier!.map((x) => x.count), [1, 1])
  assert.deepEqual(await o.tells('claude', all, { again: earlier![0]!.cursor }), ['proposal:a']); assert.deepEqual(await o.tells('claude', all, { again: earlier![1]!.cursor }), ['proposal:b']); assert.deepEqual(await o.tells('claude', all, { again: cursor }), ['proposal:c'])
  const after = (await o.look('claude', all))!.before!; assert.deepEqual([after.cursor, after.earlier], [cursor, undefined], 'the last one stays, the fetched ones are done'); assert.deepEqual(await o.tells('claude', all, { again: earlier![0]!.cursor }), ['proposal:a'], 'that answer may have been lost as well')
  o.hour = 1; assert.equal((await o.look('claude', all))!.before, undefined); assert.equal(await o.look('claude', all, { again: cursor }), null); assert.ok(!o.seen.some((x) => x.startsWith('batch|')))
})
test('many pages of another agent do not push out what this one was told', async () => {
  const o = office(), all = Array.from({ length: 31 }, (_, i) => mine(`proposal:${i}`)); await o.tells('claude', all, { limit: 1 }); for (let i = 0; i < 30; i++) await o.tells('codex', all, { limit: 1 })
  assert.deepEqual(await o.tells('claude', all, { again: (await o.look('claude', all))!.before!.cursor }), ['proposal:0']); assert.ok(o.seen.filter((x) => x.startsWith('batch|')).length <= 11, 'and it does not grow without end')
})
test('a time is no name for a batch any more: what an older service gave is refused, not answered with another page', async () => {
  const o = office([`last|${START}|claude|proposal:a`, `last|${START}|claude|proposal:b`, 'proposal:a#d0@1', 'proposal:b#d0@1'].map((x) => x.replace('@1', `@${START}`))), all = [mine('proposal:a'), mine('proposal:b')]
  assert.equal(await o.look('claude', all, { again: String(START) }), null); const next = (await o.look('claude', all))!; assert.equal(next.tell.size, 0); assert.equal(next.before?.count, 1, 'that something was told a moment ago is still said')
  await o.tells('claude', [...all, mine('proposal:c')]); assert.notEqual((await o.look('claude', all))!.before!.cursor, String(START)); assert.equal(o.seen.filter((x) => x.startsWith('last|')).length, 2, 'kept as they are for as long as the older service would, should it come back')
})
test('while nothing may be written a batch can still be fetched, and nothing is kept', async () => {
  const o = office(), all = [mine('proposal:a')]; await o.tells('claude', all); o.stopped = true; const was = [...o.seen], cursor = (await o.look('claude', all))!.before!.cursor; assert.deepEqual(await o.tells('claude', all, { again: cursor }), ['proposal:a']); assert.deepEqual(o.seen, was)
})
test('Friday and Monday, one agent at eight and one at nine: heard once on Monday, then a week later; no two tellings within twelve hours, whatever the hours they look at', async () => {
  const run = async (hours: Record<string, number>, days: number, more: Partial<Waiting> = {}, step = 24) => { const o = office(), all = [mine('proposal:a', more)], heard: { who: string; at: number }[] = []; for (let d = 0; d < days; d += step / 24) for (const [who, h] of Object.entries(hours)) { o.hour = d * 24 + h; if (step === 24 && [1, 2].includes(d % 7)) continue; if ((await o.tells(who, all)).length) heard.push({ who, at: o.hour }) } return heard }
  // Day 0 is a Friday. Early has a first look that finds nothing yet, so the decision is told at nine.
  const o = office(), all = [mine('proposal:a')], heard: string[] = []; await o.tells('early', []); for (let d = 0; d < 14; d++) if (![1, 2, 8, 9].includes(d)) for (const [who, h] of [['early', 0], ['late', 1]] as const) if (d || who === 'late') { o.hour = d * 24 + h; if ((await o.tells(who, all)).length) heard.push(`${who} ${o.hour}`) }
  assert.deepEqual(heard, ['late 1', 'early 72', 'early 240'])
  for (const [a, b] of [[0, 0.5], [0, 11.9], [3, 1], [0.1, 0]] as const) for (const by of [undefined, 30, 48, 60, 71, 95, 200]) for (const step of [6, 13, 24]) {
    const all = await run({ a, b }, 21, by ? { by: new Date(START + by * HOUR) } : {}, step), times = all.map((x) => x.at); times.slice(1).forEach((x, i) => assert.ok(x - times[i]! >= 12, JSON.stringify({ a, b, by, step, all })))
  }
})
test('the same agent alone does not tell it just before the third day and once more on it', async () => {
  const o = office(), a = mine('proposal:a'); await o.tells('claude', [a]); o.hour = 71.9; assert.deepEqual(await o.tells('codex', [a]), ['proposal:a']); for (const h of [72.1, 73, 96, 200, 239.8]) for (const who of ['codex', 'claude']) { o.hour = h; assert.deepEqual(await o.tells(who, [a]), [], `${who} ${h}`) }
  o.hour = 240; assert.deepEqual(await o.tells('codex', [a]), ['proposal:a'], 'that was the repetition of the third day: from there on once a week')
})
test('told just before its last day begins: not again minutes later, but still once within that day', async () => {
  const o = office(), a = mine('request:a', { by: new Date(START + 48 * HOUR) }); await o.tells('claude', [a]); o.hour = 23.9; assert.deepEqual(await o.tells('codex', [a]), ['request:a']); for (const who of ['claude', 'codex']) for (const h of [24.1, 35.8]) { o.hour = h; assert.deepEqual(await o.tells(who, [a]), [], `${who} ${h}`) }
  o.hour = 36; assert.deepEqual(await o.tells('claude', [a]), ['request:a']); o.hour = 47; for (const who of ['claude', 'codex']) assert.deepEqual(await o.tells(who, [a]), [])
})
test('an answer that is fetched again comes whole, whatever the limit, so that nothing of it is forgotten', async () => {
  const o = office(), all = ['a', 'b', 'c', 'd'].map((k) => mine(`proposal:${k}`)); await o.tells('claude', all.slice(0, 3)); await o.tells('claude', all); const { earlier } = (await o.look('claude', all))!.before!
  const again = (await o.look('claude', all, { again: earlier![0]!.cursor, limit: 1 }))!; assert.deepEqual([[...again.tell], again.left], [['proposal:a', 'proposal:b', 'proposal:c'], 0])
})
test('an answer that is fetched again says what was told before, as it did the first time', async () => {
  const o = office(), a = mine('proposal:a'), b = mine('proposal:b'); await o.tells('claude', [a]); o.hour = 24; const first = (await o.look('codex', [a, b]))!; assert.deepEqual([[...first.tell], [...first.open]], [['proposal:b', 'proposal:a'], ['proposal:a']])
  const { cursor, count } = (await o.look('codex', [a, b]))!.before!; assert.equal(count, 2); for (let i = 0; i < 2; i++) { const again = (await o.look('codex', [a, b], { again: cursor }))!; assert.deepEqual([[...again.tell], [...again.open]], [[...first.tell], [...first.open]]) }
  const later = (await o.look('codex', [{ ...a, mark: 1 }, { ...b, theirs: false }], { again: cursor }))!; assert.deepEqual([...later.open], [], 'changed since then: not just what they know')
})
test('an older service told it in between and kept our lines: who told it is not known any more, so nobody says it twice', async () => {
  const o = office([`proposal:a#d0@${START + 72 * HOUR}r`, `who|proposal:a|claude@${START}`]), a = mine('proposal:a'); for (const h of [85, 100, 200]) for (const who of ['codex', 'claude']) { o.hour = h; assert.deepEqual(await o.tells(who, [a]), [], `${who} ${h}`) }
  assert.ok(!o.seen.some((x) => x.startsWith('who|'))); o.hour = 240; assert.deepEqual(await o.tells('codex', [a]), ['proposal:a']); o.hour = 252; assert.deepEqual(await o.tells('claude', [a]), ['proposal:a'], 'known again from here on')
})
test('a colleague changed it after the answer that was lost: fetched again it is not just still open, whoever has told the change since', async () => {
  const a = mine('conflict:a'), worse = { ...a, mark: 1 }, two = office(); await two.tells('claude', [a]); two.hour = 24; assert.deepEqual([...(await two.look('codex', [a]))!.open], ['conflict:a']); const { cursor } = (await two.look('codex', [a]))!.before!
  const open = async (): Promise<string[]> => { const r = (await two.look('codex', [worse], { again: cursor }))!; assert.deepEqual([...r.tell], ['conflict:a']); return [...r.open] }
  assert.deepEqual(await open(), []); assert.deepEqual([...(await two.look('claude', [worse]))!.changed], ['conflict:a']); assert.deepEqual(await open(), [], 'told by the other agent'); assert.deepEqual(await two.tells('codex', [worse]), [])
  // The same agent, two answers lost in a row: the first held what it was before, the second the change.
  const one = office(); await one.tells('claude', [a]); one.hour = 72; await one.tells('claude', [a]); await one.tells('claude', [worse]); const last = (await one.look('claude', [worse]))!.before!
  for (const again of [last.earlier![0]!.cursor, last.cursor]) assert.deepEqual([...(await one.look('claude', [worse], { again }))!.open], [])
  // Repeated as it is now, it is still open, also when it is fetched.
  one.hour = 144; assert.deepEqual([...(await one.look('claude', [worse]))!.open], ['conflict:a']); assert.deepEqual([...(await one.look('claude', [worse], { again: (await one.look('claude', [worse]))!.before!.cursor }))!.open], ['conflict:a'])
})
test('an answer that is fetched again says how much is still new, as the next look would tell it', async () => {
  const o = office(), all = ['a', 'b', 'c', 'd'].map((k) => mine(`proposal:${k}`)); await o.tells('claude', all, { limit: 1 }); const { cursor } = (await o.look('claude', all, { limit: 1 }))!.before!, left = async (now = all) => (await o.look('claude', now, { again: cursor }))!.left
  assert.equal(await left(), 2); assert.equal(await left([{ ...all[0]!, mark: 1 }, ...all.slice(1)]), 3, 'what changed since counts as well'); assert.equal(await left(all.slice(0, 2)), 0); assert.deepEqual(await o.tells('claude', all), ['proposal:c', 'proposal:d']); assert.equal(await left(), 0)
})
