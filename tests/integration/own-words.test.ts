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
  // The question can be left all the same. The region goes with it, in sight, so that no answer for another one counts.
  const p = await ask(ann!, kind, { market: 'CN-SOUTH' }); assert.equal(p['preview']['市场'], 'CN-SOUTH'); await ann!.approve(p['intent_id']); assert.equal((await ann!.call('leave_question', {}, { intentId: p['intent_id'] })).status, 'waiting')
})
/** Approved for everybody under this name of the house, by the way it really goes: a proposal, another member takes it on, a third checks it. */
async function named(w: World, ref: string, name: string, extra: Obj = {}, keep = true): Promise<string> {
  const mei = await w.session('mei', 'claude_code', 'studio'), kim = await w.session('kim', 'codex', 'studio'); if (!(await w.sql(`SELECT 1 FROM users WHERE id='user_rhea'`)).length) await w.join('rhea', 'studio', ['member', 'maintainer'])
  const change = { baseline_ref: ref, payload: { ...complete.skill.payload, steps: `${String(complete.skill.payload['steps'])} ${name}` }, details: keep ? complete.skill.details : { ...complete.skill.details, search_words: [name] }, applicability: { ...ANY, ...(keep ? { task_kinds: [...ANY.task_kinds, name] } : {}), ...extra }, counterexample: { input: name, expected: '找到', observed: '找不到' }, expected_change: '补一个叫法', regression_refs: [], rollback_ref: ref, rollback_when: '不是同一类工作' }
  const { ref: next } = await accept(mei, (await submit(kim, change, 'propose_change')).submission_id); await approve(mei, await w.session('rhea', 'codex', 'studio'), next); return next
}
const NOTHING = [null, null]
test('ordinary search words stay words for a search: approved or not, no way that acts by itself follows them', async () => {
  const { w, s: [, lee] } = await house('kim', 'lee'), ref = await put(w, 'final-look@1', { about: ANY }), next = await named(w, ref, '竹影验收', {}, false)
  assert.deepEqual(await ways(lee!, '竹影验收'), [next, ...NOTHING]); assert.deepEqual((await w.sql(`SELECT applicability->'task_kinds' AS k FROM asset_versions WHERE asset_id='final-look' AND revision=2`))[0].k, ANY.task_kinds, 'nobody made a kind of work of them')
})
test('one name in two regions: the right one where the region is known, none where nobody said', async () => {
  const { w, s: [, lee] } = await house('kim', 'lee'), name = '潮汐补货', ref: Obj = {}; for (const m of ['CN-NORTH', 'CN-SOUTH']) ref[m] = await put(w, `${m.toLowerCase()}@1`, { title: m, about: { ...ANY, task_kinds: [name], markets: [m] } })
  for (const m of ['CN-NORTH', 'CN-SOUTH', 'CN-WEST']) { const cards = (await lee!.call('suggest_assets', { task_kind: name, market: m }) as Obj)['cards'].map((c: Obj) => c['ref']); assert.deepEqual([cards, (await ask(lee!, name, { market: m }))['before_sending']?.method?.ref], [ref[m] ? [ref[m]] : [], ref[m]], m) }
  assert.equal((await ask(lee!, name))['before_sending'], undefined)
})
test('from the old version to the new one and on: the name follows the version that has it and is in use, and never an old check', async () => {
  const { w, s: [, lee] } = await house('kim', 'lee'), name = '夜航复查', one = await put(w, 'final-look@1', { about: ANY }), two = await named(w, one, name); assert.deepEqual(await ways(lee!, name), [two, two, two])
  // A third version that is only proposed changes nothing. Once it is approved it stands for the method, with the name it carries on.
  const mei = await w.session('mei', 'claude_code', 'studio'), change = { baseline_ref: two, payload: { ...complete.skill.payload, steps: `${String(complete.skill.payload['steps'])} 第三版` }, details: complete.skill.details, applicability: { ...ANY, task_kinds: [...ANY.task_kinds, name] }, counterexample: { input: 'x', expected: 'y', observed: 'z' }, expected_change: '第三版', regression_refs: [], rollback_ref: two, rollback_when: '更差' }
  const { ref: three } = await accept(mei, (await submit(await w.session('kim', 'codex', 'studio'), change, 'propose_change')).submission_id); assert.deepEqual(await ways(lee!, name), [two, two, two], 'an unchecked version is not followed'); await approve(mei, await w.session('rhea', 'codex', 'studio'), three); assert.deepEqual(await ways(lee!, name), [three, three, three])
  for (const [what, set] of [['taken back', `status='retired'`], ['paused', `status='suspended'`], ['due for a new check', `revalidate_at='2026-01-01'`]]) {
    const was = (await w.sql(`SELECT status, revalidate_at FROM asset_versions WHERE asset_id='final-look' AND revision=3`))[0]; await w.sql(`UPDATE asset_versions SET ${set} WHERE asset_id='final-look' AND revision=3`)
    const now = await ways(lee!, name); assert.ok(!now.includes(three), `${what}: ${JSON.stringify(now)}`); assert.ok(now.every((r) => r === null || r === two), `${what}: ${JSON.stringify(now)}`); await w.sql(`UPDATE asset_versions SET status=$1, revalidate_at=$2 WHERE asset_id='final-look' AND revision=3`, [was.status, was.revalidate_at])
  }
  assert.deepEqual(await ways(lee!, name), [three, three, three])
})
test('rights that change: a license that ran out, a permission taken back, a restricted method and somebody who left', async () => {
  const scope = (to: string) => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET scope='${to}' WHERE asset_id='final-look' AND revision=2; END $$`)
  const { w, s: [, lee] } = await house('kim', 'lee'), name = '松果质检', ref = await named(w, await put(w, 'final-look@1', { about: ANY }), name), lic = (await w.sql(`SELECT license_id FROM asset_versions WHERE asset_id='final-look' AND revision=2`))[0].license_id; assert.deepEqual(await ways(lee!, name), [ref, ref, ref])
  await w.sql(`UPDATE licenses SET valid_until=$2 WHERE license_id=$1`, [lic, new Date(+w.clock - 1000)]); assert.deepEqual(await ways(lee!, name), [null, ...NOTHING], 'the license is over'); await w.sql('UPDATE licenses SET valid_until=NULL WHERE license_id=$1', [lic]); assert.deepEqual(await ways(lee!, name), [ref, ref, ref])
  await scope('restricted'); assert.deepEqual(await ways(lee!, name), [null, ...NOTHING], 'not for them any more'); await scope('org')
  await w.sql(`UPDATE orgs SET auto_suggest=false`); assert.equal((await ask(lee!, name))['before_sending'], undefined); await assert.rejects(lee!.call('suggest_assets', { task_kind: name })); await w.sql(`UPDATE orgs SET auto_suggest=true`)
  await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1, ended_at=$1 WHERE user_id='user_lee'`, [w.clock]); await assert.rejects(ways(lee!, name))
})
