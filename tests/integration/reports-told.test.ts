/** What is said about a report, to whoever wrote it and to whoever deals with it, is true and leads on; and what waits for somebody is on the page the notice speaks of. Made-up people and content. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { viewWaiting } from '#domain/act.ts'
import { startTestService } from '#service/testing.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { put } from './assets-fixtures.ts'
import { main, walk } from './walk.kit.ts'

type Obj = Record<string, any>
const close: (() => Promise<void>)[] = []
after(async () => { for (const c of close) await c() })
/** mei owns; ana and otto keep, and ana looks after what is put here; lin and zhou only belong. */
async function studio() {
  const w = await world(); w.env.orgLearning = 'on'; for (const u of ['ana', 'otto']) await w.join(u, 'studio', ['member', 'maintainer'])
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND status='candidate'; UPDATE assets SET maintainer_id='user_mei' WHERE org_id='studio'; END $$`)
  const s = await startTestService(w); close.push(s.close); const at = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, s, ...walk(s, 'studio'), at, mei: await at('mei'), ana: await at('ana'), otto: await at('otto'), lin: await at('lin'), zhou: await at('zhou') }
}
const wrong = async (s: Session, ref: string, issue_type = 'missed_overlap'): Promise<string> => (await s.call('give_feedback', { use_id: (await s.call('report_use', { explicit: true, ref, purpose: 'internal_production', task_alias: '第七集' })).use_id, note: '竖屏时两条字幕叠在一起。', issue_type })).issue_id
const soon = (w: World) => new Date(+w.clock + 3_600_000).toISOString()
const shut = (w: World, s: Session, issue_id: string, more: Obj = {}): Promise<Obj> => s.call('close_issue', { issue_id, changed: '第三步加上竖屏检查', follow_up_by: 'ana', watch_until: soon(w), ...more })
const receipt = async (s: Session, id: string): Promise<Obj> => (await s.call('my_feedback_receipts')).receipts.find((r: Obj) => r['issue_id'] === id)
const listed = async (w: World, u: string) => (await viewWaiting(w.env, `user_${u}`)).orgs.find((o) => o.place.id === 'studio')!
const notice = async (w: World, who: Session): Promise<Obj> => { await w.sql('DELETE FROM attention_told'); return (await who.call('search_assets', { query: '字幕' })).attention ?? {} }

test('a report says that nobody has dealt with it yet, and closing it as its page says tells the reporter which version has the correction', async () => {
  const { w, page, ana, lin } = await studio(); await put(w, 'cut@1', { keeper: 'ana' }); const id = await wrong(lin, 'cut@1')
  assert.equal((await receipt(lin, id))['message'], '已收到，还没有人处理。')
  assert.doesNotMatch(main(await page('ana', `/do/report/${id}`)), /修好的版本|后来的版本/)
  await put(w, 'cut@2', { keeper: 'ana' }); const seen = main(await page('ana', `/do/report/${id}`))
  assert.match(seen, /后来批准的版本<\/dt><dd><a href="\/do\/version\/cut@2\/studio">cut@2<\/a>/); assert.match(seen, /如果它修好了这个问题，请改说[^]*修好的版本是 cut@2[^]*关闭反馈/); assert.match(seen, /“?写明改了什么，两周后/, 'and it stays a choice')
  // Taken as it is written there, without a prefix.
  assert.deepEqual([(await shut(w, ana, id, { fixed_ref: 'cut@2' }))['note'], (await receipt(lin, id))['fixed']], [undefined, { ref: 'asset:cut@2', verified: true, recommended: false }])
  await rejects(ana.call('close_issue', { issue_id: await wrong(lin, 'cut@1', 'other'), changed: '第三步加上竖屏检查', follow_up_by: 'ana', watch_until: soon(w), fixed_ref: 'nothing@2' }), 'NOT_FOUND')
})

test('closed without naming a version: whoever closes hears of a newer one, and the reporter is told nothing that could be untrue', async () => {
  const { w, ana, lin } = await studio(); await put(w, 'cut@1', { keeper: 'ana' }); const [a, b] = [await wrong(lin, 'cut@1', 'one'), await wrong(lin, 'cut@1', 'two')]
  assert.equal((await shut(w, ana, a))['note'], undefined, 'there is none'); await put(w, 'cut@2', { keeper: 'ana' })
  assert.equal((await shut(w, ana, b))['note'], '没有写明修好的版本，报告的人只会读到“请看最新版本”。目前最新的已批准版本是 asset:cut@2。')
  for (const id of [a, b]) assert.deepEqual([(await receipt(lin, id))['fixed'], (await receipt(lin, id))['message']], [null, '维护人已关闭这个问题，没有给出你能查看的修订版本。这个方法后来可能有更新，请看最新版本。'])
})

test('a corrected version that must not be used now is not called ready', async () => {
  const { w, ana, lin, zhou } = await studio(); await put(w, 'cut@1', { keeper: 'ana' }); const id = await wrong(lin, 'cut@1'); await put(w, 'cut@2', { keeper: 'ana' }); await shut(w, ana, id, { fixed_ref: 'cut@2' })
  assert.equal((await receipt(lin, id))['message'], '你反馈的问题已在新版本中修订，并已通过复核。')
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-1','asset','cut',2,'wrong_result','critical',now())`)
  const r = await receipt(lin, id); assert.deepEqual([r['fixed'], r['message']], [{ ref: 'asset:cut@2', verified: false, recommended: false }, '你反馈的问题已有修订版本，但它现在不能使用。'])
  assert.deepEqual((await lin.call('my_affected_uses')).to_recheck[0].corrections[0].fixed, r['fixed']); assert.ok(zhou)
})

