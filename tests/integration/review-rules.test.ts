/** What a review must rest on, what makes it stop counting, when it has to be done again, and what the author learns from it. */
import test from 'node:test'
import { byColleague } from './second-author.ts'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import type { AppError } from '#core/errors.ts'
import { drainOutbox } from '#domain/worker.ts'
import { accept, applicability, approve, arrangeRecords, complete, share, submit } from './assets-fixtures.ts'

const CAP = 'subtitle-check', TASK = 'subtitle_check', JUNE = '2027-06-01T00:00:00.000Z', JULY = '2027-07-01T00:00:00.000Z'
async function studio(meiWrote = false) {
  const w = await world(); if (!meiWrote) await byColleague(w)
  for (const u of ['ana', 'bo']) await w.join(u, 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim','skill',2,'user_kim','{review}','internal_review','user_mei')`)
  for (const id of ['env-a', 'env-b']) await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio',$1,'p','m','r1','claude_code','1.0','t','c','reported',$1,'user_mei')`, [id])
  const s = (u: string) => w.session(u, u === 'zhou' ? 'codex' : 'claude_code', 'studio')
  return { w, s, mei: await s('mei'), ana: await s('ana'), bo: await s('bo'), kim: await s('kim'), lin: await s('lin'), zhou: await s('zhou') }
}
const opinion = (over: Record<string, unknown> = {}) => ({ target: `capability:${CAP}@2`, env_id: 'env-a', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '首尾相接不再误报。', ...over })
const review = (s: Session, over: Record<string, unknown> = {}) => s.confirmed('record_review', opinion(over))
const onAsset = (ref: string, over: Record<string, unknown> = {}) => ({ target: `asset:${ref}`, env_id: undefined, ...over })
const change = (over: Record<string, unknown> = {}) => ({ capability_id: CAP, task_scope: TASK, env_id: 'env-a', action: 'promote', to_revision: 2, expected_generation: 0, reason: '新版减少误报。', ...over })
const decide = (s: Session, over: Record<string, unknown> = {}) => s.confirmed('set_default', change(over))
const look = async (s: Session, over: Record<string, unknown> = {}) => (await s.call('get_capability', { capability_id: CAP, env_id: 'env-a', ...over })).items[0]
const codes = (e: AppError) => (e.details!['reasons'] as { code: string }[]).map((r) => r.code)
const refused = async (s: Session, op: string, input: object) => codes(await rejects(s.call(op, input), 'NOT_READY'))
const add = async (s: Session, keeper: Session, input: object, op?: string): Promise<string> => (await accept(keeper, (await submit(s, input, op)).submission_id)).ref
/** An approved failure sample that names its severity. */
async function failure(lin: Session, mei: Session, ana: Session, severity: string): Promise<string> {
  const ref = await add(lin, mei, share('failure', { details: { ...complete.failure.details, severity } })); await approve(mei, ana, ref); return ref
}
const link = (s: Session, src: string, dst: string) => s.call('link_assets', { src, dst: `asset:${dst}`, relation: 'contradicted_by', requirement: 'evidence', basis: '新样本上出错' })
const fix = (over: Record<string, unknown> = {}) => ({ baseline_ref: 'skill@1', payload: { ...complete.skill.payload, steps: '先校验起止，再判断 max(start) < min(end)' }, details: complete.skill.details, applicability, origin: { org_id: 'studio' },
  counterexample: { input: '[0,1000) 与 [1000,1800)', expected: '不重叠', observed: '提示重叠' }, expected_change: '首尾相接不再误报', regression_refs: ['failure@1'], rollback_ref: 'skill@1', rollback_when: '误报再次出现', ...over })

test('[D04] a score alone is not a reason, neither in a review nor in a ruling', async () => {
  const { kim, ana, bo } = await studio()
  for (const reasons of ['9', '4/5 分', '★ 9.5'.slice(2)]) await rejects(kim.call('record_review', opinion({ reasons })), 'INVALID')
  await review(kim); await review(ana, { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] })
  const ruling = { target: `capability:${CAP}@2`, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass' }
  await rejects(bo.call('adjudicate', { ...ruling, reasons: '10 分' }), 'INVALID')
  await bo.confirmed('adjudicate', { ...ruling, reasons: '第一位的 9 分有依据。' })
})

test('the criteria must be a judgment that can be used now; a judgment under review may be measured by itself', async () => {
  const { w, mei, kim, ana, lin } = await studio()
  assert.match((await rejects(kim.call('record_review', opinion({ rubric_ref: 'skill@1' })), 'INVALID')).message, /判断标准/)
  const ref = await add(lin, mei, share('judgment'))
  await rejects(ana.call('record_review', opinion({ rubric_ref: ref })), 'PRECONDITION')            // not approved yet
  await approve(mei, ana, ref); assert.equal((await ana.call('record_review', opinion({ rubric_ref: ref }))).status, 'confirmation_required')
  const asked = await ana.call('record_review', opinion()); await ana.approve(asked.intent_id)
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='judgment'`)
  await rejects(ana.call('record_review', {}, { intentId: asked.intent_id }), 'PRECONDITION'); await rejects(kim.call('record_review', opinion()), 'NOT_FOUND')
  const own = await add(lin, mei, share('judgment', { title: '第一条标准' }))
  await ana.confirmed('record_review', opinion(onAsset(own, { rubric_ref: own })))
  assert.equal((await mei.confirmed('approve_version', { ref: own, reason: '标准清楚' })).status, 'verified', 'an organization can start with its first judgment')
})

test('[D05] a success case is shown with its environment and limits, and says when it was proven elsewhere or with a stopped version', async () => {
  const { w, mei, lin, ana, zhou, kim } = await studio()
  await arrangeRecords(w)
  const ref = await add(lin, mei, share('success')); await approve(mei, ana, ref)
  await mei.call('publish_capability_version', { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: ['skill@2', 'judgment@1'], evidence: [ref, 'success@1'] })
  await review(kim, { target: `capability:${CAP}@3` }); await decide(mei, { to_revision: 3 })
  const card = async (env_id: string | undefined, of = ref) => (await look(zhou, { env_id })).evidence.find((e: any) => e.ref === of)
  assert.deepEqual([(await card('env-a')).environment_ref, (await card('env-a')).limits, (await card('env-a')).notices], ['env-1', ['只在中文样片上验证过'], ['其他环境的证明']])
  assert.deepEqual([(await card('env-1')).notices, (await card(undefined)).notices], [[], []], 'without an environment there is nothing to compare with')
  assert.deepEqual([(await card('env-a', 'success@1')).environment_ref, (await card('env-a', 'success@1')).notices], [null, ['没有登记环境，不能当作这个环境的证明']])
  await w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','rev-2','env-1','capability',$1,1,'s2','judgment@1','user_zhou','human',true,'pass','五条都对')`, [CAP])
  const whole = await add(lin, mei, share('success', { payload: { ...complete.success.payload, method_ref: `${CAP}@1` }, details: { ...complete.success.details, result_ref: 'rev-2' } })); await approve(mei, ana, whole)
  await mei.call('link_assets', { src: `capability:${CAP}@3`, dst: `asset:${whole}`, relation: 'validated_by', requirement: 'evidence', basis: '另一次使用' })
  assert.deepEqual((await card('env-1', whole)).notices, [], 'a method may also be a capability')
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  assert.deepEqual((await card('env-1')).notices, ['所用的方法版本现在不能使用'])
})

