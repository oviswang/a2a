/** What is told is true when it is told, is told once, and is told with what somebody needs to act on it: two rules that disagree, a figure that was wrong twice, and the one sentence beside other work. SCRIPT-DRIVEN, see histories.kit.ts. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { house, kinds, price, refs, type Obj } from './histories.kit.ts'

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
