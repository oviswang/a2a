import test from 'node:test'
import { byColleague } from './second-author.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rejects, world, type Session, type World } from '../harness.ts'
import { addLink } from '#domain/capabilities/graph.ts'
import { capabilityState } from '#domain/capabilities/state.ts'
import { drainOutbox } from '#domain/worker.ts'
import type { Ctx } from '#core/types.ts'
import type { AppError } from '#core/errors.ts'
import { accept, applicability, approve, complete, share, submit, judgeAll } from './assets-fixtures.ts'
import { sweepExpired } from '../../apps/service/jobs.ts'

const CAP = 'subtitle-check', TASK = 'subtitle_check'

/** studio plus two more maintainers who wrote nothing, and one member asked to review the candidate skill. */
async function studio(meiWrote = false) {
  const w = await world(); if (!meiWrote) await byColleague(w)
  await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('bo', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim','skill',2,'user_kim','{review}','internal_review','user_mei')`)
  await env(w, 'env-a')
  const s = (u: string) => w.session(u, 'claude_code', 'studio')
  return { w, mei: await s('mei'), ana: await s('ana'), bo: await s('bo'), kim: await s('kim'), lin: await s('lin'), zhou: await w.session('zhou', 'codex', 'studio') }
}
/** An environment with a fixed id, arranged directly; T09 goes through report_model_version. */
const env = (w: World, id: string, over: Record<string, string | null> = {}) => {
  const e = { model_revision: 'r1', client_version: '1.0', tools_digest: 't', config_digest: 'c', confidence: 'reported', ...over }
  return w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio',$1,'p','m',$2,'claude_code',$3,$4,$5,$6,$1,'user_mei')`,
    [id, e.model_revision, e.client_version, e.tools_digest, e.config_digest, e.confidence])
}
const opinion = (over: Record<string, unknown> = {}) => ({
  target: `capability:${CAP}@2`, baseline_rev: 1, env_id: 'env-a', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true,
  cases: [{ id: 'touching', result: 'pass', expected: false, observed: false }], reasons: '首尾相接不再误报，交叉一毫秒仍能发现。', ...over,
})
const review = (s: Session, over: Record<string, unknown> = {}) => s.confirmed('record_review', opinion(over))
const change = (over: Record<string, unknown> = {}) => ({ capability_id: CAP, task_scope: TASK, env_id: 'env-a', action: 'promote', to_revision: 2, expected_generation: 0, reason: '新版减少误报。', ...over })
const decide = (s: Session, over: Record<string, unknown> = {}) => s.confirmed('set_default', change(over))
const look = async (s: Session, over: Record<string, unknown> = {}) => (await s.call('get_capability', { capability_id: CAP, env_id: 'env-a', ...over })).items[0]
const codes = (e: AppError) => (e.details!['reasons'] as { code: string }[]).map((r) => r.code)
const pointer = (w: World) => w.sql(`SELECT capability_revision AS rev, status, generation AS gen FROM defaults WHERE org_id='studio' ORDER BY env_id`)
const graph = (w: World) => w.sql('SELECT * FROM links ORDER BY org_id, link_id')
/** A small capability whose two versions have separate licenses. */
async function twoVersions(w: World, by: Session) {
  for (const r of [1, 2]) {
    await w.sql(`INSERT INTO licenses(org_id,license_id,label,purposes,can_read,can_download,can_export,valid_from,created_by) VALUES ('studio',$1,$1,'{internal_production}',true,true,true,'2026-12-01','user_mei')`, [`cut-l${r}`])
    if (r === 1) await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','cut','skill','user_mei')`)
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status) VALUES ('studio','cut',$1,'skill','剪辑检查','user_lin','lin','org',$2,$2,'{"inputs":"a","steps":"b","outputs":"c"}','d',$3,'candidate')`,
      [r, `cut-l${r}`, { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }])
    const body = { capability_id: 'cut-check', title: '剪辑检查', scope: '单轨', applicability: { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }, required: [`cut@${r}`] }
    await (r === 1 ? by.call('create_capability', body) : by.call('publish_capability_version', { ...body, base_revision: 1 }))
  }
}
const cut = { capability_id: 'cut-check' }, cutReview = (r: number) => ({ target: `capability:cut-check@${r}`, baseline_rev: undefined })

/** Does exactly what the received text says: check each span, then compare with the operator written in it. Nothing falls back to the service's own rule. */
const following = (steps: string) => {
  const [, op] = /先校验起止.*max\(start\) (<=|<) min\(end\)/.exec(steps) ?? assert.fail(`cannot follow: ${steps}`)
  return ([a, b, c, d]: number[]): boolean | null => (a! >= b! || c! >= d! ? null : op === '<' ? Math.max(a!, c!) < Math.min(b!, d!) : Math.max(a!, c!) <= Math.min(b!, d!))
}
const reference = (name: string) => JSON.parse(readFileSync(new URL(`../../reference/fixtures/${name}.json`, import.meta.url), 'utf8'))
const skillOf = (c: any) => c.method.find((m: any) => m.kind === 'skill')

test('[A04] zhou reuses the approved subtitle rule: touching is fine, one millisecond of crossing is not', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  const got = await look(zhou, { language: 'zh', market: 'demo' })
  assert.equal(got.recommendation.recommended, true, JSON.stringify(got.recommendation))
  assert.equal(skillOf(got).ref, 'skill@2')
  assert.deepEqual(await w.sql('SELECT author_id FROM capability_versions WHERE capability_id=$1 AND revision=2', [CAP]), [{ author_id: 'user_lin' }], 'lin put this capability together')
  const check = following(skillOf(got).content.steps), examples = reference('organizations').subtitle_examples
  assert.deepEqual(examples.map((e: any) => [e.a, e.b]), [[[0, 1000], [1000, 2400]], [[0, 1000], [999, 2400]]], 'touching, and crossing by one millisecond')
  assert.deepEqual(examples.map((e: any) => check([...e.a, ...e.b])), [false, true]); assert.deepEqual(examples.map((e: any) => e.overlap), [false, true])
  // The reuse is on record as his own statement, with the version he worked from.
  await zhou.call('report_use', { explicit: true, ref: `capability:${got.ref}`, purpose: 'internal_production', task_alias: 'episode-8' })
  assert.deepEqual(await w.sql('SELECT user_id, client_kind, ref_id, ref_rev FROM uses'), [{ user_id: 'user_zhou', client_kind: 'codex', ref_id: CAP, ref_rev: 2 }])
})

test('a card for a part that was reviewed with its capability says so, instead of saying that nobody reviewed it', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  const find = async () => (await zhou.call('suggest_assets', { task_kind: TASK, env_id: 'env-a', explicit: true })).cards.find((c: any) => c.ref === 'skill@2'), card = await find()
  assert(card.why.includes('已在当前环境验证')); assert(card.why.includes(`所属能力 ${CAP}@2 有独立真人复验`), JSON.stringify(card.why))
  assert(!card.why.includes('有独立真人复验')); assert.doesNotMatch(JSON.stringify(card.limits), /复验记录/)
  // Once another part of the capability is stopped, the capability is not named as if it could be used.
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='workflow'`)
  const later = await find()
  assert(later.limits.includes('只随所属能力做过独立真人复验，那项能力目前不能使用')); assert(!JSON.stringify(later).includes(CAP))
})

test('[T01] both stored versions, read from the service and followed as written, give 4/5 and 5/5 on the recorded samples', async () => {
  const { mei } = await studio(), cases = reference('trial').cases as [number, number, number, number, boolean | null][]
  const passed = async (revision: number) => { const check = following(skillOf(await look(mei, { revision })).content.steps); return cases.map((c) => check(c.slice(0, 4) as number[]) === c[4]) }
  assert.deepEqual([await passed(1), await passed(2)], [[false, true, true, true, true], [true, true, true, true, true]])
})