test('[D06] a changed version is accepted only once the failures it was made for were run again and passed', async () => {
  const { mei, zhou, ana, bo } = await studio()
  const ref = await add(zhou, mei, fix(), 'propose_change'), go = { ref, reason: '复验通过' }
  assert.equal(ref, 'skill@3'); await mei.confirmed('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_ana' })
  const page = (await ana.call('record_review', opinion(onAsset(ref)))).preview
  assert.deepEqual(page['应测样本'], [{ 编号: 'failure@1', 结果: '没有列入用例' }])
  await review(ana, onAsset(ref)); assert.deepEqual(await refused(ana, 'approve_version', go), ['regression_not_run'])
  // mei, who has not judged it, is told what it has to pass, and nothing about what others said.
  const blind = await rejects(mei.call('approve_version', go), 'NOT_READY'); assert.deepEqual(codes(blind), ['regression_not_run', 'no_independent_pass']); assert.doesNotMatch(JSON.stringify(blind.details), /没有.{0,4}测试通过/)
  await review(ana, onAsset(ref, { sample_digest: 'two', cases: [{ id: 'c1', result: 'pass' }, { id: 'failure@1', result: 'not_run' }] })); assert.deepEqual(await refused(ana, 'approve_version', go), ['regression_not_run'])
  await review(zhou, onAsset(ref, { cases: [{ id: 'failure@1', result: 'pass' }] })); assert.deepEqual(await refused(ana, 'approve_version', go), ['regression_not_run'], 'the author\'s own word is not enough')
  // The same holds where the part would be approved together with its capability.
  await mei.call('publish_capability_version', { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: [ref, 'judgment@1'] })
  const whole = { target: `capability:${CAP}@3` }
  await review(bo, whole); assert.deepEqual(await refused(mei, 'set_default', change({ to_revision: 3 })), ['regression_not_run'])
  await review(ana, onAsset(ref, { sample_digest: 'three', cases: [{ id: 'failure@1', result: 'pass' }] }))
  assert.equal((await mei.confirmed('approve_version', go)).status, 'verified')
  assert.deepEqual((await decide(mei, { to_revision: 3 })).revision, 3)
})

