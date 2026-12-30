/** Colleagues find a method by the name they use for the work, on every way to it, and a rule for one region never answers for another. Made-up people, names and regions. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { accept, approve, applicability, complete, judgeAll, put, submit } from './assets-fixtures.ts'
import { world, type Session, type World } from '../harness.ts'

type Obj = Record<string, any>
const ANY = { ...applicability, task_kinds: ['last_look'], languages: ['*'], markets: ['*'] }
async function house(...people: string[]): Promise<{ w: World; s: Session[] }> {
  const w = await world(); await judgeAll(w); w.env.orgLearning = 'on'; await w.sql('UPDATE orgs SET auto_suggest=true'); const s: Session[] = []
  for (const p of people) { await w.join(p, 'studio'); s.push(await w.connect(p, 'codex', { singleOrg: 'studio', autoLookup: true })) }
  return { w, s }
}
const ask = (s: Session, kind: string, more: Obj = {}): Promise<Obj> => s.call('leave_question', { task_kind: kind, text: `关于 ${kind} 的虚构问题`, ...more })
/** What each of the three ways leads to: asked for in words, looked up by the agent itself, and named before a question goes. */
const ways = async (s: Session, name: string): Promise<(string | null)[]> => { const found = (await s.call('search_assets', { query: name })).items.filter((x: Obj) => x.usable).map((x: Obj) => x.ref), cards = (await s.call('suggest_assets', { task_kind: name }) as Obj)['cards'].map((c: Obj) => c['ref']); return [found[0] ?? null, cards.length === 1 ? cards[0] : null, (await ask(s, name))['before_sending']?.method?.ref ?? null] }

for (const [name, other] of [['青柠验片', '雾灯封面'], ['moss_pass', 'tin_kettle']] as const) test(`a name of the house, ${name}: asked by one, kept by another, found by a third on all three ways, and by nobody before it is approved`, async () => {
  const { w, s: [ann, kim, lee] } = await house('ann', 'kim', 'lee'), ref = await put(w, 'final-look@1', { about: ANY }), mei = await w.session('mei', 'claude_code', 'studio'); await put(w, 'cover@1', { title: '封面检查', about: { ...ANY, task_kinds: ['cover_check'] } }); await w.join('rhea', 'studio', ['member', 'maintainer'])
  const p = await ask(ann!, name); await ann!.approve(p['intent_id']); const { question_id: id } = await ann!.call('leave_question', {}, { intentId: p['intent_id'] })
  const said = await mei.confirmed('handle_question', { question_id: id, version: 1, action: 'answer', ref, outcome: 'already_answered' }) as Obj; assert.match(said['not_found_under'].how, /applicability\.task_kinds[^]*exactly this work[^]*otherwise only in details\.search_words/)
  const about = { ...ANY, task_kinds: [...ANY.task_kinds, name] }, change = { baseline_ref: ref, payload: complete.skill.payload, details: complete.skill.details, applicability: about, counterexample: { input: `按“${name}”查找`, expected: '找到这个方法', observed: '找不到' }, expected_change: '补一个组织里常用的叫法', regression_refs: [], rollback_ref: ref, rollback_when: '找到它的人说不是同一类工作' }
  const sent = await submit(await w.session('kim', 'codex', 'studio'), change, 'propose_change'), nothing = [null, null, null]; assert.deepEqual(await ways(lee!, name), nothing); const { ref: next } = await accept(mei, sent.submission_id); assert.deepEqual(await ways(lee!, name), nothing, 'an old check does not count for the new version'); await approve(mei, await w.session('rhea', 'codex', 'studio'), next)
  assert.deepEqual(await ways(lee!, name), [next, next, next]); assert.deepEqual((await ways(lee!, 'last_look')).slice(1), [next, next], 'the old name still leads there'); assert.deepEqual((await ways(lee!, other)).slice(1), [null, null]); void kim
  await w.sql(`UPDATE asset_versions SET status='retired' WHERE asset_id='final-look' AND revision=2`); assert.ok(!(await ways(lee!, name)).includes(next))
})
test('a name that other work has already is only offered for the search, and one name for two methods singles out neither', async () => {
  const { w, s: [ann, lee] } = await house('ann', 'lee'), mei = await w.session('mei', 'claude_code', 'studio'), a = await put(w, 'grade@1', { title: '调色', about: { ...ANY, task_kinds: ['colour_grade'] } }); await put(w, 'packing@1', { title: '打包', about: { ...ANY, task_kinds: ['final_pass'] } })
  const said = async (kind: string): Promise<string> => { const p = await ask(ann!, kind); await ann!.approve(p['intent_id']); const { question_id: id } = await ann!.call('leave_question', {}, { intentId: p['intent_id'] }); return (await mei.confirmed('handle_question', { question_id: id, version: 1, action: 'answer', ref: a, outcome: 'already_answered' }) as Obj)['not_found_under'].how }
  assert.doesNotMatch(await said('Final Pass'), /task_kinds/); assert.doesNotMatch(await said('华南仓今晚能不能多订一些货请确认'), /task_kinds/, 'a sentence is no name')
  await put(w, 'second@1', { title: '另一种打包', about: { ...ANY, task_kinds: ['final_pass'] } }); assert.deepEqual((await ways(lee!, 'final_pass')).slice(1), [null, null])
})
test('a rule for one region: known, the other one, unknown and out of date', async () => {
  const { w, s: [ann] } = await house('ann'), kind = 'booking_stock', north = await put(w, 'north@1', { title: '北区可订量', about: { task_kinds: [kind], languages: ['*'], markets: ['CN-NORTH'] } })
  const both = async (market?: string) => { const m = market ? { market } : {}; return [(await ann!.call('suggest_assets', { task_kind: kind, ...m }) as Obj)['cards'].map((c: Obj) => c['ref']), (await ask(ann!, kind, m))['before_sending']?.method?.ref ?? null] }
  assert.deepEqual(await both('CN-NORTH'), [[north], north]); assert.deepEqual(await both('CN-SOUTH'), [[], null]); assert.equal((await both())[1], null, 'nobody said which region')
  const south = await put(w, 'south@1', { title: '华南可订量', about: { task_kinds: [kind], languages: ['*'], markets: ['CN-SOUTH'] } }); assert.deepEqual(await both('CN-SOUTH'), [[south], south]); assert.deepEqual(await both('CN-NORTH'), [[north], north]); assert.equal((await both())[1], null)
  await w.sql(`UPDATE asset_versions SET status='retired' WHERE asset_id='south'`); assert.deepEqual(await both('CN-SOUTH'), [[], null])
  // The question can be left all the same, and the region is not part of it.
  const p = await ask(ann!, kind, { market: 'CN-SOUTH' }); assert.doesNotMatch(JSON.stringify(p['preview']), /SOUTH/); await ann!.approve(p['intent_id']); assert.equal((await ann!.call('leave_question', {}, { intentId: p['intent_id'] })).status, 'waiting')
})