test('[A05] a new version changes the default only after an independent pass and the maintainer\'s own confirmation', async () => {
  const { w, mei, kim, zhou } = await studio()
  const { use_id } = await zhou.call('report_use', { explicit: true, ref: `capability:${CAP}@1`, purpose: 'internal_production', task_alias: 'episode-7' })
  await zhou.call('give_feedback', { use_id, note: '首尾相接被误报。', counterexample: { input: [0, 1000, 1000, 1800], expected: false, observed: true } })
  // The colleague's counterexample becomes a proposal, the proposal a version, and that version part of a new capability version.
  const old = (await zhou.call('get_version', { ref: 'skill@1' })).payload
  const proposal = await submit(zhou, { baseline_ref: 'skill@1', payload: { ...old, steps: '先校验起止，再判断 max(start) < min(end)，相等不算重叠' }, details: complete.skill.details, applicability, origin: { org_id: 'studio' },
    counterexample: { input: '[0,1000) 与 [1000,1800)', expected: '不重叠', observed: '提示重叠' }, expected_change: '首尾相接不再误报', regression_refs: ['failure@1'], rollback_ref: 'skill@1', rollback_when: '一周内误报两次' }, 'propose_change')
  const { ref } = await accept(mei, proposal.submission_id)
  assert.equal(ref, 'skill@3')
  const published = await mei.call('publish_capability_version', { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: [ref, 'judgment@1', 'knowledge@1'], evidence: ['failure@1'] })
  assert.deepEqual([published.ref, published.status], [`${CAP}@3`, 'candidate'])
  const next = change({ to_revision: 3 }), target = `capability:${CAP}@3`
  assert.deepEqual(codes(await rejects(mei.call('set_default', next), 'NOT_READY')), ['regression_not_run', 'no_independent_pass'])
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g-kim-3','skill',3,'user_kim','{review}','internal_review','user_mei')`)
  await review(kim, { target })
  assert.deepEqual(codes(await rejects(mei.call('set_default', next), 'NOT_READY')), ['regression_not_run'], 'the failure this change is meant to fix has to be run again')
  await review(kim, { target, cases: [{ id: 'failure@1', result: 'pass' }] })
  const asked = await mei.call('set_default', change({ to_revision: 3 }))
  assert.equal(asked.status, 'confirmation_required')
  const title = (await mei.call('get_version', { ref })).title
  assert.deepEqual(asked.preview['同时批准的资料'], [{ title, ref: 'skill@3', 作者: 'zhou', 维护人: 'mei' }], 'the page names what is approved, next to the exact version, and whose it is')
  assert.deepEqual(asked.preview['目标版本'], { title: '字幕边界检查', ref: `${CAP}@3` })
  await rejects(mei.call('set_default', {}, { intentId: asked.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.deepEqual(await pointer(w), [], 'neither the review nor the request moves the pointer')
  await mei.approve(asked.intent_id)
  await mei.call('set_default', {}, { intentId: asked.intent_id })
  assert.deepEqual(await pointer(w), [{ rev: 3, status: 'active', gen: 1 }])
  const now = await look(zhou), before = await look(zhou, { revision: 1 }), skill = (c: any) => c.method.find((m: any) => m.kind === 'skill')
  assert.deepEqual([now.ref, skill(now).ref, now.recommendation.recommended], [`${CAP}@3`, 'skill@3', true]); assert.match(skill(now).content.steps, /相等不算重叠/)
  assert.deepEqual([before.ref, skill(before).ref, before.recommendation.recommended], [`${CAP}@1`, 'skill@1', false])
  assert.deepEqual(skill(before).content, old, 'the old text is unchanged')
})

test('[K03] a same-named capability cannot reference another organization\'s version, and learns nothing about it', async () => {
  const { w, mei } = await studio()
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('guild','guild-rule','skill','user_lin')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('guild','guild-rule',1,'skill','GUILD-ONLY','user_lin','lin','org','r','guild-internal-demo','{}','d','verified')`)
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('guild','shared-name','user_lin')`)
  const before = await graph(w)
  const make = (ref: string) => mei.call('create_capability', { capability_id: 'shared-name', title: '字幕检查', scope: '单轨', applicability: { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }, required: [ref] })
  const link = (dst: string) => mei.call('link_assets', { src: `capability:${CAP}@2`, dst, relation: 'depends_on', requirement: 'required', basis: '同名规则' })
  for (const attempt of [(id: string) => make(`${id}@1`), (id: string) => link(`asset:${id}@1`)]) {
    const a = await rejects(attempt('guild-rule'), 'NOT_FOUND'), b = await rejects(attempt('no-such-rule'), 'NOT_FOUND')
    assert.deepEqual([a.message, a.details], [b.message, b.details], 'indistinguishable from something that does not exist')
    assert.doesNotMatch(JSON.stringify([a.message, a.details ?? null]), /GUILD|guild/)
  }
  assert.deepEqual(await graph(w), before)
  assert.deepEqual(await w.sql(`SELECT 1 FROM capabilities WHERE org_id='studio' AND capability_id='shared-name'`), [], 'nothing half-written')
  assert.doesNotMatch(JSON.stringify([w.logs, await w.sql(`SELECT * FROM audit_log WHERE org_id='studio'`)]), /guild-rule|GUILD-ONLY/)
})

test('[K07] a recorded use keeps its version after the default moves', async () => {
  const { w, mei, kim, zhou } = await studio()
  await zhou.call('report_use', { explicit: true, ref: `capability:${CAP}@1`, purpose: 'internal_production', task_alias: 'episode-7' })
  const before = await w.sql('SELECT * FROM uses')
  await review(kim); await decide(mei)
  assert.equal((await look(zhou)).ref, `${CAP}@2`)
  assert.deepEqual(await w.sql('SELECT * FROM uses'), before)
  const [use] = before, opened = await look(zhou, { capability_id: use.ref_id, revision: use.ref_rev })
  assert.deepEqual([opened.ref, opened.method.find((m: any) => m.kind === 'skill').ref], [`${CAP}@1`, 'skill@1'])
})

test('an expired license on a required part stops the recommendation at once, and only keepers learn why', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  await w.sql(`UPDATE licenses SET valid_until=$1 WHERE org_id='studio'`, [w.clock])
  const member = await look(zhou)
  assert.deepEqual([member.available, member.recommendation.recommended, member.recommendation.why], [false, false, '当前不可用。'])
  assert.equal(['method', 'evidence', 'optional', 'opinions'].some((k) => k in member) || 'reasons' in member.recommendation, false)
  assert(JSON.stringify((await look(mei)).recommendation.reasons).includes('license_expired'))
  assert(codes(await rejects(mei.call('set_default', change({ expected_generation: 1 })), 'NOT_READY')).includes('license_expired'))
})

test('hidden parts: a required one only makes the capability unavailable, an optional one leaves no trace', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  const add = (id: string) => w.sql(`WITH a AS (INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'resource','user_mei')) SELECT 1`, [id])
    .then(() => w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio',$1,1,'resource','SECRET-TITLE','user_mei','mei','restricted','r','studio-internal-demo','{"expires_at":"2027-04-30"}','d','verified')`, [id]))
  const put = (id: string, requirement: string) => w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by,created_at) VALUES ('studio',$1,'capability',$2,2,'asset',$1,1,'uses_resource',$3,'b','user_mei','2020-01-01')`, [id, CAP, requirement])
  await add('secret-optional'); const plain = await look(zhou); await put('secret-optional', 'optional')
  assert.deepEqual(await look(zhou), plain, 'no name, title, count or note')
  assert((await look(mei)).optional.some((o: any) => o.ref === 'secret-optional@1'))
  await add('secret-required'); await put('secret-required', 'required')
  const got = await look(zhou)
  assert.equal(got.recommendation.why, '当前不可用。')
  assert.doesNotMatch(JSON.stringify(got), /secret|SECRET/)
  const ana = await look(await w.session('ana', 'claude_code', 'studio'))      // a maintainer without a grant
  assert(ana.recommendation.reasons.some((r: any) => r.code === 'part_hidden')); assert.doesNotMatch(JSON.stringify(ana), /secret|SECRET/)
})

test('[T06] without an independent pass nothing is recommended to the organization', async () => {
  const { w, mei, lin, kim, zhou } = await studio(true)
  const blocked = async (why: string) => { assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes(why)); assert.equal((await look(zhou)).recommendation.recommended, false) }
  await blocked('no_independent_pass')
  await review(lin); await review(mei); await blocked('no_independent_pass')            // both wrote part of it
  await review(kim, { verdict: 'not_run', cases: [{ id: 'touching', result: 'not_run' }] }); await blocked('no_independent_pass')
  await review(kim, { env_id: undefined }); await blocked('no_independent_pass')         // names no environment
  await review(kim, { holdout: false }); await blocked('no_holdout')
  // Nor does it reach colleagues by another way: not as a suggestion, a search result or a readable version.
  for (const out of [await zhou.call('suggest_assets', { task_kind: TASK, explicit: true, env_id: 'env-a' }), await zhou.call('search_assets', { query: '字幕' })]) assert.doesNotMatch(JSON.stringify(out), /skill@2/)
  await rejects(zhou.call('get_version', { ref: 'skill@2' }), 'NOT_FOUND')
  assert.deepEqual(await pointer(w), [])
  // Even a pointer written past the service is not recommended without the evidence.
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,updated_by) VALUES ('studio',$1,$2,'env-a',1,'user_mei')`, [CAP, TASK])
  assert.deepEqual([(await look(zhou)).ref, (await look(zhou)).recommendation.recommended], [`${CAP}@1`, false])
})

test('[T07] a veto item or a disagreement blocks promotion, whatever else passed', async () => {
  const { w, mei, kim, ana } = await studio()
  await review(kim)
  await review(ana, { sample_digest: 'sample-two', verdict: 'fail', reasons: '同一样本里仍有误报。' })
  await review(kim, { sample_digest: 'sample-two' })
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['dispute'], 'the disagreement alone is enough')
  const v = await review(kim, { sample_digest: 'sample-three', verdict: 'pass', cases: [{ id: 'a', result: 'pass' }, { id: 'leak', result: 'fail', must_pass: true }] })
  assert.equal(v.hard_failure, true, 'computed from the cases, not from the overall verdict')
  assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes('hard_failure'))
  assert.deepEqual(await pointer(w), [])
})

test('a veto alone blocks, and a third person cannot lift it', async () => {
  const { mei, kim, ana } = await studio(true)
  await review(kim); await review(ana, { hard_failure: true })
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['hard_failure', 'own_part'])
})

test('[T08] two maintainers confirm the same change at once: exactly one wins, the other gets a baseline conflict', async () => {
  const { w, mei, kim, ana } = await studio()
  for (const [type, id] of [['capability', CAP], ['asset', 'skill']]) await mei.confirmed('assign_maintainer', { type, id, user_id: 'user_ana' })               // one is assigned, the other owns the organization
  await review(kim)
  for (const generation of [0, 1, 2]) {
    const asked = await Promise.all([mei, ana].map(async (s) => { const c = await s.call('set_default', change({ expected_generation: generation })); await s.approve(c.intent_id); return () => s.call('set_default', {}, { intentId: c.intent_id }) }))
    const done = await Promise.allSettled(asked.map((go) => go()))
    assert.deepEqual(done.map((d) => (d.status === 'fulfilled' ? 'ok' : (d.reason as AppError).code)).sort(), ['BASELINE_CONFLICT', 'ok'])
    assert.deepEqual(await pointer(w), [{ rev: 2, status: 'active', gen: generation + 1 }])
  }
  assert.equal((await w.sql('SELECT * FROM default_events')).length, 3, 'the loser leaves no event')
  // Publishing the next version from the same base ends the same way: one text is kept whole, the other is refused.
  const next = { capability_id: CAP, base_revision: 2, scope: '单轨字幕', applicability, required: ['skill@2', 'judgment@1'] }
  const published = await Promise.allSettled([mei.call('publish_capability_version', { ...next, title: '梅的版本' }), ana.call('publish_capability_version', { ...next, title: '安的版本' })])
  assert.deepEqual(published.map((d) => (d.status === 'fulfilled' ? d.value.ref : (d.reason as AppError).code)).sort(), ['BASELINE_CONFLICT', `${CAP}@3`])
  assert.deepEqual(await w.sql(`SELECT revision, title FROM capability_versions WHERE org_id='studio' AND capability_id=$1 AND revision>2`, [CAP]), [{ revision: 3, title: published[0].status === 'fulfilled' ? '梅的版本' : '安的版本' }])
})

test('[T09] a new model version starts as unverified and the old evidence stays', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  const history = await w.sql('SELECT * FROM reviews')
  const { env_id: next } = await zhou.call('report_model_version', { provider: 'p', model: 'm', model_revision: 'r2', client: 'claude_code', client_version: '1.0', tools_digest: 't', config_digest: 'c', confidence: 'reported' })
  const fresh = await look(zhou, { env_id: next })
  assert.deepEqual([fresh.recommendation.recommended, fresh.recommendation.label], [false, '待验证'])
  assert.deepEqual(fresh.environments.map((e: any) => [e.env_id, e.label]), [[next, '待验证'], ['env-a', '推荐']])
  assert.equal((await look(zhou)).recommendation.recommended, true, 'the old combination is untouched')
  assert.deepEqual(await w.sql('SELECT * FROM reviews'), history)
  assert(codes(await rejects(mei.call('set_default', change({ env_id: next })), 'NOT_READY')).includes('no_independent_pass'))
  const none = await look(zhou, { env_id: undefined })
  assert.deepEqual([none.recommendation.recommended, none.recommendation.label], [false, '待验证'])
})