test('[D06] a critical counterexample quarantines a recommended method until that very sample passes in that environment', async () => {
  const { w, mei, lin, kim, ana, zhou } = await studio()
  for (const env_id of ['env-a', 'env-b']) { await review(kim, { env_id }); await decide(mei, { env_id }) }
  const mild = await failure(lin, mei, ana, 'normal'), bad = await failure(lin, mei, ana, 'critical')
  await link(mei, `capability:${CAP}@2`, mild); assert.equal((await look(zhou)).recommendation.status, 'recommended')
  assert.match(JSON.stringify((await mei.call('set_default', change({ expected_generation: 1 }))).preview['注意']), new RegExp(`关联了反例 ${mild}`))
  await link(mei, 'asset:skill@2', bad)
  assert.deepEqual([(await look(zhou)).recommendation.status, (await look(zhou, { env_id: 'env-b' })).recommendation.status], ['quarantined', 'quarantined'])
  assert((await look(mei)).recommendation.reasons.some((r: any) => r.code === 'critical_counterexample' && r.text.includes(bad)))
  await rejects(zhou.call('report_use', { explicit: true, ref: `capability:${CAP}@2`, purpose: 'internal_production', task_alias: 'e8', env_id: 'env-a' }), 'NOT_FOUND')
  assert.deepEqual(await refused(mei, 'set_default', change({ expected_generation: 1 })), ['critical_counterexample'])
  const cards = async () => (await zhou.call('suggest_assets', { task_kind: TASK, env_id: 'env-a', explicit: true })).cards.filter((c: any) => c.ref === 'skill@2')
  assert(!JSON.stringify(await cards()).includes('已在当前环境验证'), 'the part it speaks against is not offered as verified there')
  await review(ana, { sample_digest: 'again', cases: [{ id: bad, result: 'pass' }] })
  assert.deepEqual([(await look(zhou)).recommendation.status, (await look(zhou, { env_id: 'env-b' })).recommendation.status], ['recommended', 'quarantined'])
  // Known when it was accepted, before this rule existed: that recommendation goes on, a new acceptance does not.
  await w.sql(`UPDATE links SET created_at='2020-01-01' WHERE dst_id=$1`, [bad.split('@')[0]]); await w.sql(`UPDATE asset_versions SET verified_at='2020-01-01' WHERE asset_id=$1`, [bad.split('@')[0]])
  assert.equal((await look(zhou, { env_id: 'env-b' })).recommendation.status, 'recommended')
  assert.deepEqual(await refused(mei, 'set_default', change({ env_id: 'env-b', expected_generation: 1 })), ['critical_counterexample'])
})

test('a critical counterexample that a keeper may not see still stops the version, without being named', async () => {
  const { w, mei, ana, kim } = await studio()
  await w.sql(`UPDATE capabilities SET maintainer_id='user_ana' WHERE org_id='studio' AND capability_id=$1`, [CAP]); await w.sql(`UPDATE assets SET maintainer_id='user_ana' WHERE org_id='studio' AND asset_id='skill'`); await review(kim); await review(ana)
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','private-case','failure','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio','private-case',1,'failure','SECRET','user_mei','mei','restricted','r','studio-internal-demo','{}','d','verified')`)
  await w.sql(`INSERT INTO asset_details VALUES ('studio','private-case',1,'{"severity":"critical"}')`)
  await link(mei, `capability:${CAP}@2`, 'private-case@1')
  const e = await rejects(ana.call('set_default', change()), 'NOT_READY')
  assert.deepEqual(codes(e), ['critical_counterexample']); assert.doesNotMatch(JSON.stringify([e.message, e.details, (await kim.call('record_review', opinion())).preview, await look(ana, { revision: 2 })]), /private-case|SECRET/)
})

