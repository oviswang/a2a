import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rejects, world as open, type Session, type World } from '../harness.ts'
import { overlaps } from '#domain/rules/subtitles.ts'
import { capabilityState } from '#domain/capabilities/state.ts'
import { capabilityJobs } from '#ops/capabilities.ts'
import type { Ctx } from '#core/types.ts'
import type { AppError } from '#core/errors.ts'
import { accept, applicability, complete, submit } from './assets-fixtures.ts'

const CAP = 'subtitle-check', TASK = 'subtitle_check'

/** The harness drops databases by force; without a listener the pools report their last connections as uncaught errors. */
async function world(): Promise<World> {
  const w = await open()
  for (const pool of [w.env.db.pool, w.admin]) pool.on('error', () => {})
  return w
}

/** studio plus two more maintainers who wrote nothing, and one member asked to review the candidate skill. */
async function studio() {
  const w = await world()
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
  cases: [{ id: 'touching', result: 'pass', must_pass: true, expected: false, observed: false }], reasons: '首尾相接不再误报，交叉一毫秒仍能发现。', ...over,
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

test('[A04] zhou reuses the approved subtitle rule: touching is fine, one millisecond of crossing is not', async () => {
  const { mei, kim, zhou } = await studio()
  await review(kim); await decide(mei)
  const got = await look(zhou, { language: 'zh', market: 'demo' })
  assert.equal(got.recommendation.recommended, true, JSON.stringify(got.recommendation))
  const skill = got.method.find((m: any) => m.ref === 'skill@2')
  assert.match(skill.content.steps, /max\(start\) < min\(end\)/)
  const rule = /<=/.test(skill.content.steps) ? 1 : 2                      // zhou applies exactly the rule received
  const { subtitle_examples: examples } = JSON.parse(readFileSync(new URL('../../reference/fixtures/organizations.json', import.meta.url), 'utf8'))
  assert.deepEqual(examples.map((e: any) => overlaps(e.a[0], e.a[1], e.b[0], e.b[1], rule)), [false, true])
  assert.deepEqual(examples.map((e: any) => e.overlap), [false, true])
})

test('[A05] a new version changes the default only after an independent pass and the maintainer\'s own confirmation', async () => {
  const { w, mei, kim, zhou } = await studio()
  const { use_id } = await zhou.call('report_use', { ref: `capability:${CAP}@1`, purpose: 'internal_production', task_alias: 'episode-7' })
  await zhou.call('give_feedback', { use_id, note: '首尾相接被误报。', counterexample: { input: [0, 1000, 1000, 1800], expected: false, observed: true } })
  // The seeded skill@2 is the accepted answer to exactly this counterexample.
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['no_independent_pass'])
  await review(kim)
  const asked = await mei.call('set_default', change())
  assert.equal(asked.status, 'confirmation_required')
  assert.deepEqual(asked.preview['同时批准的资料'], ['skill@2'])
  await rejects(mei.call('set_default', {}, { intentId: asked.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.deepEqual(await pointer(w), [], 'neither the review nor the request moves the pointer')
  await mei.approve(asked.intent_id)
  await mei.call('set_default', {}, { intentId: asked.intent_id })
  assert.deepEqual(await pointer(w), [{ rev: 2, status: 'active', gen: 1 }])
  const old = await look(zhou, { revision: 1 })
  assert.deepEqual([old.ref, old.method.find((m: any) => m.kind === 'skill').ref, old.recommendation.recommended], [`${CAP}@1`, 'skill@1', false])
  assert.match(old.method.find((m: any) => m.kind === 'skill').content.steps, /<=/, 'the old text is unchanged')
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
  await zhou.call('report_use', { ref: `capability:${CAP}@1`, purpose: 'internal_production', task_alias: 'episode-7' })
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
  const { w, mei, lin, kim, zhou } = await studio()
  const blocked = async (why: string) => { assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes(why)); assert.equal((await look(zhou)).recommendation.recommended, false) }
  await blocked('no_independent_pass')
  await review(lin); await review(mei); await blocked('no_independent_pass')            // both wrote part of it
  await review(kim, { verdict: 'not_run', cases: [{ id: 'touching', result: 'not_run' }] }); await blocked('no_independent_pass')
  await review(kim, { env_id: undefined }); await blocked('no_independent_pass')         // names no environment
  await review(kim, { holdout: false }); await blocked('no_holdout')
  // Even a pointer written past the service is not recommended without the evidence.
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,updated_by) VALUES ('studio',$1,$2,'env-a',1,'user_mei')`, [CAP, TASK])
  assert.deepEqual([(await look(zhou)).ref, (await look(zhou)).recommendation.recommended], [`${CAP}@1`, false])
})

test('[T07] a veto item or a disagreement blocks promotion, whatever else passed', async () => {
  const { w, mei, kim, ana } = await studio()
  await review(kim)
  await review(ana, { sample_digest: 'sample-two', verdict: 'fail', reasons: '同一样本里仍有误报。' })
  await review(kim, { sample_digest: 'sample-two' })
  assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes('dispute'))
  const v = await review(kim, { sample_digest: 'sample-three', verdict: 'pass', cases: [{ id: 'a', result: 'pass' }, { id: 'leak', result: 'fail', must_pass: true }] })
  assert.equal(v.hard_failure, true, 'computed from the cases, not from the overall verdict')
  assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes('hard_failure'))
  assert.deepEqual(await pointer(w), [])
})

test('a veto alone blocks, and a third person cannot lift it', async () => {
  const { mei, kim, ana } = await studio()
  await review(kim); await review(ana, { hard_failure: true })
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['hard_failure'])
})

test('[T08] two maintainers confirm the same change at once: exactly one wins, the other gets a baseline conflict', async () => {
  const { w, mei, kim, ana } = await studio()
  await review(kim)
  for (const generation of [0, 1, 2]) {
    const asked = await Promise.all([mei, ana].map(async (s) => { const c = await s.call('set_default', change({ expected_generation: generation })); await s.approve(c.intent_id); return () => s.call('set_default', {}, { intentId: c.intent_id }) }))
    const done = await Promise.allSettled(asked.map((go) => go()))
    assert.deepEqual(done.map((d) => (d.status === 'fulfilled' ? 'ok' : (d.reason as AppError).code)).sort(), ['BASELINE_CONFLICT', 'ok'])
    assert.deepEqual(await pointer(w), [{ rev: 2, status: 'active', gen: generation + 1 }])
  }
  assert.equal((await w.sql('SELECT * FROM default_events')).length, 3, 'the loser leaves no event')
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
  await w.sql(`UPDATE licenses SET valid_until=$1 WHERE license_id='cut-l1'`, [w.clock])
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
  const { w, mei, kim, ana, bo, zhou } = await studio()
  const sample = { sample_digest: 'spoiler-line' }
  await review(kim, { ...sample, reasons: '观众此时已经知道答案，不算剧透。' })
  const second = await review(ana, { ...sample, verdict: 'fail', reasons: '关键名词早于转场出现，属于剧透。', cases: [{ id: 'spoiler', result: 'fail' }] })
  assert.equal(second.needs_adjudication, true)
  assert(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')).includes('dispute'))
  assert.equal((await look(zhou)).recommendation.recommended, false)
  const ruling = { target: `capability:${CAP}@2`, sample_digest: 'spoiler-line', env_id: 'env-a', verdict: 'pass', reasons: '前一集已揭示该名词。' }
  for (const s of [kim, ana, mei]) await rejects(s.call('adjudicate', ruling), 'FORBIDDEN')          // either reviewer, or an author
  await rejects(zhou.call('adjudicate', ruling), 'NOT_FOUND')
  const out = await bo.confirmed('adjudicate', ruling)
  assert.equal(out.settles.length, 2)
  const kept = await look(mei, { revision: 2 })
  assert.deepEqual(kept.opinions.map((o: any) => [o.reviewer, o.verdict, o.reasons]), [['kim', 'pass', '观众此时已经知道答案，不算剧透。'], ['ana', 'fail', '关键名词早于转场出现，属于剧透。']])
  assert.equal(kept.rulings[0].reasons, ruling.reasons)
  await decide(mei); assert.equal((await look(zhou)).recommendation.recommended, true)
  await rejects(bo.call('adjudicate', ruling), 'PRECONDITION')
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run('DELETE FROM reviews')), /permission denied/, 'opinions cannot be erased')
})

test('[D05] a method proven in one language is shown with its limits and never recommended for other markets', async () => {
  const { mei, kim, zhou } = await studio()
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
  const { w, mei, zhou } = await studio()
  const save = (rev: number, revisit: string, choice: string, at: string) => w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio','route',$1,'decision','保留追问','user_lin','lin','org','r','studio-internal-demo',$2,'d','verified')`, [rev, { choice, alternative: '删除全部重复问句', revisit }])
    .then(() => w.sql(`INSERT INTO asset_details VALUES ('studio','route',$1,$2)`, [rev, { options: ['保留', '删除'], assumptions: ['观众记得钥匙'], owner: 'lin', review_trigger: { at, when: '出现反例' } }]))
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','route','decision','user_mei')`)
  await save(1, '出现反例', '保留合理追问', '2027-01-10T00:00:00+08:00')
  const due = async () => (await zhou.call('list_due_reviews')).items
  assert.deepEqual(await due(), [], 'neither trigger has happened; the free-text condition alone is not guessed at')
  await mei.call('link_assets', { src: 'asset:route@1', dst: 'asset:failure@1', relation: 'contradicted_by', requirement: 'evidence', basis: '观众没有记住钥匙' })
  assert.deepEqual((await due())[0].due.map((d: any) => d.code), ['new_evidence'])
  w.clock = new Date('2027-01-09T15:59:00Z'); const early = await w.session('zhou', 'codex', 'studio')
  assert.deepEqual((await early.call('list_due_reviews')).items[0].due.map((d: any) => d.code), ['new_evidence'])
  w.advance(1)
  const [item] = (await early.call('list_due_reviews')).items
  assert.deepEqual([item.ref, item.due.map((d: any) => d.code), item.due[1].evidence[0].ref], ['route@1', ['date_reached', 'new_evidence'], 'failure@1'])
  assert.deepEqual([item.decision.choice, item.decision.alternative, item.decision.assumptions], ['保留合理追问', '删除全部重复问句', ['观众记得钥匙']])
  const before = await w.sql(`SELECT * FROM asset_versions WHERE asset_id='route'`), keeper = await w.session('mei', 'claude_code', 'studio')
  const { submission_id } = await submit(early, { baseline_ref: 'route@1', payload: { choice: '只保留第一次追问', alternative: '保留合理追问', revisit: '下季复盘' }, details: { ...complete.decision.details, options: ['只保留第一次追问', '保留合理追问'], review_trigger: { at: '2027-03-01T00:00:00Z' } }, applicability,
    counterexample: { input: '第三集开头', expected: '观众记得钥匙', observed: '观众没有记住' }, expected_change: '减少重复追问', regression_refs: ['failure@1'], rollback_ref: 'route@1', origin: { org_id: 'studio' } }, 'propose_change')
  assert.equal((await early.call('list_due_reviews')).items[0].ref, 'route@1', 'a proposal alone settles nothing')
  await accept(keeper, submission_id)
  assert.deepEqual((await keeper.call('list_due_reviews')).items, [], 'the revision answers what was raised against revision 1')
  w.clock = new Date('2027-03-01T00:00:00Z')
  const [next] = (await (await w.session('mei', 'claude_code', 'studio')).call('list_due_reviews')).items
  assert.deepEqual([next.ref, next.due.map((d: any) => d.code)], ['route@2', ['date_reached']])
  assert.deepEqual(next.earlier, [{ ref: 'route@1', choice: '保留合理追问', alternative: '删除全部重复问句' }])
  assert.deepEqual(await w.sql(`SELECT * FROM asset_versions WHERE asset_id='route' AND revision=1`), before)
  await assert.rejects(w.sql(`UPDATE asset_versions SET payload='{}' WHERE asset_id='route' AND revision=1`), /immutable/)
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
  const { w, mei, zhou } = await studio()
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('guild','only-guild','skill','user_lin')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest) VALUES ('guild','only-guild',1,'skill','t','user_lin','lin','org','r','guild-internal-demo','{}','d')`)
  const link = (src: string, dst: string, relation: string, requirement: string, s = mei) => s.call('link_assets', { src, dst, relation, requirement, basis: '测试关系' })
  await link('asset:skill@2', 'asset:skill@1', 'supersedes', 'evidence')
  await link(`capability:${CAP}@2`, `capability:${CAP}@1`, 'supersedes', 'evidence')
  const before = await graph(w)
  await rejects(link('asset:skill@2', 'asset:only-guild@1', 'depends_on', 'required'), 'NOT_FOUND')
  await rejects(link('asset:only-guild@1', 'asset:skill@2', 'depends_on', 'required'), 'NOT_FOUND')
  await rejects(link('asset:skill@2', 'asset:skill@9', 'depends_on', 'required'), 'NOT_FOUND')
  await rejects(link('asset:skill@2', `capability:${CAP}@2`, 'depends_on', 'required'), 'CONFLICT')
  await rejects(link('asset:workflow@1', `capability:${CAP}@2`, 'depends_on', 'evidence'), 'CONFLICT')
  await rejects(link('asset:judgment@1', `capability:${CAP}@2`, 'governed_by', 'required'), 'CONFLICT')
  await rejects(link('asset:skill@1', 'asset:skill@2', 'supersedes', 'evidence'), 'CONFLICT')
  await rejects(link('asset:skill@2', 'asset:skill@2', 'depends_on', 'required'), 'INVALID')
  await rejects(link('asset:skill', 'asset:skill@1', 'depends_on', 'required'), 'INVALID')
  await rejects(link('asset:skill@2', 'asset:knowledge@1', 'depends_on', 'required', zhou), 'FORBIDDEN')
  assert.deepEqual(await graph(w), before)
  await link('asset:success@1', `capability:${CAP}@2`, 'derived_from', 'evidence')       // evidence may point back
  assert.equal((await graph(w)).length, before.length + 1)
})

test('two links that would only form a loop together cannot both be written', async () => {
  const { w, mei, ana } = await studio()
  for (const id of ['part-a', 'part-b']) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio',$1,'skill','user_mei')`, [id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest) VALUES ('studio',$1,1,'skill','t','user_mei','mei','org','r','studio-internal-demo','{}','d')`, [id])
  }
  const link = (s: Session, a: string, b: string) => s.call('link_assets', { src: `asset:${a}@1`, dst: `asset:${b}@1`, relation: 'depends_on', requirement: 'required', basis: '并发测试' })
  const done = await Promise.allSettled([link(mei, 'part-a', 'part-b'), link(ana, 'part-b', 'part-a')])
  assert.deepEqual(done.map((d) => (d.status === 'fulfilled' ? 'ok' : (d.reason as AppError).code)).sort(), ['CONFLICT', 'ok'])
})

/** The worker's own loop, limited to this module's topics. */
async function runImpactJobs(w: World) {
  for (const j of await w.sql(`SELECT * FROM outbox WHERE org_id='studio' AND status='queued' AND topic='impact.rebuild' ORDER BY id`)) {
    await w.env.db.tx({ org: 'studio' }, async (tx) => {
      await capabilityJobs[j.topic]!({ env: w.env, tx, org: 'studio', now: w.clock, key: j.event_key, payload: j.payload })
      await tx.run(`UPDATE outbox SET status='done' WHERE org_id='studio' AND id=$1`, [j.id])
    })
  }
}

test('a required part expires while the queue is down: reads refuse at once, and the list is complete after recovery', async () => {
  const { w, mei, kim, zhou } = await studio()
  await twoVersions(w, mei)
  await review(kim); await decide(mei)
  await w.sql(`UPDATE licenses SET valid_until=$1 WHERE org_id='studio' AND license_id='studio-internal-demo'`, [w.clock])
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','impact.rebuild','license:studio-internal-demo:2','{"cause":"license_expired","ref":"license:studio-internal-demo"}')`)
  assert.equal((await look(zhou)).available, false)
  const live = await mei.call('list_affected', { ref: 'asset:knowledge@1' })
  assert.deepEqual([live.index_pending, live.recorded, live.blocking.map((b: any) => b.ref)], [true, [], [`capability:${CAP}@1`, `capability:${CAP}@2`]])
  assert.deepEqual(live.recommendations, [{ capability: `${CAP}@2`, task_scope: TASK, env_id: 'env-a', status: 'active' }])
  await runImpactJobs(w)
  const after = await mei.call('list_affected')
  assert.equal(after.index_pending, false)
  const lapsed = await w.sql(`SELECT 'asset:'||asset_id||'@'||revision AS ref FROM asset_versions WHERE org_id='studio' AND license_id='studio-internal-demo'`)
  assert.deepEqual(new Set(after.recorded.map((r: any) => r.ref)), new Set([...lapsed.map((l) => l.ref), `capability:${CAP}@1`, `capability:${CAP}@2`]))
  await w.sql(`UPDATE licenses SET valid_until=NULL WHERE org_id='studio'`)
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ('studio','impact.rebuild','k2','{"cause":"source_changed","ref":"knowledge@1"}')`)
  await runImpactJobs(w)
  assert.deepEqual((await mei.call('list_affected')).recorded.map((r: any) => [r.ref, r.cause]).sort(), [[`capability:${CAP}@1`, 'source_changed'], [`capability:${CAP}@2`, 'source_changed']], 'restored rights clear their rows; other causes are kept')
  await rejects(zhou.call('list_affected'), 'FORBIDDEN')
})

test('[N12] model scores and the author\'s own opinion are kept as advice and never become an independent pass', async () => {
  const { w, mei, lin, kim, zhou } = await studio()
  const saved = [await review(kim, { reviewer_kind: 'model' }), await review(kim, { reviewer_kind: 'program' }), await review(lin), await review(mei)]
  assert.deepEqual(saved.map((r) => [r.independent, r.counts_as]), Array(4).fill([false, '辅助意见']))
  assert.deepEqual(codes(await rejects(mei.call('set_default', change()), 'NOT_READY')), ['no_independent_pass'])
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
  await twoVersions(w, ana)
  await review(bo, cutReview(1)); await decide(ana, { ...cut, to_revision: 1 })
  const kept = await look(zhou, cut)
  await ana.call('leave_org', { org_id: 'studio' })
  await rejects(ana.call('get_capability', cut), 'ORG_NOT_SELECTED')
  assert.deepEqual(await look(zhou, cut), kept, 'the approved version, its method and its recommendation are unchanged')
  await mei.call('assign_maintainer', { type: 'capability', id: 'cut-check', user_id: 'user_bo' })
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