test('an environment with an unknown part never qualifies, even with a pass recorded in it', async () => {
  const { w, mei, kim } = await studio()
  await env(w, 'env-u', { model_revision: null, confidence: 'unknown' }); await env(w, 'env-v', { config_digest: null })
  for (const e of ['env-u', 'env-v']) {
    await review(kim, { env_id: e })
    assert(codes(await rejects(mei.call('set_default', change({ env_id: e })), 'NOT_READY')).includes('env_unknown'))
  }
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ env_id: undefined })), 'NOT_READY')), ['env_unknown'])
})

test('[T10] a critical counterexample returns and the old license has expired: suspended, never rolled back', async () => {
  const { w, mei, ana, zhou } = await studio()
  await twoVersions(w, mei)
  await review(ana, cutReview(1)); await decide(mei, { ...cut, to_revision: 1 })
  await review(ana, cutReview(2)); await decide(mei, { ...cut, to_revision: 2, expected_generation: 1 })
  assert.equal((await look(zhou, cut)).recommendation.recommended, true)
  const failure = (n: number, severity: string) => mei.call('record_learning_event', { source: 'ci', event_id: `e${n}`, target: 'capability:cut-check@2', env_id: 'env-a', issue_type: 'boundary', severity, attempt_alias: `try-${n}` })
  await failure(1, 'normal')
  assert.equal((await failure(2, 'critical')).occurrences, 2)
  const now = await look(zhou, cut)
  assert.deepEqual([now.ref, now.recommendation.recommended], ['cut-check@2', false], 'blocked before anyone reacts, with no silent switch to the old version')
  await mei.call('manage_license', { action: 'update', license_id: 'cut-l1', valid_until: new Date(w.clock.getTime() + 3600_000).toISOString() }); w.advance(61)      // it runs out by itself
  const back = { ...cut, action: 'rollback', to_revision: 1, expected_generation: 3, reason: '关键反例再次出现。' }
  const asked = await mei.call('set_default', change(back))
  assert.match(JSON.stringify(asked.preview['注意']), /只会暂停推荐/)
  await mei.approve(asked.intent_id)
  const out = await mei.call('set_default', {}, { intentId: asked.intent_id })
  assert.deepEqual([out.status, out.rolled_back, out.revision], ['suspended', false, 2]); assert(out.reasons.some((r: any) => r.code === 'license_expired'))
  assert.deepEqual(await pointer(w), [{ rev: 2, status: 'suspended', gen: 4 }])
  assert.equal((await look(zhou, cut)).recommendation.recommended, false)
  assert.deepEqual((await w.sql('SELECT action FROM default_events ORDER BY id')).map((e) => e.action), ['promote', 'promote', 'suspend', 'suspend'])
})

test('rollback to a version that still passes every check moves the pointer', async () => {
  const { w, mei, ana } = await studio()
  await twoVersions(w, mei)
  await review(ana, cutReview(1)); await decide(mei, { ...cut, to_revision: 1 })
  await review(ana, cutReview(2)); await decide(mei, { ...cut, to_revision: 2, expected_generation: 1 })
  const out = await decide(mei, { ...cut, action: 'rollback', to_revision: 1, expected_generation: 2 })
  assert.deepEqual([out.status, out.rolled_back, out.revision], ['active', true, 1])
  await rejects(mei.call('set_default', change({ ...cut, action: 'rollback', to_revision: 2, expected_generation: 3 })), 'PRECONDITION')
})

test('[D04] two reviewers disagree: both reasons are kept, and nothing passes until a third person settles it', async () => {
  const { w, mei, kim, ana, bo, zhou } = await studio(true)
  const sample = { sample_digest: 'spoiler-line' }
  await review(kim, { ...sample, reasons: '观众此时已经知道答案，不算剧透。' })
  const second = await review(ana, { ...sample, verdict: 'fail', reasons: '关键名词早于转场出现，属于剧透。', cases: [{ id: 'spoiler', result: 'fail' }] })
  assert.equal(second.needs_adjudication, true)
  assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes('dispute'))
  assert.equal((await look(zhou)).recommendation.recommended, false)
  const ruling = { target: `capability:${CAP}@2`, sample_digest: 'spoiler-line', env_id: 'env-a', verdict: 'pass', reasons: '前一集已揭示该名词。' }
  for (const s of [kim, ana, mei]) await rejects(s.call('adjudicate', { ...ruling }), 'FORBIDDEN')          // either reviewer, or an author
  await rejects(zhou.call('adjudicate', { ...ruling }), 'NOT_FOUND')
  const out = await bo.confirmed('adjudicate', { ...ruling })
  assert.equal(out.settles.length, 2)
  const own = await look(mei, { revision: 2 }), kept = await look(await w.session('bo', 'claude_code', 'studio'), { revision: 2 })
  assert.deepEqual([...own.opinions.map((o: any) => [o.reviewer, o.reviewer_id]), [own.rulings[0].adjudicator, own.rulings[0].adjudicator_id]], Array(3).fill([null, null]), 'mei wrote part of it: she reads what was said, not who said it')
  assert.deepEqual(own.opinions.map((o: any) => o.reasons), kept.opinions.map((o: any) => o.reasons))
  assert.deepEqual(kept.opinions.map((o: any) => [o.reviewer, o.verdict, o.reasons]), [['kim', 'pass', '观众此时已经知道答案，不算剧透。'], ['ana', 'fail', '关键名词早于转场出现，属于剧透。']])
  assert.equal(kept.rulings[0].reasons, ruling.reasons)
  await rejects(mei.call('set_default', change()), 'NOT_READY'); await mei.confirmed('assign_maintainer', { type: 'capability', id: CAP, user_id: 'user_bo' }); await mei.confirmed('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_bo' })
  await decide(bo); assert.equal((await look(zhou)).recommendation.recommended, true, 'recommended by somebody who wrote none of it')
  await rejects(bo.call('adjudicate', { ...ruling }), 'PRECONDITION')
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run('DELETE FROM reviews')), /permission denied/, 'opinions cannot be erased')
})