test('a case that must pass needs two independent reviewers; what was accepted before stays recommended', async () => {
  const { w, mei, kim, ana, bo, lin, zhou } = await studio(true), key = { cases: [{ id: 'c1', result: 'pass', must_pass: true }] }
  await review(kim, key); await review(kim, { ...key, sample_digest: 'other' }); await review(mei, key)
  assert.deepEqual(await refused(mei, 'set_default', change()), ['needs_second_reviewer', 'own_part'], 'the same person twice, or an author, is not a second reviewer')
  assert((await look(mei, { revision: 2 })).recommendation.reasons.some((r: any) => r.code === 'needs_second_reviewer'))
  await w.sql(`UPDATE capability_versions SET status='verified', verified_at=now() WHERE capability_id=$1 AND revision=2`, [CAP]); await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE asset_id='skill' AND org_id='studio'`)
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,updated_by) VALUES ('studio',$1,$2,'env-a',2,'user_mei')`, [CAP, TASK])
  assert.equal((await look(zhou)).recommendation.status, 'recommended', 'accepted with one reviewer, under the rules of that time')
  await review(ana, key); assert.deepEqual(await refused(mei, 'set_default', change({ expected_generation: 1 })), ['needs_second_reviewer'], 'the case on the other sample still has one reviewer')
  await review(ana, { ...key, sample_digest: 'other' }); assert.equal((await decide(mei, { expected_generation: 1 })).status, 'active')
  const ref = await add(lin, mei, share('skill'))
  await mei.confirmed('assign_maintainer', { type: 'asset', id: ref.split('@')[0]!, user_id: 'user_ana' })
  await review(ana, onAsset(ref, key)); assert.deepEqual(await refused(ana, 'approve_version', { ref, reason: '通过' }), ['needs_second_reviewer'])
  await review(bo, onAsset(ref)); await mei.confirmed('approve_version', { ref, reason: '通过' })
})

test('a leaked sample voids every opinion on it, for good, and is refused afterwards; vetoes stay', async () => {
  const { w, mei, kim, ana, bo, lin, zhou } = await studio()
  const ref = await add(lin, mei, share('skill', { title: '另一项检查' }))
  await review(ana, onAsset(ref)); await mei.confirmed('approve_version', { ref, reason: '通过' })
  await review(kim); await decide(mei); assert.equal((await look(zhou)).recommendation.recommended, true)
  const level = async () => (await zhou.call('search_assets', { ref })).items[0].evidence_level, waiting = await bo.call('record_review', opinion()); await bo.approve(waiting.intent_id)
  assert.equal(await level(), 'independent_human_review')
  const leak = { sample_digest: 'sample-one', reason: '答案出现在群聊里。' }
  await rejects(zhou.call('mark_sample_leaked', leak), 'FORBIDDEN')
  const asked = await mei.call('mark_sample_leaked', leak); assert.equal((await look(zhou)).recommendation.recommended, true, 'nothing happens before the person agrees')
  assert.deepEqual([asked.preview['作废的独立复验'], asked.preview['受影响的版本'].map((v: any) => v.ref)], [2, [`asset:${ref}`, `capability:${CAP}@2`]])
  await mei.approve(asked.intent_id); assert.equal((await mei.call('mark_sample_leaked', {}, { intentId: asked.intent_id })).voided_reviews, 2)
  assert.deepEqual([(await look(zhou)).recommendation.status, await level()], ['unverified', 'recorded'])
  assert.deepEqual((await look(ana)).opinions.map((o: any) => [o.verdict, o.sample_leaked]), [['pass', true]], 'the opinion itself is kept')
  assert.deepEqual(await refused(mei, 'set_default', change({ expected_generation: 1 })), ['no_independent_pass'])
  await rejects(bo.call('record_review', {}, { intentId: waiting.intent_id }), 'PRECONDITION'); await rejects(ana.call('record_review', opinion()), 'PRECONDITION'); await rejects(mei.call('mark_sample_leaked', leak), 'CONFLICT')
  await review(kim, { sample_digest: 'fresh' }); assert.equal((await look(zhou)).recommendation.recommended, true)
  // Voiding a sample that held an objection clears nothing by itself: somebody has to look again.
  await review(ana, { sample_digest: 'objected', verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] }); await mei.confirmed('mark_sample_leaked', { ...leak, sample_digest: 'objected' })
  assert.deepEqual(await refused(mei, 'set_default', change({ expected_generation: 1 })), ['no_independent_pass'])
  await review(kim, { sample_digest: 'newer' }); assert.equal((await look(zhou)).recommendation.recommended, true)
  await review(ana, { sample_digest: 'vetoed', verdict: 'fail', hard_failure: true }); await mei.confirmed('mark_sample_leaked', { ...leak, sample_digest: 'vetoed' }); await review(kim, { sample_digest: 'newest' })
  assert.deepEqual(await refused(mei, 'set_default', change({ expected_generation: 1 })), ['hard_failure'])
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run('DELETE FROM leaked_samples')), /permission denied/)
  assert.deepEqual(await w.env.db.tx({ user: 'user_lin', org: 'guild' }, (tx) => tx.rows('SELECT * FROM leaked_samples')), [])
})

