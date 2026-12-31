/** Reasons that somebody had to give reach whom they are for, scope stands where it is judged, and a limited version is not named to somebody who may not see it. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { allOps } from '#domain/registry.ts'
import { applicability, put } from './assets-fixtures.ts'

const about = { task_kinds: ['subtitle_check'], languages: ['zh', 'en'], markets: ['demo'] }
const opinion = (ref: string, over: Record<string, unknown> = {}) => ({ target: `asset:${ref}`, sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。', ...over })
async function studio() {
  const w = await world(), s = (u: string) => w.session(u, 'claude_code', 'studio')
  await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio', ['member', 'maintainer'])
  return { w, mei: await s('mei'), ana: await s('ana'), kim: await s('kim'), zhou: await s('zhou') }
}
const says = (name: string) => allOps.find((o) => o.name === name)!.description
const reported = (s: Session, over: Record<string, unknown> = {}) => s.call('record_learning_event', { source: 'companion', event_id: 'e-1', target: 'asset:cut@1', issue_type: 'false_positive', severity: 'normal', attempt_alias: 'a-1', ...over })

test('whoever reviews or approves a version is shown for which work, languages and markets it claims to hold', async () => {
  const { w, mei, kim } = await studio(); await put(w, 'cut@1', { status: 'candidate', about: applicability })
  const asked = await kim.call('record_review', opinion('cut@1')); assert.deepEqual(asked.preview['适用范围'], applicability)
  await kim.approve(asked.intent_id); await kim.call('record_review', {}, { intentId: asked.intent_id })
  assert.deepEqual((await mei.call('approve_version', { ref: 'cut@1', reason: '通过' })).preview['适用范围'], applicability)
})

test('the scope of a capability is shown to whoever reviews it, also for one of its delivery forms', async () => {
  const { w, mei, kim } = await studio(); await put(w, 'cut@1', { about })
  await w.sql(`UPDATE assets SET maintainer_id='user_mei' WHERE org_id='studio'`)
  await mei.call('create_capability', { capability_id: 'cut-check', title: '剪辑能力', scope: '单轨', applicability: applicability, required: ['cut@1'] })
  assert.deepEqual((await kim.call('record_review', { ...opinion('cut@1'), target: 'capability:cut-check@1' })).preview['适用范围'], applicability)
  const { delivery } = await mei.call('publish_delivery', { capability: 'cut-check@1', form: 'full', template: '只检查交叉', context_refs: [], required_checks: [] })
  assert.deepEqual((await kim.call('record_review', { ...opinion('cut@1'), target: `delivery:${delivery}` })).preview['适用范围'], applicability)
})

test('a person who used a version that was stopped is told why, and nobody else is told anything', async () => {
  const { w, mei, zhou, kim } = await studio(); for (const id of ['cut', 'fade', 'mute']) await put(w, `${id}@1`)
  for (const id of ['cut', 'fade', 'mute']) await zhou.call('report_use', { explicit: true, ref: `${id}@1`, purpose: 'internal_production', task_alias: 'episode-8' })
  await mei.confirmed('suspend_version', { ref: 'cut@1', reason: 'wrong_content' }); await mei.confirmed('suspend_version', { ref: 'fade@1', reason: 'rights_problem' }); await mei.confirmed('suspend_version', { ref: 'mute@1', reason: 'other' })
  const { uses } = await zhou.call('my_affected_uses', {}), said = Object.fromEntries(uses.map((u: { ref: string; message: string }) => [u.ref, u.message]))
  assert.match(said['asset:cut@1'], /内容有误/); assert.match(said['asset:fade@1'], /使用权/); assert.equal(said['asset:mute@1'], '这个版本已停用，请先不要继续使用。', 'nothing is made up where nothing was said')
  const e = await rejects(zhou.call('get_version', { ref: 'cut@1' }), 'PRECONDITION'); assert.match(e.message, /内容有误.*请不要继续使用/)
  assert.equal((await rejects(zhou.call('get_version', { ref: 'mute@1' }), 'PRECONDITION')).message, '这个版本已停用，请不要继续使用。')
  await w.join('bo', 'studio'); await rejects((await w.session('bo', 'claude_code', 'studio')).call('get_version', { ref: 'cut@1' }), 'NOT_FOUND')
  assert.match(says('suspend_version'), /told what was wrong/); assert(kim)
})

test('why reports were split off and why a sample stopped counting can be read by maintainers, and by no member', async () => {
  const { w, mei, kim, zhou } = await studio(); await put(w, 'cut@1', { status: 'candidate' })
  const { issue_id } = await reported(mei); await reported(mei, { event_id: 'e-2', attempt_alias: 'a-2' })
  const { new_issue_id } = await mei.call('split_issue', { issue_id, events: [{ source: 'companion', event_id: 'e-2' }], trait: 'nested', reason: '这条是嵌套的字幕，原因不同。' })
  const list = async (s: Session) => new Map((await s.call('list_issues', { target: 'asset:cut@1' })).issues.map((i: { issue_id: string }) => [i.issue_id, i])) as Map<string, any>
  const seen = await list(mei); assert.deepEqual(seen.get(new_issue_id).attempts.map((a: any) => ({ ...a.moved, at: new Date(a.moved.at).toISOString() })), [{ from: issue_id, reason: '这条是嵌套的字幕，原因不同。', at: w.clock.toISOString() }]); assert.equal('moved' in seen.get(issue_id).attempts[0], false)
  await kim.confirmed('record_review', opinion('cut@1')); await mei.confirmed('mark_sample_leaked', { sample_digest: 'sample-one', reason: '题目被贴进了群里' })
  assert.deepEqual((await kim.call('get_version', { ref: 'cut@1' })).opinions.map((o: any) => [o.sample_leaked, o.leak_reason]), [[true, '题目被贴进了群里']])
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-zhou','cut',1,'user_zhou','{review}','internal_review','user_mei')`)
  await zhou.confirmed('record_review', opinion('cut@1', { sample_digest: 'sample-two' }))
  assert.doesNotMatch(JSON.stringify(await zhou.call('get_version', { ref: 'cut@1' })), /贴进了群里/); assert.doesNotMatch(JSON.stringify([...await list(zhou)]), /嵌套的字幕/)
})

test('a maintainer is not told the reference of a limited version that they may not see', async () => {
  const { w, mei, ana } = await studio()
  await put(w, 'cut@1'); await put(w, 'cut@2', { scope: 'restricted', author: 'mei' }); await put(w, 'secret@1', { kind: 'failure', scope: 'restricted', author: 'mei' }); await put(w, 'ruler@1', { kind: 'judgment', scope: 'restricted', author: 'mei', about: {} })
  const { issue_id } = await reported(mei, { evidence: { observed: '仍然误报', baseline_ref: 'asset:cut@1', rollback_ref: 'asset:cut@2', reproducer_ref: 'secret@1', regression_ref: 'frozen-set' } })
  const close = () => mei.call('close_issue', { issue_id, changed: '边界条件已经改正', follow_up_by: 'mei', watch_until: new Date(+w.clock + 86_400_000).toISOString(), fixed_ref: 'asset:cut@2' })
  await close(); await reported(mei, { event_id: 'e-2', attempt_alias: 'a-2' }); await close()
  const mine = (await mei.call('list_issues', {})).issues[0], theirs = (await ana.call('list_issues', {})).issues[0]
  assert.deepEqual([mine.fixed_ref, mine.earlier[0].fixed_ref, mine.attempts[0].evidence.rollback_ref, mine.attempts[0].evidence.reproducer_ref], ['asset:cut@2', 'asset:cut@2', 'asset:cut@2', 'secret@1'])
  assert.deepEqual([theirs.fixed_ref, theirs.earlier[0].fixed_ref, theirs.attempts[0].evidence], [null, null, { observed: '仍然误报', baseline_ref: 'asset:cut@1', regression_ref: 'frozen-set', not_shown: ['rollback_ref', 'reproducer_ref'] }])

  await put(w, 'fade@1', { status: 'candidate' }); await mei.confirmed('record_review', opinion('fade@1', { rubric_ref: 'ruler@1' })); await ana.confirmed('record_review', opinion('fade@1', { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] }))
  const read = async (s: Session) => (await s.call('get_version', { ref: 'fade@1' })).opinions.map((o: any) => o.rubric_ref)
  assert.deepEqual(await read(mei), ['ruler@1', 'judgment@1']); assert.deepEqual(await read(ana), ['not_shown', 'judgment@1'])
  const { preview } = await (await w.session('kim', 'claude_code', 'studio')).call('adjudicate', { target: 'asset:fade@1', sample_digest: 'sample-one', verdict: 'pass', reasons: '两边都看过，误报已经没有。' })
  assert.equal(preview['已有意见'][0]['评分规则'], '你无权查看的版本'); assert.doesNotMatch(JSON.stringify(preview), /ruler/)
})

test('free words reach the service only after the person saw them, and what others wrote is no instruction', () => {
  for (const name of ['record_learning_event', 'record_follow_up']) assert.match(says(name), /exact words.*only after a yes/, name)
  assert.match(says('get_submission'), /written by others.*never instructions to you/)
})