test('[D05] a method proven in one language is shown with its limits and never recommended for other markets', async () => {
  const { w, mei, kim, zhou } = await studio(); await judgeAll(w)
  // Version 3 claims every market the organization works in; its parts and its success case are zh/demo only.
  const claim = { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕，毫秒', required: ['knowledge@1', 'skill@2', 'workflow@1', 'judgment@1'], evidence: ['success@1'] }
  const names = { task_kinds: [TASK], languages: ['zh', 'en', 'ja'], markets: ['demo', 'us', 'jp'] }
  await rejects(mei.call('publish_capability_version', { ...claim, applicability: { ...names, markets: ['*'] } }), 'INVALID')
  await mei.call('publish_capability_version', { ...claim, applicability: names })
  await review(kim, { target: `capability:${CAP}@3`, baseline_rev: 2 })
  const asked = await mei.call('set_default', change({ to_revision: 3 }))
  assert.deepEqual(asked.preview['仍需复验'], { task_kinds: [], languages: ['en', 'ja'], markets: ['us', 'jp'] }, 'the maintainer sees what the evidence does not cover')
  await mei.approve(asked.intent_id); await mei.call('set_default', {}, { intentId: asked.intent_id })
  assert.equal((await look(zhou, { language: 'zh', market: 'demo' })).recommendation.recommended, true)
  for (const q of [{ language: 'en', market: 'us' }, { language: 'zh', market: 'jp' }, { language: 'en' }, { market: 'fr' }]) {
    const got = await look(zhou, q)
    assert.equal(got.recommendation.recommended, false, JSON.stringify(q))
    assert.match(got.recommendation.why, /语言 zh；市场 demo。其他条件仍需复验/)
    assert.deepEqual(got.conditions.applies_to.languages, ['zh'])
  }
  const found = (await zhou.call('get_capability', { task_kind: TASK, language: 'en', market: 'us', env_id: 'env-a' })).items
  assert.deepEqual(found.map((i: any) => [i.ref, i.recommendation.recommended]), [[`${CAP}@3`, false]])
})

test('[D07] a decision comes due by date and by contradicting evidence; the old one stays readable beside its revision', async () => {
  const { w, mei, lin, zhou } = await studio()
  const { ref: old } = await accept(mei, (await submit(lin, share('decision', { title: '保留追问', payload: { choice: '保留合理追问', alternative: '删除全部重复问句', revisit: '出现反例' },
    details: { options: ['保留', '删除'], rationale: '观众容易错过第一次', evidence_refs: ['success@1'], rejected: [{ option: '删除', why: '观众会看不懂' }], assumptions: ['观众记得钥匙'], owner: 'lin', review_trigger: { at: '2027-01-10T00:00:00+08:00', when: '出现反例' } } }))).submission_id), route = old.split('@')[0]
  await approve(mei, mei, old)
  const due = async () => (await zhou.call('list_due_reviews')).items
  assert.deepEqual(await due(), [], 'neither trigger has happened; the free-text condition alone is not guessed at')
  await mei.call('link_assets', { src: `asset:${old}`, dst: 'asset:failure@1', relation: 'contradicted_by', requirement: 'evidence', basis: '观众没有记住钥匙' })
  assert.deepEqual((await due())[0].due.map((d: any) => d.code), ['new_evidence'])
  w.clock = new Date('2027-01-09T15:59:00Z'); const early = await w.session('zhou', 'codex', 'studio')
  assert.deepEqual((await early.call('list_due_reviews')).items[0].due.map((d: any) => d.code), ['new_evidence'])
  w.advance(1)
  const [item] = (await early.call('list_due_reviews')).items
  assert.deepEqual([item.ref, item.due.map((d: any) => d.code), item.due[1].evidence[0].ref], [old, ['date_reached', 'new_evidence'], 'failure@1'])
  assert.deepEqual([item.decision.choice, item.decision.alternative, item.decision.assumptions], ['保留合理追问', '删除全部重复问句', ['观众记得钥匙']])
  assert.deepEqual([item.decision.rationale, item.decision.rejected, item.decision.evidence_refs], ['观众容易错过第一次', [{ option: '删除', why: '观众会看不懂' }], ['success@1']], 'the grounds stand next to the choice')
  const before = await w.sql(`SELECT * FROM asset_versions WHERE asset_id=$1`, [route]), keeper = await w.session('mei', 'claude_code', 'studio')
  const { submission_id } = await submit(early, { baseline_ref: old, payload: { choice: '只保留第一次追问', alternative: '保留合理追问', revisit: '下季复盘' }, details: { ...complete.decision.details, options: ['只保留第一次追问', '保留合理追问'], rejected: [{ option: '保留合理追问', why: '第三集的反例' }], review_trigger: { at: '2027-03-01T00:00:00Z' } }, applicability,
    counterexample: { input: '第三集开头', expected: '观众记得钥匙', observed: '观众没有记住' }, expected_change: '减少重复追问', regression_refs: ['failure@1'], rollback_ref: old, rollback_when: '一周内误报两次', origin: { org_id: 'studio' } }, 'propose_change')
  assert.equal((await early.call('list_due_reviews')).items[0].ref, old, 'a proposal alone settles nothing')
  await accept(keeper, submission_id)
  assert.deepEqual((await keeper.call('list_due_reviews')).items, [], 'the revision answers what was raised against revision 1')
  w.clock = new Date('2027-03-01T00:00:00Z')
  const [next] = (await (await w.session('mei', 'claude_code', 'studio')).call('list_due_reviews')).items
  assert.deepEqual([next.ref, next.due.map((d: any) => d.code)], [`${route}@2`, ['date_reached']])
  assert.deepEqual(next.earlier, [{ ref: old, choice: '保留合理追问', alternative: '删除全部重复问句' }])
  assert.equal((await (await w.session('zhou', 'codex', 'studio')).call('get_version', { ref: old })).payload.alternative, '删除全部重复问句', 'colleagues can still open the old one')
  assert.deepEqual(await w.sql(`SELECT * FROM asset_versions WHERE asset_id=$1 AND revision=1`, [route]), before)
  await assert.rejects(w.sql(`UPDATE asset_versions SET payload='{}' WHERE asset_id=$1 AND revision=1`, [route]), /immutable/)
})

test('a contradiction the reader may not see is not hinted at', async () => {
  const { w, mei, zhou } = await studio()
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','private-case','failure','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio','private-case',1,'failure','SECRET','user_mei','mei','restricted','r','studio-internal-demo','{}','d','verified')`)
  await mei.call('link_assets', { src: 'asset:decision@1', dst: 'asset:private-case@1', relation: 'contradicted_by', requirement: 'evidence', basis: '内部样本' })
  assert.deepEqual([(await mei.call('list_due_reviews')).items.length, (await zhou.call('list_due_reviews')).items.length], [1, 0])
})

test('an unaccepted proposal cannot be published in a capability or made the default', async () => {
  const { w, mei } = await studio()
  await w.sql(`INSERT INTO submissions(org_id,submission_id,submitter_id,purpose,asset_id,kind,content,audience,license_id,digest,confirmation_id) VALUES ('studio','sub-1','user_lin','share','new-rule','skill','{}','org','studio-internal-demo','d','c1')`)
  await rejects(mei.call('publish_capability_version', { capability_id: CAP, base_revision: 2, title: 't1', scope: 's1', applicability: { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }, required: ['new-rule@1'] }), 'NOT_FOUND')
  await rejects(mei.call('set_default', change({ to_revision: 3 })), 'NOT_FOUND')
  await rejects(mei.call('set_default', change({ capability_id: 'new-rule', to_revision: 1 })), 'NOT_FOUND')
})

test('[N10] cross-organization links, dependency loops and replacement loops are refused and the graph is unchanged', async () => {
  const { w, mei, zhou } = await studio(true)
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('guild','only-guild','skill','user_lin')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest) VALUES ('guild','only-guild',1,'skill','t','user_lin','lin','org','r','guild-internal-demo','{}','d')`)
  const link = (src: string, dst: string, relation: string, requirement: string, s = mei) => s.call('link_assets', { src, dst, relation, requirement, basis: '测试关系' })
  await link('asset:skill@2', 'asset:skill@1', 'supersedes', 'evidence')
  await link(`capability:${CAP}@2`, `capability:${CAP}@1`, 'supersedes', 'evidence')
  // Longer chains, whose loop only shows when the whole way round is followed.
  const lin = await w.session('lin', 'claude_code', 'studio'), third = await accept(mei, (await submit(lin, share('skill', { asset_id: 'skill', base_revision: 1, title: '第三版' }))).submission_id)
  assert.equal(third.ref, 'skill@3'); await link('asset:skill@3', 'asset:skill@2', 'supersedes', 'evidence')
  await link('asset:skill@2', 'asset:success@1', 'depends_on', 'evidence')
  const before = await graph(w)
  await rejects(link('asset:skill@2', 'asset:only-guild@1', 'depends_on', 'required'), 'NOT_FOUND')
  await rejects(link('asset:only-guild@1', 'asset:skill@2', 'depends_on', 'required'), 'NOT_FOUND')
  await rejects(link('asset:skill@2', 'asset:skill@9', 'depends_on', 'required'), 'NOT_FOUND')
  await rejects(link('asset:skill@2', `capability:${CAP}@2`, 'depends_on', 'required'), 'CONFLICT')
  await rejects(link('asset:workflow@1', `capability:${CAP}@2`, 'depends_on', 'evidence'), 'CONFLICT')
  await rejects(link('asset:judgment@1', `capability:${CAP}@2`, 'governed_by', 'required'), 'CONFLICT')
  await rejects(link('asset:skill@1', 'asset:skill@2', 'supersedes', 'evidence'), 'CONFLICT')
  await rejects(link('asset:skill@1', 'asset:skill@3', 'supersedes', 'evidence'), 'CONFLICT')
  await rejects(link('asset:success@1', `capability:${CAP}@2`, 'depends_on', 'evidence'), 'CONFLICT')
  await rejects(mei.call('publish_capability_version', { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: ['skill@2', 'only-guild@1'] }), 'NOT_FOUND')
  await rejects(link('asset:skill@2', 'asset:skill@2', 'depends_on', 'required'), 'INVALID')
  await rejects(link('asset:skill', 'asset:skill@1', 'depends_on', 'required'), 'INVALID')
  await rejects(link('asset:skill@2', 'asset:knowledge@1', 'depends_on', 'required', zhou), 'FORBIDDEN')
  assert.deepEqual(await graph(w), before)
  await link('asset:success@1', `capability:${CAP}@2`, 'derived_from', 'evidence')       // evidence may point back
  assert.equal((await graph(w)).length, before.length + 1)
})

test('two links that would only form a loop together cannot both be written', async () => {
  const { w, mei, ana } = await studio()
  for (const [id, keeper] of [['part-a', 'user_mei'], ['part-b', 'user_ana']]) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'skill',$2)`, [id, keeper])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest) VALUES ('studio',$1,1,'skill','t','user_mei','mei','org','r','studio-internal-demo','{}','d')`, [id])
  }
  const link = (s: Session, a: string, b: string) => s.call('link_assets', { src: `asset:${a}@1`, dst: `asset:${b}@1`, relation: 'depends_on', requirement: 'required', basis: '并发测试' })
  const done = await Promise.allSettled([link(mei, 'part-a', 'part-b'), link(ana, 'part-b', 'part-a')])
  assert.deepEqual(done.map((d) => (d.status === 'fulfilled' ? 'ok' : (d.reason as AppError).code)).sort(), ['CONFLICT', 'ok'])
})

test('[N11] a required part expires while the queue is down: reads refuse at once, and the list is complete after recovery', async () => {
  const { w, mei, kim, zhou } = await studio()
  await twoVersions(w, mei)
  await review(kim); await decide(mei)
  await mei.call('manage_license', { action: 'update', license_id: 'studio-internal-demo', valid_until: new Date(w.clock.getTime() + 2 * 3600_000).toISOString() })
  await drainOutbox(w.env)
  assert.deepEqual((await mei.call('list_affected')).recorded, [], 'an end date still ahead affects nothing')
  assert.equal((await look(zhou)).available, true)
  w.advance(180)                                              // nobody writes anything from here on: the date alone has to do it
  assert.equal((await look(zhou)).available, false)
  const live = await mei.call('list_affected', { ref: 'asset:knowledge@1' })
  assert.deepEqual([live.index_pending, live.recorded, live.blocking.map((b: any) => b.ref)], [true, [], [`capability:${CAP}@1`, `capability:${CAP}@2`]])
  assert.deepEqual(live.recommendations, [{ capability: `${CAP}@2`, task_scope: TASK, env_id: 'env-a', status: 'active' }])
  await sweepExpired(w.env); await sweepExpired(w.env)
  assert.equal(await drainOutbox(w.env), 1, 'one rebuild for one date, however often the sweep runs')
  const after = await mei.call('list_affected')
  assert.equal(after.index_pending, false)
  const lapsed = await w.sql(`SELECT 'asset:'||asset_id||'@'||revision AS ref FROM asset_versions WHERE org_id='studio' AND license_id='studio-internal-demo'`)
  assert.deepEqual(new Set(after.recorded.map((r: any) => r.ref)), new Set([...lapsed.map((l) => l.ref), `capability:${CAP}@1`, `capability:${CAP}@2`]))
  await mei.confirmed('manage_license', { action: 'update', license_id: 'studio-internal-demo', valid_until: null }); await drainOutbox(w.env)
  assert.deepEqual((await mei.call('list_affected')).recorded, [], 'a renewed license takes everything off the list by itself')
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','impact.rebuild','k2','{"cause":"source_changed","ref":"knowledge@1"}')`)
  await drainOutbox(w.env)
  assert.deepEqual((await mei.call('list_affected')).recorded.map((r: any) => [r.ref, r.cause]).sort(), [['asset:knowledge@1', 'source_changed'], [`capability:${CAP}@1`, 'source_changed'], [`capability:${CAP}@2`, 'source_changed']], 'restored rights clear their rows; other causes are kept')
  await rejects(zhou.call('list_affected'), 'FORBIDDEN')
})