test('a report on a later version opens earlier ones again, and names only those that the reporter may see', async () => {
  const { w, ana, lin } = await studio(); for (const ref of ['cut@1', 'cut@2', 'cut@3']) await put(w, ref, { keeper: 'ana', author: 'ana' })
  const [first, second] = [await wrong(lin, 'cut@1'), await wrong(ana, 'cut@2')]; for (const id of [second, first]) await w.sql(`UPDATE issues SET status='closed', resolution='改过', follow_up_by='ana', watch_until=$2, closed_at=$3 WHERE issue_id=$1`, [id, soon(w), w.clock])
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET scope='restricted' WHERE org_id='studio' AND asset_id='cut' AND revision=2; END $$`)
  const r = await lin.call('record_learning_event', { source: 'ci', event_id: 'run-3', target: 'asset:cut@3', issue_type: 'missed_overlap', severity: 'normal', attempt_alias: 'run-3' })
  assert.deepEqual(r.reopened, [first]); assert.deepEqual((await w.sql(`SELECT DISTINCT status FROM issues WHERE issue_id=ANY($1)`, [[first, second]])).map((x) => x['status']), ['reopened'], 'opened all the same')
})

test('two pieces of evidence that contradict each other: the page says what settles it for now, and where to get that', async () => {
  const { w, page } = await studio(); await put(w, 'fact@1', { kind: 'knowledge', keeper: 'ana' }); await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity) VALUES ('studio','i-c','asset','fact',1,'conflict','normal')`)
  const text = main(await page('ana', '/do/report/i-c')); assert.match(text, /目前要在 Claude Code 或 Codex 里通过 A2A Companion 决定保留哪一份/); assert.match(text, /href="https:\/\/github\.com\/oviswang\/a2a\/tree\/main\/adapters"/)
  assert.match(main(await page('mei', '/do/people')), /A2A Companion/)
})

test('a follow-up promised by somebody who left comes to whoever looks after the method and to the owners', async () => {
  const { w, page, press, ana, mei, otto, lin, zhou } = await studio(); await put(w, 'cut@1', { keeper: 'ana' }); const id = await wrong(lin, 'cut@1'); await shut(w, ana, id, { follow_up_by: 'zhou' })
  w.advance(61); const at = (u: string) => w.session(u, 'claude_code', 'studio'), [a, m, o] = [await at('ana'), await at('mei'), await at('otto')]
  assert.deepEqual([(await notice(w, a))['follow_ups'] ?? 0, (await listed(w, 'mei')).follow], [0, []], 'while they are there it is theirs')
  const preview = (await (await at('zhou')).call('leave_org', { org_id: 'studio' })).preview; assert.equal(preview['转给维护人和所有者的回访数'], 1); assert.match(main(await page('zhou', '/do/leave/studio')), /你答应过的 1 次回访会转给维护人和所有者/); assert.doesNotMatch(main(await page('otto', '/do/leave/studio')), /回访会转给/)
  await (await at('zhou')).confirmed('leave_org', { org_id: 'studio' })
  for (const [u, who] of [['ana', a], ['mei', m]] as const) { assert.deepEqual((await listed(w, u)).follow.map((f) => f.id), [id], u); assert.equal((await notice(w, who))['follow_ups'], 1, u) }
  assert.deepEqual((await listed(w, 'otto')).follow, [], 'not theirs'); assert.equal((await notice(w, o))['follow_ups'], undefined)
  const done = await press('ana', await page('ana', `/do/report/${id}`), 'step', 'follow', { result: 'held', note: '看了三条竖屏，都有提示。' }); assert.match(main(done), /已关闭/); assert.deepEqual((await listed(w, 'mei')).follow, []); assert.ok(mei && otto && zhou)
})

test('what nobody looks after waits for the owner on the page too, as the notice says', async () => {
  const { w, page, mei } = await studio(); assert.match(main(await page('mei', '/do')), /现在没有等你处理的事/)
  await put(w, 'cut@1', { keeper: 'otto' }); await w.sql(`UPDATE memberships SET status='left' WHERE org_id='studio' AND user_id='user_otto'`)
  assert.equal((await notice(w, mei))['without_maintainer'], 1); const text = main(await page('mei', '/do')); assert.match(text, /<strong>1 项内容没有人维护<\/strong>[^]*?<a class="button" href="\/do\/people\/studio">/); assert.doesNotMatch(text, /现在没有等你处理的事/)
  assert.doesNotMatch(main(await page('ana', '/do')), /没有人维护/, 'only owners can hand it to somebody')
})