test('whoever settles a disagreement sees each side\'s criteria and the cases they judged differently', async () => {
  const { mei, lin, kim, ana, bo } = await studio()
  const other = await add(lin, mei, share('judgment', { title: '另一条标准' })); await approve(mei, ana, other)
  await review(kim, { cases: [{ id: 'same', result: 'pass' }, { id: 'touching', result: 'pass', expected: false, observed: false }] })
  await review(ana, { rubric_ref: other, verdict: 'fail', reasons: '首尾相接仍有误报。', cases: [{ id: 'same', result: 'pass' }, { id: 'touching', result: 'fail', expected: false, observed: true, note: '第三句' }, { id: 'extra', result: 'fail' }] })
  const { preview } = await bo.call('adjudicate', { target: `capability:${CAP}@2`, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass', reasons: '第一位的依据更充分。' })
  assert.deepEqual(preview['已有意见'].map((o: any) => [o['意见'], o['评分规则'].ref, o['结论']]), [[1, 'judgment@1', '通过'], [2, other, '未通过']])
  assert.deepEqual(preview['结果不同的用例'], [
    { 编号: 'touching', 各方判断: [{ 意见: 1, 结果: '通过', 预期: false, 实际: false, 说明: null }, { 意见: 2, 结果: '未通过', 预期: false, 实际: true, 说明: '第三句' }] },
    { 编号: 'extra', 各方判断: [{ 意见: 1, 结果: '没有列入用例', 预期: null, 实际: null, 说明: null }, { 意见: 2, 结果: '未通过', 预期: null, 实际: null, 说明: null }] }])
  assert.doesNotMatch(JSON.stringify(preview), /kim|"ana"|user_/)
})

test('[D10] keepers can read back what was decided about a capability; members cannot', async () => {
  const { mei, kim, zhou } = await studio()
  await review(kim); await decide(mei); await decide(mei, { action: 'suspend', to_revision: undefined, expected_generation: 1, reason: '先停一周。' })
  await mei.call('record_adaptation_decision', { capability: `${CAP}@2`, env_id: 'env-b', task_scope: TASK, disposition: 'retest', reason: '新环境还没有测。' })
  const { history } = await look(mei)
  assert.deepEqual(new Set(history.map((h: any) => [h.kind, h.action, h.from_revision, h.to_revision, h.env_id, h.reason, h.by].join())), new Set([`adaptation,retest,2,2,env-b,新环境还没有测。,mei`, 'recommendation,suspend,2,2,env-a,先停一周。,mei', 'recommendation,promote,,2,env-a,新版减少误报。,mei']))
  assert.equal('history' in await look(zhou), false)
})

test('[D10] a learning record shows how its problem stands now', async () => {
  const { mei, ana, lin, zhou } = await studio()
  const { issue_id } = await mei.call('record_learning_event', { source: 'ci', event_id: 'e1', target: 'asset:skill@1', issue_type: 'boundary', severity: 'normal', attempt_alias: 't1' })
  const ref = await add(lin, mei, share('learning', { details: { ...complete.learning.details, issue_ref: issue_id } })); await approve(mei, ana, ref)
  const issue = async (r = ref) => (await zhou.call('get_version', { ref: r })).issue
  assert.deepEqual([(await issue()).issue_id, (await issue()).status, (await issue()).occurrences], [issue_id, 'open', 1])
  await mei.call('close_issue', { issue_id, changed: '边界改为左闭右开', follow_up_by: 'mei', watch_until: JUNE })
  await mei.call('record_learning_event', { source: 'ci', event_id: 'e2', target: 'asset:skill@1', issue_type: 'boundary', severity: 'normal', attempt_alias: 't2' })
  assert.deepEqual([(await issue()).status, (await issue()).occurrences], ['reopened', 2])
  assert.equal(await issue('learning@1'), null); assert.equal('issue' in await zhou.call('get_version', { ref: 'skill@1' }), false)
  const unseen = await mei.call('record_learning_event', { source: 'ci', event_id: 'e3', target: 'asset:skill@2', issue_type: 'boundary', severity: 'normal', attempt_alias: 't3' })
  const other = await add(lin, mei, share('learning', { details: { ...complete.learning.details, issue_ref: unseen.issue_id } })); await approve(mei, ana, other)
  assert.equal((await mei.call('get_version', { ref: other })).issue.status, 'open'); assert.equal(await issue(other), null, 'a problem of something hidden is not told')
})

test('every kind can get a date for its next review; when it has come, only a new review moves it on', async () => {
  const { w, s, mei, ana, lin } = await studio()
  const ref = await add(lin, mei, share('skill', { title: '另一项检查' })), ask = { ref, reason: '复验通过' }
  await review(ana, onAsset(ref))
  await rejects(mei.call('approve_version', { ...ask, revalidate_at: '2026-01-01T00:00:00Z' }), 'INVALID')
  const c = await mei.call('approve_version', { ...ask, revalidate_at: JUNE }); assert.equal(c.preview['复验日期'], JUNE)
  await mei.approve(c.intent_id); assert.equal((await mei.call('approve_version', {}, { intentId: c.intent_id })).revalidate_at, JUNE)
  const card = (await (await s('zhou')).call('suggest_assets', { task_kind: TASK, explicit: true })).cards.find((x: any) => x.ref === ref)
  assert(card.limits.includes('复验日期 2027-06-01 08:00（北京时间）'), JSON.stringify(card.limits))
  // Approved long ago without a date: a first or an earlier one needs no new evidence, and changes nothing else.
  const [before] = await w.sql(`SELECT status, verified_at, digest FROM asset_versions WHERE org_id='studio' AND asset_id='knowledge'`)
  assert.match((await mei.confirmed('approve_version', { ref: 'knowledge@1', reason: '每季核对', revalidate_at: JULY })).message, /复验日期/)
  await mei.confirmed('approve_version', { ref: 'knowledge@1', reason: '提前', revalidate_at: JUNE })
  assert.deepEqual((await w.sql(`SELECT status, verified_at, digest FROM asset_versions WHERE org_id='studio' AND asset_id='knowledge'`))[0], before)
  assert.deepEqual(await refused(mei, 'approve_version', { ref: 'knowledge@1', reason: '延后', revalidate_at: JULY }), ['no_independent_pass'], 'putting it off does')
  await rejects(mei.call('approve_version', { ref: 'knowledge@1', reason: '没有日期' }), 'PRECONDITION'); await rejects(lin.call('approve_version', { ref: 'knowledge@1', reason: 'x1', revalidate_at: JULY }), 'FORBIDDEN')
  assert.deepEqual((await lin.call('list_due_reviews')).items, [])
  w.clock = new Date(JUNE)
  const [zhou, keeper, judge] = [await s('zhou'), await s('mei'), await s('ana')], due = async () => (await zhou.call('list_due_reviews')).items.map((i: any) => [i.ref, i.kind, i.due[0].since.toISOString(), 'decision' in i])
  assert.deepEqual((await due()).sort(), [['knowledge@1', 'knowledge', JUNE, false], [ref, 'skill', JUNE, false]].sort())
  assert.equal((await zhou.call('get_version', { ref })).usable, false)
  assert.deepEqual(await refused(keeper, 'approve_version', { ...ask, revalidate_at: JULY }), ['no_independent_pass'], 'the old pass has had its time')
  await review(judge, onAsset(ref, { sample_digest: 'june' }))
  const again = await keeper.call('approve_version', { ...ask, revalidate_at: JULY }); assert.deepEqual([again.preview['原复验日期'], again.preview['复验日期'], again.preview['独立复验'].length], [JUNE, JULY, 1])
  await keeper.approve(again.intent_id); await keeper.call('approve_version', {}, { intentId: again.intent_id }); await drainOutbox(w.env)
  assert.deepEqual([(await zhou.call('get_version', { ref })).usable, (await due()).length], [true, 1])
  assert.deepEqual((await w.sql(`SELECT asset_id||'@'||revision AS ref, previous_at, cardinality(reviews) AS n FROM revalidations ORDER BY id`)).map((r) => [r.ref, r.previous_at?.toISOString() ?? null, r.n]), [['knowledge@1', null, 0], ['knowledge@1', JULY, 0], [ref, JUNE, 1]])
})

test('a decision keeps its own review date until a keeper sets another', async () => {
  const { w, s, mei, lin, ana } = await studio()
  const ref = await add(lin, mei, share('decision'))      // its own date is 1 March
  await review(ana, onAsset(ref)); await mei.confirmed('approve_version', { ref, reason: '通过', revalidate_at: JUNE })
  w.clock = new Date('2027-04-01T00:00:00Z'); assert.deepEqual((await (await s('zhou')).call('list_due_reviews')).items, [])
  w.clock = new Date(JUNE); const [item] = (await (await s('zhou')).call('list_due_reviews')).items
  assert.deepEqual([item.ref, item.kind, item.due[0].since.toISOString(), item.decision.choice], [ref, 'decision', JUNE, '保留人工终审'])
})

test('a recommendation has its own date in each environment, and is renewed only by a new review there', async () => {
  const { w, s, mei, kim } = await studio()
  for (const [env_id, revalidate_at] of [['env-a', JUNE], ['env-b', undefined]]) { await review(kim, { env_id }); await decide(mei, { env_id, revalidate_at }) }
  await rejects(mei.call('set_default', change({ action: 'suspend', to_revision: undefined, expected_generation: 1, revalidate_at: JULY })), 'INVALID')
  assert.deepEqual([(await look(mei)).revalidate_at?.toISOString(), (await look(mei, { env_id: 'env-b' })).revalidate_at], [JUNE, null])
  const zhou0 = await s('zhou'), card = (await zhou0.call('suggest_assets', { task_kind: TASK, env_id: 'env-a', explicit: true })).cards.find((x: any) => x.ref === 'skill@2')
  assert(card.limits.includes('复验日期 2027-06-01 08:00（北京时间）'))
  assert.deepEqual(await refused(mei, 'set_default', change({ expected_generation: 1, revalidate_at: JULY })), ['new_review_needed'])
  w.clock = new Date(JUNE)
  const [zhou, keeper, judge] = [await s('zhou'), await s('mei'), await s('kim')]
  assert.deepEqual([(await look(zhou)).recommendation.recommended, (await look(zhou, { env_id: 'env-b' })).recommendation.recommended], [false, true])
  assert.deepEqual((await zhou.call('suggest_assets', { task_kind: TASK, env_id: 'env-a', explicit: true })).cards.filter((x: any) => x.ref === 'skill@2'), [])
  assert.deepEqual((await zhou.call('list_due_reviews')).items.map((i: any) => [i.ref, i.kind, i.env_id, i.task_scope, i.owner]), [[`${CAP}@2`, 'capability', 'env-a', TASK, 'mei']])
  assert.deepEqual(await refused(keeper, 'set_default', change({ expected_generation: 1 })), ['revalidation_due'])
  await review(judge, { env_id: 'env-b', sample_digest: 'june' }); assert.deepEqual(await refused(keeper, 'set_default', change({ expected_generation: 1, revalidate_at: JULY })), ['new_review_needed'], 'another environment proves nothing here')
  await review(judge, { sample_digest: 'june' }); assert.equal((await decide(keeper, { expected_generation: 1, revalidate_at: JULY })).revalidate_at, JULY)
  assert.deepEqual([(await look(zhou)).recommendation.recommended, (await zhou.call('list_due_reviews')).items], [true, []])
})

test('an author reads what was said about their version and what became of it, never by whom', async () => {
  const { w, mei, ana, bo, lin, kim, zhou } = await studio(true)
  const mine = async (ref: string) => (await lin.call('get_my_contributions')).versions.find((v: any) => v.ref === ref)
  const ref = await add(lin, mei, share('skill', { title: '另一项检查' }))
  assert.deepEqual([(await mine(ref)).state, (await mine(ref)).reviews], ['已接受，待独立验证', []])
  const page = await ana.call('record_review', opinion(onAsset(ref))); assert.equal(page.preview['理由给谁看'], '维护人、其他评审人和这个版本的作者。作者看不到你的名字。')
  await review(ana, onAsset(ref, { verdict: 'fail', reasons: '首尾相接时仍会误报。', cases: [{ id: 'c1', result: 'fail' }] }))
  await review(bo, onAsset(ref, { reviewer_kind: 'model', reasons: '模型认为可以。' }))
  assert.deepEqual([(await mine(ref)).state, (await mine(ref)).reviews], ['已接受，待独立验证', []], 'nothing yet: others have still to judge it, and could hear of it from the author')
  for (const [s, reasons] of [[mei, '边界没有写清。'], [bo, '相邻的两条也报了。']] as const) await review(s, onAsset(ref, { verdict: 'fail', reasons, cases: [{ id: 'c1', result: 'fail' }] }))
  assert.deepEqual([(await mine(ref)).state, (await mine(ref)).reviews], ['需补证据', ['首尾相接时仍会误报。', '边界没有写清。', '相邻的两条也报了。'].map((reasons) => ({ verdict: 'fail', reasons }))])
  // Told before the author could read them: only the outcome is shown.
  await w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','r-old','asset','skill',1,'s','judgment@1','user_zhou','human',true,'pass','PRIVATE-REASON')`)
  assert.deepEqual([(await mine('skill@1')).state, (await mine('skill@1')).reviews, (await mine('skill@1')).improvements], ['独立验证通过', [{ verdict: 'pass', reasons: null }], []])
  const next = await submit(zhou, fix(), 'propose_change'); assert.deepEqual((await mine('skill@1')).improvements, [], 'a proposal alone is nobody\'s business yet')
  await accept(mei, next.submission_id)
  const { issue_id } = await mei.call('record_learning_event', { source: 'ci', event_id: 'e1', target: 'asset:skill@1', issue_type: 'boundary', severity: 'normal', attempt_alias: 't1' })
  await mei.call('close_issue', { issue_id, changed: '边界改为左闭右开', follow_up_by: 'mei', watch_until: JUNE })
  assert.deepEqual((await mine('skill@1')).improvements.map((i: any) => [i.kind, i.text, i.ref]).sort(), [['change', '首尾相接不再误报', null], ['issue', '边界改为左闭右开', null]])
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id='skill' AND revision=3`)
  assert.equal((await mine('skill@1')).improvements.find((i: any) => i.kind === 'change').ref, 'asset:skill@3')
  await review(kim, { target: 'asset:skill@2', env_id: undefined, verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] })
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id='skill' AND revision=2`)
  assert.equal((await mei.call('get_my_contributions')).versions.find((v: any) => v.ref === 'skill@2').state, '需补证据', 'approved once, and found wanting since')
  assert.doesNotMatch(JSON.stringify((await lin.call('get_my_contributions')).versions), /PRIVATE-REASON|模型认为|ana|"bo"|kim|zhou|mei|user_/)
  assert.deepEqual((await zhou.call('get_my_contributions')).versions.map((v: any) => v.ref), ['skill@3'], 'nobody sees what was said about somebody else\'s')
})

test('[D04] whoever still has to judge a version is not told who wrote the parts under review', async () => {
  const { ana, mei, zhou, kim } = await studio(true)
  const authors = async (s: Session) => (await look(s, { revision: 2 })).method.map((m: any) => [m.ref, m.author !== null])
  const blind = [['judgment@1', true], ['knowledge@1', true], ['skill@2', false], ['workflow@1', true]]
  assert.deepEqual((await authors(ana)).sort(), blind); assert.deepEqual((await authors(kim)).sort(), blind)
  assert((await authors(mei)).every(([, known]: [string, boolean]) => known), 'mei wrote part of it')
  await review(ana); assert((await authors(ana)).every(([, known]: [string, boolean]) => known))
  assert((await look(zhou)).method.every((m: any) => m.author !== null), 'what is approved keeps its author')
})

test('the reviewer a submitter named can review the accepted version at once, as long as they stayed', async () => {
  const { w, s, mei, lin, kim, zhou } = await studio()
  const send = async (reviewer_id: string) => (await submit(lin, share('skill', { title: `给 ${reviewer_id}`, reviewer_id }))).submission_id
  const { ref } = await accept(mei, await send('user_kim'))
  assert.equal((await kim.call('get_version', { ref })).status, 'candidate'); await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  assert.equal((await review(kim, onAsset(ref))).independent, true)
  assert.deepEqual(await w.sql(`SELECT user_id, actions, revision FROM grants WHERE asset_id=$1`, [ref.split('@')[0]]), [{ user_id: 'user_kim', actions: ['read', 'review'], revision: 1 }])
  const later = await send('user_kim'); await mei.confirmed('remove_member', { user_id: 'user_kim' })
  const gone = await accept(mei, later); assert.deepEqual(await w.sql(`SELECT 1 FROM grants WHERE asset_id=$1`, [gone.ref.split('@')[0]]), [])
  const own = await accept(mei, await send('user_ana')); assert.deepEqual(await w.sql(`SELECT 1 FROM grants WHERE asset_id=$1`, [own.ref.split('@')[0]]), [], 'a maintainer needs no grant')
  assert.equal((await (await s('ana')).call('get_version', { ref: own.ref })).status, 'candidate')
})