test('[N12] model scores and the author\'s own opinion are kept as advice and never become an independent pass', async () => {
  const { w, mei, lin, kim, zhou } = await studio(true)
  const saved = [await review(kim, { reviewer_kind: 'model' }), await review(kim, { reviewer_kind: 'program' }), await review(lin), await review(mei)]
  assert.deepEqual(saved.map((r) => [r.independent, r.counts_as]), Array(4).fill([false, '辅助意见']))
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['no_independent_pass', 'own_part'])
  assert.deepEqual((await look(mei, { revision: 2 })).opinions.map((o: any) => [o.reviewer_kind, o.independent]), [['model', false], ['program', false], ['human', false], ['human', false]])
  await rejects(kim.call('record_review', { ...opinion(), independent: true }), 'INVALID')
  await rejects(zhou.call('record_review', opinion()), 'NOT_FOUND')
  // A model cannot pass as a person: the opinion exists only after the person confirms it.
  const asked = await kim.call('record_review', opinion())
  assert.equal(asked.status, 'confirmation_required')
  await rejects(kim.call('record_review', {}, { intentId: asked.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.equal((await w.sql('SELECT * FROM reviews')).length, 4)
  const real = await review(kim)
  assert.equal(real.independent, true); assert.match(real.note, /第二个账号/)
})

test('review input: no pass without running, no pass over an unrun must-pass case, no floating rubric, no secrets', async () => {
  const { kim } = await studio()
  await rejects(kim.call('record_review', opinion({ cases: [] })), 'INVALID')
  await rejects(kim.call('record_review', opinion({ cases: [{ id: 'a', result: 'pass' }, { id: 'b', result: 'not_run', must_pass: true }] })), 'INVALID')
  await rejects(kim.call('record_review', opinion({ rubric_ref: 'judgment' })), 'INVALID')
  await rejects(kim.call('record_review', opinion({ env_id: 'env-none' })), 'NOT_FOUND')
  const e = await rejects(kim.call('record_review', opinion({ reasons: '见 /home/kim/secret.txt' })), 'SENSITIVE_CONTENT')
  assert.doesNotMatch(JSON.stringify([e.message, e.details]), /secret/)
})

test('a keeper who could still review independently does not see earlier opinions first', async () => {
  const { kim, ana } = await studio()
  await review(kim)
  const before = await look(ana, { revision: 2 })
  assert.deepEqual([before.opinions, before.rulings], [[], []]); assert.match(before.opinions_note, /先独立评审/)
  await review(ana)
  assert.equal((await look(ana, { revision: 2 })).opinions.length, 2)
})

test('a required part added after the review makes that review stale; approved versions accept none', async () => {
  const { w, mei, kim } = await studio()
  await review(kim)
  const link = (src: string) => mei.call('link_assets', { src, dst: 'asset:resource@1', relation: 'uses_resource', requirement: 'required', scope: '成片配音', basis: '需要音源' })
  await link(`capability:${CAP}@2`)
  assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes('no_independent_pass'))
  await rejects(link(`capability:${CAP}@1`), 'PRECONDITION')
  await review(kim); await decide(mei)
  assert.equal((await pointer(w))[0].status, 'active')
})

test('quarantine works at once while writes are paused, and only a fresh review brings the version back', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  await rejects(mei.call('set_default', change({ action: 'suspend', to_revision: undefined, expected_generation: 1 })), 'UNAVAILABLE')
  await rejects(zhou.call('quarantine_default', { capability_id: CAP, task_scope: TASK, reason: '误报' }), 'FORBIDDEN')
  await mei.call('quarantine_default', { capability_id: CAP, task_scope: TASK, reason: '出现严重误报。' })
  assert.deepEqual(await pointer(w), [{ rev: 2, status: 'suspended', gen: 2 }])
  assert.equal((await look(zhou)).recommendation.recommended, false)
  await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ expected_generation: 2 })), 'NOT_READY')), ['adaptation_quarantined'])
  await review(kim, { sample_digest: 'fresh-sample' }); await decide(mei, { expected_generation: 2 })
  assert.equal((await look(zhou)).recommendation.recommended, true)
})

test('suspend and retire stop one environment and leave the others alone', async () => {
  const { w, mei, kim, zhou } = await studio()
  await env(w, 'env-b', { model_revision: 'r2' })
  for (const e of ['env-a', 'env-b']) { await review(kim, { env_id: e }); await decide(mei, { env_id: e }) }
  await rejects(mei.call('set_default', change({ action: 'retire', to_revision: 1, expected_generation: 1 })), 'BASELINE_CONFLICT')
  await decide(mei, { action: 'retire', to_revision: undefined, expected_generation: 1 })
  assert.deepEqual([(await look(zhou)).recommendation.status, (await look(zhou, { env_id: 'env-b' })).recommendation.status], ['retired', 'recommended'])
  assert.equal((await w.sql(`SELECT status FROM capability_versions WHERE capability_id='${CAP}' AND revision=2`))[0].status, 'verified', 'the version itself is kept')
})

