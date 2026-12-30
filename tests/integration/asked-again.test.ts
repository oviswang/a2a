/** The same thing asked again: at once, one after the other, and after something changed. Nothing is remembered on behalf of the caller, so no answer is ever older than the question. Prints what the repeats cost. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { applicability, put, world } from './assets-fixtures.ts'
import type { Session } from '../harness.ts'

type Obj = Record<string, any>
const ONCE = ['attention', 'offer']      // told once and not part of the answer itself
const core = (r: Obj): string => JSON.stringify(Object.fromEntries(Object.entries(r).filter(([k]) => !ONCE.includes(k))))
const ASK: [string, Obj][] = [['suggest_assets', { task_kind: 'burnt_in', language: 'zh', market: 'demo' }], ['list_waiting', { view: 'all' }], ['get_version', { ref: 'burn@1' }]]

test('five at once and five in a row say the same, and nothing is written twice', async (t) => {
  const w = await world(); await w.sql('UPDATE orgs SET auto_suggest=true'); await put(w, 'burn@1', { about: { ...applicability, task_kinds: ['burnt_in'] } }); await w.join('ann', 'studio')
  const s = await w.connect('ann', 'codex', { singleOrg: 'studio', autoLookup: true }); let offers = 0
  for (const [name, input] of ASK) {
    const at = performance.now(), together = await Promise.all(Array.from({ length: 5 }, () => s.call(name, input) as Promise<Obj>)), mid = performance.now(), row: Obj[] = []; for (let i = 0; i < 5; i++) row.push(await s.call(name, input) as Obj)
    offers += [...together, ...row].filter((r) => r['offer']).length; assert.deepEqual([...new Set([...together, ...row].map(core))].slice(1), [], `${name}: ${core(row[4]!)}`); t.diagnostic(`${name}: 10 calls, 1 answer, ${Buffer.byteLength(JSON.stringify(row[4]))} bytes each, ${(mid - at).toFixed(0)} ms for 5 at once, ${(performance.now() - mid).toFixed(0)} ms for 5 in a row`)
  }
  assert.equal(offers, 1, 'five at once are not told five times')
  assert.deepEqual((await w.sql('SELECT (SELECT count(*)::int FROM uses) AS uses, (SELECT count(*)::int FROM questions) AS questions'))[0], { uses: 0, questions: 0 })
})
test('between two identical calls: stopped, no longer allowed, another organization, another person, a member who left', async () => {
  const w = await world(); await w.sql('UPDATE orgs SET auto_suggest=true'); await put(w, 'burn@1', { about: { ...applicability, task_kinds: ['burnt_in'] } }); await w.join('ann', 'studio')
  const s = await w.connect('ann', 'codex', { singleOrg: 'studio', autoLookup: true }), cards = async (x: Session) => ((await x.call(...ASK[0]!)) as Obj)['cards'].map((c: Obj) => c['ref'])
  assert.deepEqual(await cards(s), ['burn@1'])
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id='burn'`); assert.deepEqual(await cards(s), []); await assert.rejects(s.call('get_version', { ref: 'burn@1' }), 'stopped, and this person never used it'); await w.sql(`UPDATE asset_versions SET status='verified' WHERE asset_id='burn'`); assert.deepEqual(await cards(s), ['burn@1'])
  await put(w, 'burn@2', { about: { ...applicability, task_kinds: ['burnt_in'] } }); assert.deepEqual(await cards(s), ['burn@2'], 'a new standard')
  await w.join('ann', 'guild'); const other = await w.connect('ann', 'codex', { singleOrg: 'guild', autoLookup: true }); assert.deepEqual(await cards(other).catch(() => []), [], 'the same person in another organization')
  await w.sql('UPDATE orgs SET auto_suggest=false'); await assert.rejects(cards(s), 'switched off'); await w.sql('UPDATE orgs SET auto_suggest=true')
  await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1, ended_at=now() WHERE org_id='studio' AND user_id='user_ann'`); await assert.rejects(cards(s)); await assert.rejects(s.call('get_version', { ref: 'burn@2' }))
})