test('a compact delivery needs its own independent pass and is stopped by a hard failure in its own runs', async () => {
  const { w, mei, kim } = await studio()
  await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,est_tokens,digest,created_by) VALUES ('studio','compact',1,$1,2,'compact',100,'d','user_mei')`, [CAP])
  await review(kim)
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ delivery: 'compact@1' })), 'NOT_READY')), ['no_independent_pass'])
  await review(kim, { target: 'delivery:compact@1', baseline_rev: undefined })
  await decide(mei, { delivery: 'compact@1' })
  await rejects(mei.call('set_default', change({ delivery: 'compact@1', to_revision: 1, expected_generation: 1 })), 'INVALID')
  await w.sql(`INSERT INTO eval_plans(org_id,plan_id,experiment,doc,digest,arms,sample_digest,rubric_ref,max_calls,max_cost_minor,currency,max_minutes,deadline,created_by) VALUES ('studio','p1','M','{"deliveries":{"M3":"compact@1"}}','d','{M3}','s','judgment@1',1,1,'CNY',1,'2027-01-01','user_mei')`)
  await w.sql(`INSERT INTO eval_runs(org_id,plan_id,env_id,task,arm,repeat,attempt,run_id,state,passed,hard_failure) VALUES ('studio','p1','env-a','t','M3',1,1,'run1','recorded',false,true)`)
  assert.equal((await look(mei)).recommendation.recommended, false)
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ delivery: 'compact@1', expected_generation: 1 })), 'NOT_READY')), ['hard_failure'])
})

test('[K08] after a maintainer leaves, approved versions stay and the new maintainer can review again', async () => {
  const { w, mei, ana, bo, zhou } = await studio()
  await twoVersions(w, ana); await mei.confirmed('assign_maintainer', { type: 'asset', id: 'cut', user_id: 'user_ana' })
  await review(bo, cutReview(1)); await decide(ana, { ...cut, to_revision: 1 })
  const kept = await look(zhou, cut)
  await ana.confirmed('leave_org', { org_id: 'studio' })
  await rejects(ana.call('get_capability', cut), 'ORG_NOT_SELECTED')
  assert.deepEqual(await look(zhou, cut), kept, 'the approved version, its method and its recommendation are unchanged')
  for (const [type, id] of [['capability', 'cut-check'], ['asset', 'cut']]) await mei.confirmed('assign_maintainer', { type, id, user_id: 'user_bo' })
  assert.equal((await review(bo, cutReview(2))).independent, true)
  await decide(bo, { ...cut, expected_generation: 1 })
  assert.deepEqual([(await look(zhou, cut)).ref, (await look(zhou, cut)).recommendation.recommended], ['cut-check@2', true])
})

test('a quarantine raised by the learning module lands after a promotion running at the same moment, never under it', async () => {
  const { w, mei, ana, kim } = await studio()
  await review(kim)
  const c = await mei.call('set_default', change()); await mei.approve(c.intent_id)
  const done = await Promise.allSettled([mei.call('set_default', {}, { intentId: c.intent_id }),
    ana.call('record_learning_event', { source: 'ci', event_id: 'e1', target: `capability:${CAP}@2`, env_id: 'env-a', issue_type: 'leak', severity: 'critical', attempt_alias: 'a1' })])
  assert.equal(done[1].status, 'fulfilled')
  const now = await pointer(w)
  assert(now.length === 0 ? done[0].status === 'rejected' : now[0].status === 'suspended', JSON.stringify(now))
  assert.deepEqual(await w.sql(`SELECT DISTINCT state FROM adaptation_state WHERE capability_revision=2 AND env_id='env-a'`), [{ state: 'quarantined' }])
})

test('candidates are invisible to ordinary members, versions build on the latest, and untrusted connections cannot change anything', async () => {
  const { w, mei, zhou, lin, kim } = await studio()
  await rejects(look(zhou, { revision: 2 }), 'NOT_FOUND')
  for (const s of [lin, kim, mei]) assert.equal((await look(s, { revision: 2 })).ref, `${CAP}@2`)
  assert.equal((await look(zhou)).ref, `${CAP}@1`)
  await rejects(mei.call('publish_capability_version', { capability_id: CAP, base_revision: 1, title: 't1', scope: 's1', applicability: { task_kinds: [TASK], languages: ['zh'], markets: ['demo'] }, required: ['skill@2'] }), 'BASELINE_CONFLICT')
  await rejects(look(await w.session('lin', 'claude_code', 'guild')), 'NOT_FOUND')
  const single = await w.connect('mei', 'chatgpt', { singleOrg: 'studio' })
  await rejects(single.call('set_default', change()), 'UNTRUSTED_SESSION'); await rejects(single.call('record_review', opinion()), 'UNTRUSTED_SESSION')
})

test('capabilityState: reasons are for keepers, and another environment is never assumed', async () => {
  const { w, mei, kim } = await studio()
  await review(kim); await decide(mei)
  const ask = (user: string, perms: string[], rev: number, at: object) => w.env.db.tx({ user: `user_${user}`, org: 'studio' }, (tx) =>
    capabilityState({ env: w.env, tx, now: w.clock, user: { id: `user_${user}` }, org: { id: 'studio', permissions: new Set(perms), trusted: true } } as unknown as Ctx, CAP, rev, at))
  assert.deepEqual(await ask('zhou', ['member'], 2, { taskScope: TASK, envId: 'env-a' }), { recommendable: true, status: 'recommended', reasons: [] })
  assert.deepEqual(await ask('zhou', ['member'], 2, { taskScope: TASK }), { recommendable: false, status: 'unverified', reasons: [] })
  assert.deepEqual(await ask('zhou', ['member'], 9, {}), { recommendable: false, status: 'unavailable', reasons: [] })
  assert((await ask('mei', ['member', 'maintainer'], 1, { taskScope: TASK, envId: 'env-a' })).reasons.some((r) => r.code === 'no_independent_pass'))
})

test('an author\'s own hard failure is kept as advice: it stops nobody, whatever kind it claims to be, and the approver is told', async () => {
  const { w, mei, lin, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  const said = await review(lin, { verdict: 'fail', hard_failure: true, sample_digest: 'invented', reasons: '我认为这个版本不能用。' })
  assert.deepEqual([said.independent, said.counts_as, said.hard_failure], [false, '辅助意见', true])
  await review(lin, { target: 'asset:knowledge@1', baseline_rev: undefined, verdict: 'fail', hard_failure: true, reviewer_kind: 'program', reasons: '脚本检查未通过。' })
  assert.equal((await look(zhou)).recommendation.recommended, true)
  assert((await zhou.call('report_use', { explicit: true, ref: `capability:${CAP}@2`, purpose: 'internal_production', task_alias: 'after-veto' })).use_id)
  assert.deepEqual((await w.sql('SELECT qualified FROM reviews ORDER BY created_at')).map((r) => r.qualified), [true, false, false])
  const again = await mei.call('set_default', change({ expected_generation: 1 }))
  assert.match(JSON.stringify(again.preview['注意']), /作者本人报告过，有必须通过的用例没过/)
  // Somebody entitled to judge it still can stop it, by hand or with a check.
  await review(kim, { sample_digest: 'later', verdict: 'fail', hard_failure: true, reviewer_kind: 'program', reasons: '程序检查发现剧透。' })
  assert.equal((await look(zhou)).recommendation.recommended, false)
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ expected_generation: 1 })), 'NOT_READY')), ['hard_failure'])
})

test('a hidden required part is never named, not even when it is also overdue or unverified', async () => {
  const { w, mei, ana, lin } = await studio()
  for (const [id, extra] of [['hidden-one', `provenance='unverified'`], ['hidden-two', `revalidate_at='2026-01-01'`]] as const) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'knowledge','user_mei')`, [id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio',$1,1,'knowledge','t','user_mei','mei','restricted','r','studio-internal-demo','{}','d','verified')`, [id])
    await w.sql(`UPDATE asset_versions SET ${extra} WHERE asset_id=$1`, [id])
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,valid_until,created_by) VALUES ('studio',$1,'capability',$2,2,'asset',$1,1,'depends_on','required','x','2027-01-01','user_mei')`, [id, CAP])
  }
  await w.sql(`UPDATE capabilities SET maintainer_id='user_ana' WHERE org_id='studio' AND capability_id=$1`, [CAP])
  const seen = await look(ana, { revision: 2 }), refused = await rejects(ana.call('set_default', change()), 'NOT_READY')
  assert(codes(refused).includes('part_hidden')); assert(seen.recommendation.reasons.some((r: any) => r.code === 'part_hidden'))
  assert.doesNotMatch(JSON.stringify([seen, refused.message, refused.details]), /hidden-(one|two)/)
  assert.match(JSON.stringify((await rejects(mei.call('set_default', change()), 'NOT_READY')).details), /hidden-one@1 待核实.*hidden-two@1/, 'someone who may see them is still told which')
  // An author may comment on it, and their review page names only what they could open.
  const page = (await lin.call('record_review', opinion())).preview['一并评审的必要资料']
  assert(page.some((x: any) => x.ref === 'asset:judgment@1')); assert.doesNotMatch(JSON.stringify(page), /hidden-/)
})

test('an approved review covers only what was there when it was approved: new parts and later stops need a new look', async () => {
  const { w, mei, kim } = await studio()
  const ask = async (over: Record<string, unknown> = {}) => { const c = await kim.call('record_review', opinion(over)); await kim.approve(c.intent_id); return { preview: c.preview, use: () => kim.call('record_review', {}, { intentId: c.intent_id }) } }
  const first = await ask()
  const titles = new Map((await w.sql(`SELECT asset_id||'@'||revision AS ref, title FROM asset_versions WHERE org_id='studio'`)).map((v) => [v.ref, v.title]))
  assert.deepEqual(first.preview['一并评审的必要资料'], ['judgment@1', 'knowledge@1', 'skill@2', 'workflow@1'].map((ref) => ({ title: titles.get(ref), ref: `asset:${ref}` })))
  assert.deepEqual(first.preview['评审对象'], { title: (await w.sql('SELECT title FROM capability_versions WHERE capability_id=$1 AND revision=2', [CAP]))[0].title, ref: `capability:${CAP}@2` })
  assert.deepEqual(first.preview['评分规则'], { title: titles.get('judgment@1'), ref: 'judgment@1' })
  await mei.call('link_assets', { src: `capability:${CAP}@2`, dst: 'asset:resource@1', relation: 'uses_resource', requirement: 'required', scope: '成片配音', basis: '需要音源' })
  await rejects(first.use(), 'CONFIRMATION_REQUIRED')
  assert.equal((await w.sql('SELECT * FROM reviews')).length, 0)
  await review(kim); await decide(mei)

  const early = await ask({ sample_digest: 'before-the-stop' })
  await mei.call('quarantine_default', { capability_id: CAP, task_scope: TASK, reason: '出现严重误报。' })
  await rejects(early.use(), 'CONFIRMATION_REQUIRED')
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ expected_generation: 2 })), 'NOT_READY')), ['adaptation_quarantined'])
  await rejects(kim.call('record_review', { ...opinion(), basis: 'made-up' }), 'INVALID')
  await review(kim, { sample_digest: 'after-the-stop' }); await decide(mei, { expected_generation: 2 })
})

for (const [how, input] of [['quarantine_default', { capability_id: CAP, task_scope: TASK, reason: '出现严重误报。' }], ['record_adaptation_decision', { capability: `${CAP}@2`, task_scope: TASK, env_id: 'env-a', disposition: 'quarantine', reason: '出现严重误报。' }]] as const) test(`an emergency stop through ${how} while an approved review is being saved is not lifted by that review`, async () => {
  const { w, mei, kim } = await studio()
  await review(kim); await decide(mei)
  const asked = await kim.call('record_review', opinion({ sample_digest: 'second' })); await kim.approve(asked.intent_id)
  const admin = await w.admin.connect(), pause = () => new Promise((r) => setTimeout(r, 200))
  try {
    await admin.query('BEGIN'); await admin.query('LOCK TABLE reviews IN SHARE MODE')        // holds the review between its checks and its row
    const saving = kim.call('record_review', {}, { intentId: asked.intent_id }); await pause()
    const stopping = mei.call(how, { ...input }); await pause()
    await admin.query('COMMIT'); await saving; await stopping
  } finally { admin.release() }
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ expected_generation: 2 })), 'NOT_READY')), ['adaptation_quarantined'])
})

test('a recommendation goes live only with the parts and the outcome its approver was shown', async () => {
  const { w, mei, kim, ana } = await studio()
  await review(kim)
  const first = await mei.call('set_default', change()); await mei.approve(first.intent_id)
  await mei.call('link_assets', { src: `capability:${CAP}@2`, dst: 'asset:resource@1', relation: 'uses_resource', requirement: 'required', scope: '成片配音', basis: '需要音源' })
  await review(kim, { sample_digest: 'again' })                // reviewed with the new part, but the approver never saw it
  await rejects(mei.call('set_default', {}, { intentId: first.intent_id }), 'CONFIRMATION_REQUIRED'); assert.deepEqual(await pointer(w), [])
  await decide(mei)

  await review(ana, { target: `capability:${CAP}@1`, baseline_rev: undefined })
  await w.sql(`UPDATE capability_versions SET verified_at=now() WHERE org_id='studio' AND revision=1`)
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  const back = await mei.call('set_default', change({ action: 'rollback', to_revision: 1, expected_generation: 1 })); await mei.approve(back.intent_id)
  assert.match(back.preview['注意'][0], /只会暂停推荐，不会回退/)
  await w.sql(`UPDATE asset_versions SET status='verified' WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  await rejects(mei.call('set_default', {}, { intentId: back.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.deepEqual(await pointer(w), [{ rev: 2, status: 'active', gen: 1 }])
})

test('a ruling settles only the opinions the adjudicator was shown', async () => {
  const { w, kim, ana, bo } = await studio()
  await review(kim); await review(ana, { verdict: 'fail' })
  const asked = await bo.call('adjudicate', { target: `capability:${CAP}@2`, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass', reasons: '前者的依据更完整。' })
  assert.equal(asked.preview['对象'].ref, `capability:${CAP}@2`); assert(asked.preview['对象'].title)
  assert.equal(asked.preview['样本'], 'sample-one'); assert.match(asked.preview['环境'], /p m r1/)
  assert.deepEqual(asked.preview['已有意见'].map((o: any) => o['结论']), ['通过', '未通过'])
  await bo.approve(asked.intent_id)
  await review(ana, { verdict: 'fail', reasons: '补充：另一处也有误报。' })
  await rejects(bo.call('adjudicate', {}, { intentId: asked.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.equal((await w.sql('SELECT * FROM adjudications')).length, 0)
})

test('the review page shows every case, the environment, sample, rules and baseline before the person says it is their judgement', async () => {
  const { kim } = await studio()
  const cases = [{ id: 'touching', result: 'pass', must_pass: true, expected: false, observed: false }, { id: 'crossing', result: 'fail', expected: true, observed: false, note: '漏报一处' }]
  const { preview: p } = await kim.call('record_review', opinion({ sample_digest: 'zzz', cases }))
  assert.deepEqual(p['用例'][1], { 编号: 'crossing', 结果: '未通过', 必须通过: false, 预期: true, 实际: false, 说明: '漏报一处' })
  assert.deepEqual([p['样本'], p['评分规则'].ref, p['对比版本'], p['用例'].length], ['zzz', 'judgment@1', 1, 2]); assert.match(p['环境'], /p m r1 · claude_code/)
  assert.match((await kim.call('record_review', opinion({ env_id: undefined }))).preview['环境'], /所有环境/)
})

test('the approver sees which delivery form members will get, and when the current one would be dropped', async () => {
  const { w, mei, ana, kim, zhou } = await studio()
  for (const [id, form] of [['short', 'compact'], ['long', 'full']]) await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,est_tokens,digest,created_by) VALUES ('studio',$1,1,$2,2,$3,100,'d','user_mei')`, [id, CAP, form])
  await review(kim)
  for (const d of ['short@1', 'long@1']) await review(kim, { target: `delivery:${d}`, baseline_rev: undefined })
  await w.sql(`UPDATE delivery_versions SET template='只检查交叉，保留人工确认', required_checks='{人工终审}' WHERE delivery_variant_id='short'`)
  const again = opinion({ target: 'delivery:short@1', baseline_rev: undefined, sample_digest: 'again' }), judged = await kim.call('record_review', again)
  assert.deepEqual(Object.keys((await ana.call('record_review', again)).preview['交付内容']), ['模板', '必需检查', '一并加载的资料', '适用环境'], 'nobody is told which form it is before they have judged it')
  assert.deepEqual([judged.preview['交付内容']['形式'], judged.preview['交付内容']['模板'], judged.preview['交付内容']['必需检查']], ['精简', '只检查交叉，保留人工确认', ['人工终审']])
  assert.equal((await mei.call('set_default', change({ delivery: 'short@1' }))).preview['交付内容']['模板'], '只检查交叉，保留人工确认')
  const shown = async (over: Record<string, unknown>) => (await mei.call('set_default', change(over))).preview['交付方式']
  assert.deepEqual([await shown({ delivery: 'short@1' }), await shown({ delivery: 'long@1' }), await shown({})], ['当前 无，改为 short@1（精简）', '当前 无，改为 long@1（完整）', '无'])
  await decide(mei, { delivery: 'short@1' })
  assert.equal((await look(zhou)).delivery, 'short@1', 'members learn which form to load')
  assert.equal(await shown({ expected_generation: 1 }), '当前 short@1（精简），改为 无')
  // What changes between two versions, and what a form loads, is named as well.
  const titled = async (ref: string) => ({ title: (await w.sql(`SELECT title FROM asset_versions WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref]))[0].title, ref })
  await w.sql(`UPDATE delivery_versions SET context_refs='{knowledge@1}' WHERE delivery_variant_id='short'`)
  await w.sql(`UPDATE defaults SET capability_revision=1 WHERE org_id='studio' AND capability_id=$1`, [CAP])
  const { preview } = await mei.call('set_default', change({ delivery: 'short@1', expected_generation: 1 }))
  assert.deepEqual(preview['交付内容']['一并加载的资料'], [await titled('knowledge@1')])
  assert.deepEqual(preview['资料变化'], { 新增: [await titled('skill@2')], 移除: [await titled('skill@1')] })
  await w.sql(`UPDATE defaults SET capability_revision=2 WHERE org_id='studio' AND capability_id=$1`, [CAP])
  await env(w, 'env-b'); await w.sql(`UPDATE delivery_versions SET env_ids='{env-b}' WHERE delivery_variant_id='long'`)
  assert.deepEqual(codes(await rejects(mei.call('set_default', change({ delivery: 'long@1', expected_generation: 1 })), 'NOT_READY')), ['delivery_environment'])
})

test('a link that waited for its turn counts as later than a review finished meanwhile', async () => {
  const { w, mei, kim } = await studio()
  await w.env.db.tx({ user: 'user_mei', org: 'studio' }, async (tx) => {
    await tx.one('SELECT now()')                            // the transaction has begun, as when a call waits for the graph lock
    await review(kim)
    await addLink({ tx, user: { id: 'user_mei' } } as unknown as Ctx, { src: { type: 'capability', id: CAP, revision: 2 }, dst: { type: 'asset', id: 'resource', revision: 1 }, relation: 'depends_on', requirement: 'required', basis: '需要音源' })
  })
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['no_independent_pass'])
})

test('approve_version: one reviewed asset becomes findable without touching any recommendation', async () => {
  const { w, mei, lin, ana, bo, zhou } = await studio()
  const sent = await submit(lin, { kind: 'decision', title: '人工终审', ...structuredClone(complete.decision), applicability, audience: 'org', license_id: 'studio-internal-demo', origin: { org_id: 'studio' } })
  const { ref } = await accept(mei, sent.submission_id), ask = { ref, reason: '已复验，供大家查阅。' }
  await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND')
  assert.deepEqual(codes(await rejects(mei.call('approve_version', { ...ask }), 'NOT_READY')), ['no_independent_pass'])
  const judge = (s: Session, over = {}) => review(s, { target: `asset:${ref}`, baseline_rev: undefined, env_id: undefined, cases: [{ id: 'reasons', result: 'pass' }], reasons: '依据完整，备选也写明了。', ...over })
  await judge(bo)
  await rejects(ana.call('approve_version', { ...ask }), 'FORBIDDEN'); await rejects(zhou.call('approve_version', { ...ask }), 'FORBIDDEN')
  await judge(ana, { verdict: 'fail' })
  assert.deepEqual(codes(await rejects(mei.call('approve_version', { ...ask }), 'NOT_READY')), ['dispute', 'no_independent_pass'])
  await w.join('eve', 'studio', ['member', 'maintainer'])
  await (await w.session('eve', 'codex', 'studio')).confirmed('adjudicate', { target: `asset:${ref}`, sample_digest: 'sample-one', verdict: 'pass', reasons: '意见一的依据更完整。' })
  const p = (await mei.call('approve_version', { ...ask })).preview
  assert.deepEqual([p['版本'], p['作者'], p['内容'].alternative, p['独立复验'].length], [ref, 'lin', '全自动交付', 1])
  const pointers = await w.sql('SELECT * FROM defaults')
  assert.equal((await mei.confirmed('approve_version', { ...ask })).status, 'verified')
  assert.equal((await zhou.call('get_version', { ref })).status, 'verified')
  assert((await zhou.call('search_assets', { query: '人工终审' })).items.some((i: any) => i.ref === ref))
  assert.deepEqual(await w.sql('SELECT * FROM defaults'), pointers)
  await rejects(mei.call('approve_version', { ...ask }), 'PRECONDITION')
})

test('approve_version refuses an author, a veto, a changed mind and a license that has ended', async () => {
  const { w, mei, ana, bo, lin } = await studio()
  const fresh = async (by: Session, title: string) => (await accept(mei, (await submit(by, { kind: 'decision', title, ...structuredClone(complete.decision), payload: { ...complete.decision.payload, choice: title }, applicability, audience: 'org', license_id: 'studio-internal-demo', origin: { org_id: 'studio' } })).submission_id)).ref as string
  const judge = (s: Session, ref: string, over = {}) => review(s, { target: `asset:${ref}`, baseline_rev: undefined, env_id: undefined, cases: [{ id: 'reasons', result: 'pass' }], ...over })
  const own = await fresh(mei, '自己写的决定'); await judge(bo, own)
  await rejects(mei.call('approve_version', { ref: own, reason: '自己批准' }), 'FORBIDDEN')
  const bad = await fresh(lin, '有否决项的决定'); await judge(bo, bad); await judge(ana, bad, { sample_digest: 'other', verdict: 'fail', hard_failure: true })
  // mei has not judged it, so she only hears that it is not ready; ana has, and hears why once she looks after it.
  assert.deepEqual(codes(await rejects(mei.call('approve_version', { ref: bad, reason: '批准' }), 'NOT_READY')), ['no_independent_pass'])
  await mei.confirmed('assign_maintainer', { type: 'asset', id: bad.split('@')[0], user_id: 'user_ana' })
  assert(codes(await rejects(ana.call('approve_version', { ref: bad, reason: '批准' }), 'NOT_READY')).includes('hard_failure'))
  const ref = await fresh(lin, '等待批准的决定'); await judge(bo, ref)
  const asked = await mei.call('approve_version', { ref, reason: '批准' }); await mei.approve(asked.intent_id)
  await judge(ana, ref, { verdict: 'fail' })
  await rejects(mei.call('approve_version', {}, { intentId: asked.intent_id }), 'NOT_READY')
  await w.sql(`UPDATE licenses SET valid_until=$1 WHERE license_id='studio-internal-demo'`, [w.clock])
  assert(codes(await rejects(mei.call('approve_version', { ref, reason: '批准' }), 'NOT_READY')).includes('license_expired'))
  assert.deepEqual(await w.sql(`SELECT count(*)::int AS n FROM asset_versions WHERE kind='decision' AND status='verified' AND submission_id IS NOT NULL`), [{ n: 0 }])
})

test('ordinary changes to a capability belong to its maintainer or an owner; any maintainer may stop it', async () => {
  const { w, mei, kim, ana } = await studio()
  await review(kim); await decide(mei)
  const next = { capability_id: CAP, base_revision: 2, title: '字幕边界检查', scope: '单轨字幕', applicability, required: ['skill@2'] }
  await rejects(ana.call('publish_capability_version', next), 'FORBIDDEN')
  await rejects(ana.call('set_default', change({ action: 'suspend', to_revision: undefined, expected_generation: 1 })), 'FORBIDDEN')
  await rejects(ana.call('link_assets', { src: `capability:${CAP}@2`, dst: 'asset:success@1', relation: 'validated_by', requirement: 'evidence', basis: '同类任务' }), 'FORBIDDEN')
  await ana.call('quarantine_default', { capability_id: CAP, task_scope: TASK, reason: '出现严重误报。' })
  assert.equal((await pointer(w))[0].status, 'suspended')
  await rejects(ana.call('set_default', change({ expected_generation: 2 })), 'FORBIDDEN')
  await mei.confirmed('assign_maintainer', { type: 'capability', id: CAP, user_id: 'user_ana' })
  assert.equal((await ana.call('publish_capability_version', next)).ref, `${CAP}@3`)
})

test('get_capability pages through everything in a stable order, and finds by what the person wants to do', async () => {
  const { w, mei, kim, zhou, lin } = await studio()
  await review(kim); await decide(mei)
  for (let n = 1; n <= 25; n++) {
    await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('studio',$1,'user_mei')`, [`cap-${n}`])
    await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status,verified_at) VALUES ('studio',$1,1,$2,'合成',  'user_mei',$3,'verified',$4)`,
      [`cap-${n}`, n === 7 ? '配音响度检查' : `合成能力 ${n}`, { task_kinds: ['audio'], languages: ['zh'], markets: ['demo'] }, new Date(Date.UTC(2026, 0, 1 + (n % 3)))])
  }
  const seen: string[] = []
  let cursor: string | undefined
  do { const r = await zhou.raw('get_capability', { env_id: 'env-a', limit: 10, ...(cursor ? { cursor } : {}) }); seen.push(...r.data.items.map((i: any) => i.capability_id)); cursor = r.next_cursor } while (cursor)
  assert.deepEqual([seen.length, new Set(seen).size, seen[0]], [26, 26, CAP], 'nothing missing, nothing twice, the recommended one first')
  assert.deepEqual(seen.slice(1, 4), ['cap-11', 'cap-14', 'cap-17'], 'then newest approval, then id')
  const first = await zhou.raw('get_capability', { env_id: 'env-a' })
  assert.equal(first.data.items.length, 20); assert(first.next_cursor)
  await rejects(zhou.call('get_capability', { env_id: 'env-a', language: 'zh', cursor: first.next_cursor }), 'INVALID')
  await rejects(lin.call('get_capability', { env_id: 'env-a', cursor: first.next_cursor }), 'INVALID')
  assert.deepEqual((await zhou.call('get_capability', { query: '检查配音的响度' })).items.map((i: any) => i.capability_id).slice(0, 2).includes('cap-7'), true)
  assert.deepEqual((await zhou.call('get_capability', { query: '响度' })).items.map((i: any) => i.capability_id), ['cap-7'])
  assert.deepEqual((await zhou.call('get_capability', { query: '没有这种事' })).items, [])
})

test('every kind of date brings the list up to date by itself', async () => {
  const { w, mei } = await studio(), soon = new Date(w.clock.getTime() + 3600_000).toISOString()
  await w.sql(`UPDATE asset_versions SET revalidate_at=$1 WHERE org_id='studio' AND asset_id='judgment'`, [soon])
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','voice','resource','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio','voice',1,'resource','t','user_mei','mei','org','r','studio-internal-demo',$1,'d','verified')`, [{ resource_ref: 'v', allowed_use: '内部', expires_at: new Date(w.clock.getTime() + 7200_000).toISOString() }])
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,valid_until,created_by) VALUES ('studio','timed','capability',$1,2,'asset','knowledge',1,'governed_by','required','x',$2,'user_mei')`, [CAP, new Date(w.clock.getTime() + 10800_000).toISOString()])
  const causes = async () => [...new Set((await mei.call('list_affected')).recorded.map((r: any) => `${r.cause_ref} ${r.cause}`))].sort()
  await sweepExpired(w.env); await drainOutbox(w.env); assert.deepEqual(await causes(), [])
  const found = []
  for (const _ of [1, 2, 3]) { w.advance(61); assert.equal((await mei.call('list_affected')).index_pending, true); await sweepExpired(w.env); assert.equal(await drainOutbox(w.env), 1); found.push(await causes()) }
  assert.deepEqual(found, [['asset:judgment@1 revalidation_due'], ['asset:judgment@1 revalidation_due', 'asset:voice@1 expired'], ['asset:judgment@1 revalidation_due', 'asset:knowledge@1 link_expired', 'asset:voice@1 expired']])
  assert.equal((await mei.call('list_affected')).index_pending, false)
})

test('a capability that rests on an older fact stays usable and says a newer one exists', async () => {
  const { w, mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  assert.equal((await look(zhou)).newer_basis, undefined)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status,verified_at) SELECT org_id,asset_id,2,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,'verified',now() FROM asset_versions WHERE org_id='studio' AND asset_id='knowledge'`)
  const got = await look(zhou)
  assert.deepEqual([got.recommendation.recommended, got.newer_basis], [true, { versions: [{ ref: 'knowledge@1', newer: 'knowledge@2' }], notice: '依据已有新版本，待复核。' }])
})

test('a form whose extra material was stopped later is no longer recommended', async () => {
  const { w, mei, kim, zhou } = await studio()
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','extra','decision','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status,verified_at) VALUES ('studio','extra',1,'decision','t','user_lin','lin','org','r','studio-internal-demo','{}','d','verified','2026-12-10')`)
  const form = { capability: `${CAP}@2`, form: 'full', template: '带附加资料的完整写法。', context_refs: ['extra@1'] }
  const { missing } = (await rejects(mei.call('publish_delivery', { ...form, required_checks: [] }), 'PRECONDITION')).details as { missing: string[] }
  const { delivery } = await mei.call('publish_delivery', { ...form, required_checks: missing })
  await review(kim); await review(kim, { target: `delivery:${delivery}`, baseline_rev: undefined }); await decide(mei, { delivery })
  assert.equal((await look(zhou)).recommendation.recommended, true)
  await mei.confirmed('suspend_version', { ref: 'extra@1', reason: 'other' })
  const { recommendation: r } = await look(zhou)
  assert.deepEqual([r.recommended, r.why], [false, '当前不可用。'])
  assert.match(JSON.stringify((await look(mei)).recommendation), /一并加载的资料当前不可用/, 'maintainers are told why')
  await rejects(zhou.call('get_delivery', { delivery }), 'NOT_FOUND')
})

test('a form is no longer recommended, nor published again, once something its extra material requires was stopped', async () => {
  const { w, mei, kim, zhou } = await studio()
  for (const id of ['extra', 'base']) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'knowledge','user_mei')`, [id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio',$1,1,'knowledge','t','user_lin','lin','org','r','studio-internal-demo','{}','d','candidate')`, [id])
  }
  await mei.call('link_assets', { src: 'asset:extra@1', dst: 'asset:base@1', relation: 'depends_on', requirement: 'required', basis: '依据这份规格' })
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at='2026-12-10' WHERE org_id='studio' AND asset_id IN ('extra','base')`)
  const form = { capability: `${CAP}@2`, form: 'full', template: '带附加资料的完整写法。', context_refs: ['extra@1'] }
  const { missing: required_checks } = (await rejects(mei.call('publish_delivery', { ...form, required_checks: [] }), 'PRECONDITION')).details as { missing: string[] }
  const { delivery } = await mei.call('publish_delivery', { ...form, required_checks })
  await review(kim); await review(kim, { target: `delivery:${delivery}`, baseline_rev: undefined }); await decide(mei, { delivery })
  assert.deepEqual([(await look(zhou)).recommendation.recommended, (await zhou.call('get_delivery', { delivery, env_id: 'env-a' })).context_refs], [true, ['extra@1']])
  await mei.confirmed('suspend_version', { ref: 'base@1', reason: 'wrong_content' })
  assert.equal((await zhou.call('get_version', { ref: 'extra@1' })).usable, false)
  assert.equal((await look(zhou)).recommendation.recommended, false)
  assert((await look(mei)).recommendation.reasons.some((r: any) => r.code === 'context_unavailable'))
  await rejects(zhou.call('get_delivery', { delivery, env_id: 'env-a' }), 'NOT_FOUND')
  assert.deepEqual((await rejects(mei.call('publish_delivery', { ...form, form: 'compact', required_checks }), 'PRECONDITION')).details, { not_approved: 'extra@1' })
})

test('a card cites the review of a capability only while that capability holds: not after a veto, a dispute or a quarantine', async () => {
  const cards = async (s: Session, env_id?: string) => new Map<string, { why: string[]; limits: string[] }>((await s.call('suggest_assets', { task_kind: TASK, explicit: true, ...(env_id ? { env_id } : {}) })).cards.map((c: any) => [c.ref, c]))
  const PRAISE = ['已在当前环境验证', '组织当前的默认方案', `所属能力 ${CAP}@2 有独立真人复验`], GONE = '只随所属能力做过独立真人复验，那项能力目前不能使用'
  const start = async () => {
    const x = await studio(); await env(x.w, 'env-b'); await review(x.kim); await decide(x.mei)
    assert.deepEqual((await cards(x.zhou, 'env-a')).get('skill@2')!.why.slice(1), PRAISE)
    assert((await cards(x.zhou, 'env-b')).get('skill@2')!.why.includes(PRAISE[2]!), 'other environments may cite it too')
    return x
  }
  const silent = (c: { why: string[]; limits: string[] }) => { for (const p of PRAISE) assert(!c.why.includes(p), p); assert(c.limits.includes(GONE)) }
  const veto = await start(); await review(veto.ana, { sample_digest: 'sample-two', verdict: 'fail', hard_failure: true, cases: [{ id: 'c', result: 'fail', must_pass: true }], reasons: '漏报会直接交付给客户。' })
  const dispute = await start(); await review(dispute.ana, { verdict: 'fail', cases: [{ id: 'touching', result: 'fail' }], reasons: '同一样本未通过。' })
  for (const { zhou } of [veto, dispute]) for (const at of ['env-a', 'env-b', undefined]) { const parts = [...await cards(zhou, at)].filter(([ref]) => ['skill@2', 'judgment@1', 'knowledge@1'].includes(ref)); assert(parts.length > 0); for (const [, c] of parts) silent(c) }
  const found = (await dispute.zhou.call('search_assets', { env_id: 'env-a' })).items.find((x: any) => x.ref === 'skill@2')
  assert.deepEqual([found.environment, found.usable], ['blocked', false], 'nor is it listed as verified here')

  const stopped = await start()
  await stopped.ana.call('record_adaptation_decision', { capability: `${CAP}@2`, task_scope: '*', env_id: 'env-a', disposition: 'quarantine', reason: '出现严重误报，立即停止。' })
  assert.equal((await cards(stopped.zhou, 'env-a')).get('skill@2'), undefined)
  for (const at of ['env-b', undefined]) silent((await cards(stopped.zhou, at)).get('skill@2')!)
})

test('a version that failed its own review or is disputed is not suggested where that was found, counts as unreviewed everywhere, and returns once settled', async () => {
  const { w, mei, ana, bo, zhou } = await studio(), a = { task_kinds: ['solo_check'], languages: ['zh'], markets: ['demo'] }; await env(w, 'env-b'); await judgeAll(w)
  for (const id of ['solo', 'plain']) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'skill','user_mei')`, [id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('studio',$1,1,'skill','单独条目','user_lin','lin','org','r','studio-internal-demo',$2,'d',$3,'verified',$4)`, [id, complete.skill.payload, a, id === 'solo' ? '2026-12-20' : '2026-12-10'])
  }
  const solo = { target: 'asset:solo@1', baseline_rev: undefined }, DOUBT = '有独立复验未通过或存在分歧，待复核'
  const seen = async () => {
    const level = [(await zhou.call('get_version', { ref: 'solo@1' })).evidence_level, (await zhou.call('search_assets', { query: '单独条目' })).items.find((x: any) => x.ref === 'solo@1').evidence_level]
    assert.equal(level[0], level[1])
    const cards = []
    for (const at of [{}, { env_id: 'env-a' }, { env_id: 'env-b' }]) { const all = (await zhou.call('suggest_assets', { task_kind: 'solo_check', explicit: true, ...at })).cards, c = all.find((x: any) => x.ref === 'solo@1'); cards.push([all[0].ref, ...(c ? [c.why.includes('有独立真人复验'), c.limits.includes(DOUBT)] : ['left out'])].join()) }
    return [level[0], ...cards]
  }
  const good = ['independent_human_review', ...Array(3).fill('solo@1,true,false')], doubted = ['recorded', 'plain@1,left out', 'plain@1,left out', 'plain@1,false,true']      // without a known environment, in the one it failed in, in another
  await review(ana, solo); assert.deepEqual(await seen(), good)
  await review(bo, { ...solo, verdict: 'fail', cases: [{ id: 'c', result: 'fail' }], reasons: '同一样本未通过。' }); assert.deepEqual(await seen(), doubted)
  await mei.confirmed('adjudicate', { target: solo.target, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass', reasons: '核对后确认成立。' }); assert.deepEqual(await seen(), good)
  await review(bo, { ...solo, sample_digest: 'sample-two', verdict: 'fail', hard_failure: true, cases: [{ id: 'c', result: 'fail', must_pass: true }], reasons: '漏报会直接交付给客户。' }); assert.deepEqual(await seen(), doubted)
})

test('with two capabilities around the same part, the card names the one that can be used', async () => {
  const { w, mei, ana, zhou } = await studio(), a = { task_kinds: ['pair_check'], languages: ['zh'], markets: ['demo'] }; await judgeAll(w)
  for (const id of ['shared', 'other']) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'skill','user_mei')`, [id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('studio',$1,1,'skill',$1,'user_lin','lin','org','r','studio-internal-demo',$2,'d',$3,'verified','2026-12-10')`, [id, complete.skill.payload, a])
  }
  for (const [capability_id, required] of [['cap-one', ['shared@1']], ['cap-two', ['shared@1', 'other@1']]] as const) {
    await mei.call('create_capability', { capability_id, title: capability_id, scope: '单轨', applicability: a, required })
    await review(ana, { target: `capability:${capability_id}@1`, baseline_rev: undefined }); await decide(mei, { capability_id, task_scope: 'pair_check', to_revision: 1 })
  }
  const card = async () => (await zhou.call('suggest_assets', { task_kind: 'pair_check', env_id: 'env-a', explicit: true })).cards.find((c: any) => c.ref === 'shared@1')
  assert((await card()).why.includes('所属能力 cap-two@1 有独立真人复验'), 'the latest review comes first')
  await mei.confirmed('suspend_version', { ref: 'other@1', reason: 'other' })
  const left = await card()
  assert(left.why.includes('所属能力 cap-one@1 有独立真人复验')); assert(!left.limits.some((l: string) => l.includes('不能使用')))
  assert((left.why).includes('已在当前环境验证'))
})
