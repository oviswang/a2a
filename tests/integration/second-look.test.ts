/** One answer wherever somebody asks, nothing given away beside it, and known failures and ways back that last. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Tx } from '#core/db.ts'
import type { AppError } from '#core/errors.ts'
import { describe, forPage, RULES } from '#service/html.ts'
import { say } from '#service/words.ts'
import { rejects, world, type Session, type World } from '../harness.ts'
import { accept, applicability, approve, arrangeRecords, complete, put, share, submit } from './assets-fixtures.ts'
import { connect, deliver, delivery } from './business.kit.ts'

type Obj = Record<string, any>
const studio = async () => {
  const w = await world(); await arrangeRecords(w)
  for (const [u, p] of [['kim', ['member', 'maintainer']], ['ana', ['member', 'maintainer']], ['bo', ['member', 'maintainer']], ['ned', ['member']]] as [string, string[]][]) await w.join(u, 'studio', p)
  const s = (u: string) => w.session(u, 'codex', 'studio')
  return { w, s, lin: await s('lin'), mei: await s('mei'), zhou: await s('zhou'), kim: await s('kim'), ana: await s('ana'), bo: await s('bo'), ned: await s('ned') }
}
const make = async (from: Session, keeper: Session, input: Obj, op?: string): Promise<string> => (await accept(keeper, (await submit(from, input, op)).submission_id)).ref
const idOf = (ref: string) => ref.split('@')[0]!
const steps = (text: string) => ({ payload: { ...complete.skill.payload, steps: text } })
const judge = (s: Session, ref: string, over: Obj = {}) => s.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对过。', ...over })
const FAILS = { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] }
const codes = (e: AppError) => (e.details!['reasons'] as Obj[]).map((r) => r['code'])
const use = (s: Session, ref: string, more: Obj = {}) => s.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_production', task_alias: '第七集', ...more })
const fix = (baseline_ref: string, over: Obj = {}) => ({ baseline_ref, ...steps('先校验起止，再比较半开区间'), details: complete.skill.details, applicability, origin: { org_id: 'studio' },
  counterexample: { input: '[0,1000) 与 [1000,1800)', expected: '不重叠', observed: '提示重叠' }, expected_change: '首尾相接不再误报', regression_refs: [], rollback_ref: baseline_ref, rollback_when: '两周内再次出现误报', ...over })
/** How many of their versions a person is told to stop using when they open the organization. */
const opened = async (w: World, user: string): Promise<number> => {
  const s = await w.connect(user), verifier = 'v'.repeat(43), sel = await s.call('select_org', { org_id: 'studio', challenge: createHash('sha256').update(verifier).digest('base64url') })
  await w.env.db.tx({ user: s.user }, (tx) => tx.run(`UPDATE context_intents SET status='approved' WHERE id=$1`, [sel.binding_id]))
  return (await s.call('redeem_context', { binding_id: sel.binding_id, verifier })).attention?.stopped_uses ?? 0
}
const cards = async (s: Session, more: Obj = {}) => (await s.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true, ...more }))
const refs = async (s: Session) => (await cards(s)).cards.map((c: Obj) => c['ref']) as string[]

test('list_access leaves out the versions a caller may not see, and who was given them', async () => {
  const { w, lin, mei, kim, zhou } = await studio(), ref = await make(lin, kim, share('skill')), asset_id = idOf(ref); await approve(kim, mei, ref)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status) SELECT org_id,asset_id,2,kind,'保密改动',author_id,author_alias,'restricted',rights,license_id,payload,'d2',applicability,'candidate' FROM asset_versions WHERE asset_id=$1`, [asset_id])
  const give = async (actions: string[], revision?: number) => (await kim.confirmed('grant_access', { asset_id, ...(revision ? { revision } : {}), user_id: 'user_zhou', actions, purpose: revision ? '并购项目试读' : '日常使用' })).grant_id
  const secret = await give(['read'], 2), open = await give(['download'])
  const seen = async (s: Session) => { const r = await s.call('list_access', { asset_id }); return [r.versions.map((v: Obj) => v['revision']), r.grants.map((g: Obj) => g['grant_id']).sort()] }
  await rejects(mei.call('list_access', { asset_id, revision: 2 }), 'NOT_FOUND')
  assert.deepEqual(await seen(mei), [[1], [open]], 'an owner without a grant hears nothing of the other version')
  assert.deepEqual(await seen(kim), [[2, 1], [secret, open].sort()], 'the maintainer hears of all of it')
  // Taking somebody off the asset ends everything, and still does not tell of the version.
  assert.deepEqual((await mei.call('revoke_access', { asset_id, user_id: 'user_zhou' })).grant_ids, [open])
  assert.deepEqual((await w.sql(`SELECT status FROM grants WHERE asset_id=$1`, [asset_id])).map((r) => r.status), ['revoked', 'revoked'])
  await rejects(zhou.call('get_version', { ref: `${asset_id}@2` }), 'NOT_FOUND')
  await w.sql(`UPDATE memberships SET permissions='{member}' WHERE org_id='studio' AND user_id='user_kim'`)
  assert.deepEqual((await seen(mei))[0], [2, 1], 'without a working maintainer an owner has to be able to act')
})

test('neither the maintainer nor the proposal gives away an author who is held back from a reviewer', async () => {
  const { lin, mei, zhou, kim, ned } = await studio()
  const ref = await make(lin, zhou, share('skill', { title: '新方法甲', reviewer_id: 'user_zhou' })), asset_id = idOf(ref)
  await mei.confirmed('grant_access', { asset_id, revision: 1, user_id: 'user_ned', actions: ['read', 'review'], purpose: '第二位评审' })
  const names = async (s: Session) => { const v = await s.call('get_version', { ref }); return [v.author, v.maintainer] }
  const from = async () => (await kim.call('list_submissions')).items.find((x: Obj) => x['result_ref'] === ref)
  assert.deepEqual([await names(ned), await names(kim), (await from()).submitter, (await kim.call('get_submission', { submission_id: (await from()).submission_id })).submitter], [[null, null], [null, null], null, null])
  assert.equal((await mei.call('list_access', { asset_id })).maintainer, null)
  await judge(ned, ref); await judge(kim, ref)
  assert.deepEqual([await names(ned), await names(kim), (await from()).submitter], [['lin', 'lin'], ['lin', 'lin'], 'lin'], 'each hears it after their own review')
  // Whom a decision itself names is part of what is judged.
  const due = await make(lin, zhou, share('decision', { reviewer_id: 'user_zhou', details: { ...complete.decision.details, review_trigger: { at: '2026-12-01T00:00:00+08:00' } } }))
  assert.equal((await kim.call('list_due_reviews')).items.find((x: Obj) => x['ref'] === due).owner, 'mei', 'whom the decision itself names')
})

test('every member who may read something is told who wrote it, whoever still has to judge it only afterwards, and whoever shares is told so before', async () => {
  const { w, s, lin, mei, zhou, ned } = await studio(), line = '能查看这条内容的成员会看到这是你写的。需要检查它的人，交出自己的结论后才看到。组织导出的资料里也有你的名字。'
  const p = await lin.call('prepare_share', share('skill', { reviewer_id: 'user_zhou' })); assert.equal(p.preview.name_seen_by, line)
  assert.equal((await lin.call('propose_change', fix('skill@1', { regression_refs: ['failure@1'] }))).preview.name_seen_by, line); await lin.approve(p.intent_id)
  const { submission_id } = await lin.call('commit_share', { intent_id: p.intent_id }), { ref } = await accept(mei, submission_id); await judge(zhou, ref); await judge(await s('kim'), ref)
  // The member who was asked to review it, a member who only reads, a maintainer, an owner and the author.
  const told = async (who: Session) => [(await who.call('get_version', { ref })).author, (await who.call('search_assets', { ref, include_candidates: true })).items[0].author]
  assert.deepEqual([await told(zhou), await told(await s('kim')), await told(mei), (await lin.call('get_version', { ref })).author], [['lin', 'lin'], ['lin', 'lin'], [null, null], 'lin'], 'mei has yet to judge it')
  const sent = async (who: Session) => [(await who.call('get_submission', { submission_id })).submitter, (await who.call('list_submissions')).items.find((x: Obj) => x['submission_id'] === submission_id).submitter]
  assert.deepEqual([await sent(zhou), await sent(await s('kim')), await sent(lin)], [['lin', 'lin'], ['lin', 'lin'], ['lin', 'lin']])
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE asset_id=$1`, [idOf(ref), w.clock])
  assert.deepEqual([await told(ned), await told(mei), await told(lin)], [['lin', 'lin'], ['lin', 'lin'], ['lin', 'lin']])
  // An old decision that names nobody to ask: everybody who may read it is told who made it.
  const { owner: _, ...unnamed } = complete.decision.details, old = await put(w, 'old-choice@1', { kind: 'decision', details: { ...unnamed, review_trigger: { at: '2026-12-01T00:00:00+08:00' } } })
  const ask = async (who: Session) => (await who.call('list_due_reviews')).items.find((x: Obj) => x['ref'] === old).owner
  assert.deepEqual([await ask(ned), await ask(mei), await ask(lin)], ['lin', 'lin', 'lin'])
})

test('words of a reviewer who was told that only keepers read them stay with the keepers', async () => {
  const { w, lin, mei, kim, ana, bo } = await studio(), ref = await make(lin, kim, share('skill'))
  await judge(kim, ref, { reasons: '只给维护人的旧理由', cases: [{ id: 'c1', result: 'pass', note: '旧备注' }] })
  await w.sql(`ALTER TABLE reviews DISABLE TRIGGER USER`); await w.sql(`UPDATE reviews SET shown_to_author=false WHERE target_id=$1`, [idOf(ref)]); await w.sql(`ALTER TABLE reviews ENABLE TRIGGER USER`)
  await mei.confirmed('grant_access', { asset_id: idOf(ref), revision: 1, user_id: 'user_lin', actions: ['read', 'review'], purpose: '作者复查' })
  const got = async (s: Session): Promise<Obj[]> => (await s.call('get_version', { ref })).opinions, reasons = async (s: Session) => (await got(s)).map((o) => o['reasons'])
  assert.deepEqual([await reasons(lin), await reasons(kim)], [[], ['只给维护人的旧理由']], 'the author waits until everybody has judged it')
  for (const s of [mei, ana, bo]) await judge(s, ref, { reasons: '作者可以看的理由' })
  const all = (old: string | null) => [old, ...Array(3).fill('作者可以看的理由')].sort()
  assert.deepEqual([(await reasons(lin)).sort(), (await reasons(kim)).sort()], [all(null), all('只给维护人的旧理由')]); assert.doesNotMatch(JSON.stringify(await got(lin)), /旧备注|旧理由/)
})

test('a known failure has to be run again whichever way the next version is made, and also in the one after it', async () => {
  const { lin, mei, zhou, ana } = await studio()
  const one = await make(lin, mei, share('skill', { title: '边界检查' })), id = idOf(one); await approve(mei, ana, one)
  const bad = await make(zhou, mei, share('failure', { details: { ...complete.failure.details, reproducer_ref: one, severity: 'critical' } })); await approve(mei, ana, bad)
  const input = share('skill', { title: '边界检查', asset_id: id, base_revision: 1, ...steps('换一种说法') }), p = await lin.call('prepare_share', input)
  assert.deepEqual(p.preview.regression_refs, [bad], 'the person who revises it is told')
  const two = await make(lin, mei, input); await judge(ana, two); await mei.confirmed('assign_maintainer', { type: 'asset', id, user_id: 'user_ana' })
  assert.deepEqual(codes(await rejects(ana.call('approve_version', { ref: two, reason: '措辞更清楚' }), 'NOT_READY')), ['regression_not_run'])
  await judge(ana, two, { sample_digest: 'two', cases: [{ id: bad, result: 'pass' }] }); await mei.confirmed('approve_version', { ref: two, reason: '反例通过' })
  // The failure names only the first version, yet it is not forgotten.
  assert.deepEqual((await rejects(lin.call('propose_change', fix(two)), 'PRECONDITION')).details, { missing_regression_refs: [bad] })
  assert.deepEqual((await lin.call('prepare_share', { ...input, base_revision: 2, ...steps('再换一种说法') })).preview.regression_refs, [bad])
  // One that was approved while the next version waited counts too, although nobody could name it when that was proposed.
  const three = await make(lin, mei, { ...input, base_revision: 2, ...steps('第三种说法') })
  const late = await make(zhou, mei, share('failure', { title: '另一处误报', details: { ...complete.failure.details, reproducer_ref: two } })); await approve(mei, ana, late)
  await judge(ana, three, { cases: [{ id: bad, result: 'pass' }] })
  const e = await rejects(ana.call('approve_version', { ref: three, reason: '通过' }), 'NOT_READY')
  assert.deepEqual([codes(e), JSON.stringify(e.details).includes(late)], [['regression_not_run'], true])
  assert.equal((await lin.call('prepare_share', share('skill'))).preview.regression_refs, undefined, 'something new has no past')
})

test('an accepted delivery proves a success only for the method it was used with, in that environment', async () => {
  const { w, lin, mei, zhou } = await studio(), c = await connect(w, mei)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-2','p','m','codex','reported','f2','user_zhou')`)
  const receipt = await deliver(w, c, { event_id: 'e-1', delivery_id: 'other-work' })
  const proven = async (more: Obj = {}, payload: Obj = {}) => !(await lin.call('prepare_share', share('success', { payload: { ...complete.success.payload, ...payload }, details: { ...complete.success.details, result_ref: receipt, ...more } }))).preview.flags.includes('unverified')
  assert.equal(await proven(), false, 'nobody reported using anything for it')
  await use(zhou, 'knowledge@1', { env_id: 'env-1', delivery: delivery('other-work') }); assert.equal(await proven(), false, 'something else was used')
  await use(zhou, 'skill@1', { delivery: delivery('other-work') }); assert.equal(await proven(), false, 'used in an environment nobody named')
  await use(zhou, 'skill@1', { env_id: 'env-1', delivery: delivery('other-work') })
  assert.deepEqual([await proven(), await proven({ environment_ref: 'env-2' })], [true, false])
})

test('every tool says the same about a version that failed, and about one that reviewers disagree about', async () => {
  const { w, lin, mei, zhou, ana, bo } = await studio()
  const ref = await make(lin, mei, share('skill', { title: '待查方法' })); await approve(mei, ana, ref)
  await mei.confirmed('grant_access', { asset_id: idOf(ref), user_id: 'user_zhou', actions: ['read', 'download'], purpose: '日常使用' })
  const before = await use(zhou, ref); assert.doesNotMatch(before.note, /分歧/)
  const ask = async () => ({ read: await zhou.call('get_version', { ref }), listed: (await zhou.call('search_assets', { ref })).items[0], going: (await cards(zhou, { in_progress_ref: ref })).in_progress, mine: (await zhou.call('my_affected_uses')).uses })
  // Two reviewers disagree on one sample: work goes on, nothing new starts with it, and every tool says why.
  await judge(bo, ref, { ...FAILS, sample_digest: `sample-${ref.replace('@', '-')}` })
  const open = await ask(), said = open.read.notice as string; assert.match(said, /存在分歧/)
  assert.deepEqual([open.read.usable, open.listed.usable, open.listed.notice, open.going.blocked, open.going.notice, open.mine.length], [false, false, said, false, said, 0])
  assert.ok((await use(zhou, ref)).note.includes(said)); assert.ok(!(await refs(zhou)).includes(ref))
  assert.equal((await rejects(zhou.call('request_download', { ref, format: 'skill_md' }), 'PRECONDITION')).message, said)
  // A veto stops it for everybody, in the same words everywhere.
  await judge(bo, ref, { ...FAILS, sample_digest: 'other', hard_failure: true })
  const stop = '这个版本没有通过复验，请先不要继续使用。', shut = await ask()
  assert.deepEqual([shut.read.usable, shut.read.notice, shut.listed.notice, shut.going.blocked, shut.going.notice], [false, stop, stop, true, stop])
  assert.match(JSON.stringify(shut.mine), new RegExp(stop))
  assert.equal((await rejects(use(zhou, ref), 'PRECONDITION')).message, stop)
  assert.equal((await rejects(zhou.call('request_download', { ref, format: 'skill_md' }), 'PRECONDITION')).message, stop)
  assert.equal((await zhou.call('request_download', { ref })).ref, ref, 'a plain copy is no advice to use it')
  assert.equal(await opened(w, 'zhou'), 1, 'and it is said on opening the organization')
})

test('a confirmed critical issue stops a single asset in every tool, and only in the environment it was seen in', async () => {
  const { w, lin, mei, zhou, ana } = await studio()
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-2','p','m','codex','reported','f2','user_zhou')`)
  const ref = await make(lin, mei, share('workflow')); await approve(mei, ana, ref); const { use_id } = await use(zhou, ref, { env_id: 'env-1' })
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,env_id,issue_type,severity,confirmed_at) VALUES ('studio','i-1','asset',$1,1,'env-1','wrong_result','critical',now())`, [idOf(ref)])
  const stop = '这个版本已隔离，请先不要继续使用。', going = async (env_id: string) => (await cards(zhou, { in_progress_ref: ref, env_id })).in_progress
  assert.deepEqual([(await zhou.call('get_version', { ref })).notice, (await going('env-1')).blocked, (await going('env-1')).notice, (await going('env-2')).blocked], [stop, true, stop, false])
  for (const ask of [() => use(zhou, ref, { env_id: 'env-1' }), () => zhou.call('check_workflow', { ref, next_step: 'deliver' }), () => zhou.call('record_checkpoint', { use_id, ref, step_id: 'deliver', basis: '看过' })]) assert.equal((await rejects(ask(), 'PRECONDITION')).message, stop)
  const there = await use(zhou, ref, { env_id: 'env-2' }); assert.equal((await zhou.call('record_checkpoint', { use_id: there.use_id, ref, step_id: 'deliver', basis: '看过' })).status, 'recorded')
})

test('opening the organization looks closely only at uses that something could be wrong with, and finds the same ones', async () => {
  const { w, lin, mei, zhou, ana, bo, ned } = await studio(), made: Record<string, string> = {}
  for (const k of ['fine', 'failed', 'issue', 'part', 'counter']) { made[k] = await make(lin, mei, share('skill', { title: k })); await approve(mei, ana, made[k]!); await use(zhou, made[k]!, k === 'part' ? {} : { env_id: 'env-1' }) }
  const full = async () => new Set(((await zhou.call('my_affected_uses')).uses as Obj[]).map((x) => x['ref'])).size
  assert.deepEqual([await opened(w, 'zhou'), await full()], [0, 0])
  // Every session waits for this, so what it asks the database does not grow with the uses.
  const asked = async (user: string) => { const own = Tx.prototype.rows; let n = 0; Tx.prototype.rows = function (this: Tx, ...a: any[]) { n++; return (own as any).apply(this, a) } as any; try { await opened(w, user) } finally { Tx.prototype.rows = own } return n }
  await use(ned, made['fine']!); assert.equal(await asked('zhou'), await asked('ned'), 'five used versions cost as many questions as one')
  await judge(bo, made['failed']!, { ...FAILS, sample_digest: 'other' }); assert.deepEqual([await opened(w, 'zhou'), await full()], [1, 1])
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,confirmed_at) VALUES ('studio','i-1','asset',$1,1,'wrong_result','critical',now())`, [idOf(made['issue']!)]); assert.deepEqual([await opened(w, 'zhou'), await full()], [2, 2])
  const base = await make(lin, mei, share('knowledge')); await approve(mei, ana, base)
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','l-part','asset',$1,1,'asset',$2,1,'depends_on','required','按它执行','user_mei')`, [idOf(made['part']!), idOf(base)]); assert.deepEqual([await opened(w, 'zhou'), await full()], [2, 2])
  await mei.confirmed('suspend_version', { ref: base, reason: 'wrong_content' }); assert.deepEqual([await opened(w, 'zhou'), await full()], [3, 3])
  const bad = await make(zhou, mei, share('failure', { details: { ...complete.failure.details, severity: 'critical' } })); await approve(mei, ana, bad)
  await mei.call('link_assets', { src: `asset:${made['counter']}`, dst: `asset:${bad}`, relation: 'contradicted_by', requirement: 'evidence', basis: '新样本上出错' }); assert.deepEqual([await opened(w, 'zhou'), await full()], [4, 4])
})

test('what would call for going back stays with the version, and the maintainer can go back to the one named', async () => {
  const { w, lin, mei, zhou, ana, kim, ned } = await studio()
  const one = await make(lin, mei, share('skill', { title: '边界检查' })), id = idOf(one); await approve(mei, ana, one)
  const two = await make(zhou, mei, fix(one), 'propose_change'); await judge(ana, two)
  const page = (await mei.call('approve_version', { ref: two, reason: '反例通过' })).preview
  assert.deepEqual([page['预期变化'], page['回退到'], page['回退条件']], ['首尾相接不再误报', one, '两周内再次出现误报'])
  await mei.confirmed('approve_version', { ref: two, reason: '反例通过' })
  const read = await lin.call('get_version', { ref: two }); assert.deepEqual([read.rollback_ref, read.rollback_when], [one, '两周内再次出现误报'])
  assert.equal('rollback_when' in await lin.call('get_version', { ref: one }), false)

  await rejects(mei.call('approve_version', { ref: one, reason: '回退' }), 'PRECONDITION')       // nothing to go back from yet
  await mei.confirmed('suspend_version', { ref: two, reason: 'critical_failure' })
  const state = async () => [(await zhou.call('get_version', { ref: one })).usable, (await refs(zhou)).includes(one)]
  assert.deepEqual(await state(), [false, false]); assert.match((await zhou.call('get_version', { ref: one })).notice, /重新确认这个版本/)
  await rejects(kim.call('approve_version', { ref: one, reason: '回退' }), 'FORBIDDEN'); await rejects(zhou.call('approve_version', { ref: one, reason: '回退' }), 'FORBIDDEN')
  const back = await mei.call('approve_version', { ref: one, reason: '出现了约定的回退条件' })
  assert.equal(back.status, 'confirmation_required'); assert.deepEqual([back.preview['已停用的新版本'], await state()], [[two], [false, false]], 'only a person does it')
  assert.match(back.preview['说明'], /旧版本重新可以推荐/)
  await mei.approve(back.intent_id); assert.match((await mei.call('approve_version', {}, { intentId: back.intent_id })).message, /已恢复/)
  assert.deepEqual(await state(), [true, true]); assert.equal((await rejects(lin.call('get_version', { ref: two }), 'PRECONDITION')).message, '这个版本已停用，原因是出现了严重错误。请不要继续使用。', 'lin read it before'); await rejects(ned.call('get_version', { ref: two }), 'NOT_FOUND')
  await rejects(mei.call('approve_version', { ref: one, reason: '再来一次' }), 'PRECONDITION')
  // Why it is in force again is read by the maintainers, not by a member and not by whoever wrote it.
  const again = async (s: typeof mei) => (await s.call('get_version', { ref: one })).approved_again
  assert.deepEqual((await again(mei)).map(({ at, ...x }: any) => x), [{ what: 'restored', reason: '出现了约定的回退条件', by: 'mei', revalidate_at: null }])
  assert.deepEqual([await again(zhou), await again(lin)], [undefined, undefined])
  assert.deepEqual(await w.sql(`SELECT asset_id, revision, past, actor FROM restorations`), [{ asset_id: id, revision: 1, past: [2], actor: 'user_mei' }])
  assert.deepEqual(await w.sql(`SELECT p, has_table_privilege('a2a_app','restorations',p) AS may FROM unnest(ARRAY['INSERT','UPDATE','DELETE']) p`), [{ p: 'INSERT', may: true }, { p: 'UPDATE', may: false }, { p: 'DELETE', may: false }])
  // It was said about that one stopped version, so the next one that is stopped asks again.
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT org_id,asset_id,3,kind,title,author_id,author_alias,scope,rights,license_id,payload,'d3',applicability,'verified',now() FROM asset_versions WHERE asset_id=$1 AND revision=1`, [id])
  await mei.confirmed('suspend_version', { ref: `${id}@3`, reason: 'critical_failure' }); assert.deepEqual(await state(), [false, false])
  // Nothing may stand against it.
  await judge(kim, one, { ...FAILS, sample_digest: 'later' })
  assert.deepEqual(codes(await rejects(mei.call('approve_version', { ref: one, reason: '回退' }), 'NOT_READY')), ['sample_failed'])
})

test('a step that waits for a check is not handed out before that check is recorded, by any tool', async () => {
  const { lin, mei, zhou, ana, ned } = await studio(), secret = '核对状态记录：答案是钥匙已交', LATER = '稍后可见'
  const flow = { payload: { sequence: '确认路线，盲读，再核对', human_gate: '路线由制片确认', recovery: '状态不符时重新盲读' }, details: { ordered_steps: [{ id: 'lock', action: '确认路线状态', confirm: '路线已锁定', by: '制片' }, { id: 'read', action: '盲读' }, { id: 'check', action: secret, reveal_after: 'lock' }], required_checks: ['lock'], resume_point: 'read' } }
  const ref = await make(lin, mei, share('workflow', flow)), asset_id = idOf(ref); await approve(mei, ana, ref)
  await mei.confirmed('grant_access', { asset_id, user_id: 'user_zhou', actions: ['read', 'download'], purpose: '执行' })
  const v = await zhou.call('get_version', { ref }), action = (x: Obj) => x['details'].ordered_steps[2].action
  assert.deepEqual([action(v), v.digest, v.details.ordered_steps[1].action], [LATER, null, '盲读']); assert.match(v.notice, /check_workflow/)
  for (const s of [lin, mei]) assert.equal(action(await s.call('get_version', { ref })), secret, 'who wrote it or looks after it sees all of it')
  await rejects(zhou.call('request_download', { ref }), 'PRECONDITION')
  assert.deepEqual([(await zhou.call('search_assets', { query: '钥匙已交' })).items.length, (await mei.call('search_assets', { query: '钥匙已交' })).items.length], [0, 1], 'nor can it be found out by searching')
  const { use_id } = await use(zhou, ref), at = (more: Obj = {}) => zhou.call('check_workflow', { ref, next_step: 'check', use_id, ...more })
  const early = await at({ confirmed: ['lock'] }); assert.deepEqual([early.later.length, early.revealed], [1, undefined]); assert.doesNotMatch(JSON.stringify(early), /钥匙/)
  assert.doesNotMatch(JSON.stringify(await zhou.call('check_workflow', { ref, next_step: 'check', confirmed: ['lock'] })), /钥匙/, 'a claim shows nothing')
  await zhou.call('record_checkpoint', { use_id, ref, step_id: 'lock', basis: '制片在场确认' })
  assert.deepEqual((await at()).revealed, [{ step: 'check', action: secret }])
  assert.equal(action(await ned.call('get_version', { ref })), LATER, 'and to nobody else')
  // Revising it: the difference does not tell either, and the placeholder does not become the content.
  const input = share('workflow', { ...structuredClone(flow), asset_id, base_revision: 1, license_id: 'studio-internal-demo' }); input['details'].ordered_steps[2].action = '另一种核对'
  assert.doesNotMatch(JSON.stringify((await zhou.call('prepare_share', input)).preview), /钥匙/)
  assert.doesNotMatch(JSON.stringify(await zhou.call('get_submission', { submission_id: (await submit(zhou, input)).submission_id })), /钥匙/)
  await rejects(zhou.call('prepare_share', { ...input, details: v.details }), 'INVALID')
})

test('a unit that names another currency, or money nobody can tell, is not accepted beside the ledger', async () => {
  const { mei } = await studio(), rules = async (unit: string): Promise<string[]> => (await mei.call('prepare_share', share('outcome', { details: { ...complete.outcome.details, unit } }))).preview.not_ready.map((p: Obj) => p['rule'])
  for (const unit of ['新元/条', 'S$/条', '新加坡元/条', '林吉特/条', '马币/条', '令吉/条', 'RM/条', '泰铢/条', '印尼盾/条', '越南盾/条', '菲律宾比索/条', '印度卢比/条', 'HK$/条', 'US$/条', 'SGD/条', '美金/条']) assert.deepEqual(await rules(unit), ['currency_mismatch'], unit)
  for (const unit of ['$/条', '比索/条', '卢比/条', '¥/条', '新西兰元/条', '瑞士法郎/条', 'usd/条', 'dollars per cut']) assert.deepEqual(await rules(unit), ['currency_unclear'], unit)
  for (const unit of ['元/条', '万元/批', '人民币/条', 'RMB/条', 'CNY 分/条', '分/条', '条/小时', '单元/小时', '元件/小时', '%']) assert.deepEqual(await rules(unit), [], unit)
})

test('what is due names who can act, and says what to do about exactly that', async () => {
  const { w, lin, mei, ana, zhou } = await studio(), ref = await make(lin, mei, share('skill', { title: '到期方法' })), empty = await zhou.call('list_due_reviews')
  assert.equal(empty.next_step, '目前没有到期的事项。')
  await approve(mei, ana, ref); assert.equal('approved_again' in await mei.call('get_version', { ref }), false); await mei.confirmed('approve_version', { ref, reason: '按季核对', revalidate_at: '2026-12-24T09:00:00Z' }); assert.deepEqual((await mei.call('get_version', { ref })).approved_again.map(({ at, ...x }: any) => ({ ...x, revalidate_at: new Date(x.revalidate_at).toISOString() })), [{ what: 'renewed', reason: '按季核对', by: 'mei', revalidate_at: '2026-12-24T09:00:00.000Z' }]); w.clock = new Date('2026-12-25T08:00:00Z')
  const due = await (await w.session('zhou', 'codex', 'studio')).call('list_due_reviews'), item = due.items.find((x: Obj) => x['ref'] === ref)
  assert.deepEqual([item.owner, item.due[0].text], ['mei', '已到复验日期。']); assert.match(due.next_step, /approve_version/); assert.doesNotMatch(due.next_step, /决定|record_follow_up/)
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,status,follow_up_by,watch_until) VALUES ('studio','i-old','asset','skill',1,'boundary','normal','closed','zhou','2026-12-20')`)
  assert.match((await (await w.session('zhou', 'codex', 'studio')).call('list_due_reviews')).next_step, /record_follow_up/)
})

test('people read one instruction at a time, dates as they know them, and what is true of a method that may only be called', async () => {
  const { lin, mei, ana, bo } = await studio()
  const draft = await make(lin, mei, share('skill', { title: '待评方法' }))
  assert.equal((await ana.call('get_version', { ref: draft })).notice, '这是待复验的候选版本，请先独立评审，提交后会显示作者。')
  const input = share('skill', { audience: 'callable', export_allowed: false }); assert.match((await rejects(lin.call('prepare_share', { ...input, reader_ids: ['user_zhou'] }), 'INVALID')).message, /仅可调用/)
  const callable = await make(lin, mei, input); await judge(ana, callable)
  const { preview } = await mei.call('approve_version', { ref: callable, reason: '可以调用' })
  assert.match(preview['说明'], /步骤仍只给维护人和审核人/); assert.doesNotMatch(preview['说明'], /能搜索和查看/)
  const said = describe(forPage('commit_share', (await lin.call('prepare_share', share('knowledge', { title: '新规格' }))).preview)).text
  assert.deepEqual([said.split('>来源<').length, said.includes('所依据的版本')], [2, true], 'two different things have two names')
  const decided = await make(lin, mei, share('decision')); await approve(mei, bo, decided)
  const card = (await cards(lin)).cards.find((c: Obj) => c['ref'] === decided); assert.ok(card.limits.includes('复验日期 2027-03-01 00:00（北京时间）'), JSON.stringify(card.limits))
})

test('a resource says what it can really be used for', async () => {
  const { lin, mei, ana, zhou } = await studio(), ref = await make(lin, mei, share('resource')); await approve(mei, ana, ref)
  const { license } = await zhou.call('get_version', { ref }); assert.deepEqual([license.purposes.includes('internal_production'), license.usable_for], [true, ['internal_review']])
  assert.equal('usable_for' in (await zhou.call('get_version', { ref: 'skill@1' })).license, false); await rejects(use(zhou, ref), 'PRECONDITION')
})

test('every rule that a check can name is written out for people, in both languages', () => {
  const read = (f: string) => readFileSync(new URL(`../../packages/${f}`, import.meta.url), 'utf8'), all = (s: string, re: RegExp) => [...s.matchAll(re)].map((m) => m[1]!)
  const kinds = read('contracts/kinds.ts'), checks = read('domain/assets/checks.ts'), scans = read('contracts/content-checks.mjs')
  const rules = new Set([...all(kinds, /\bbad\([^\n]*?, '([a-z_]+)'/g), ...all(kinds + checks + read('domain/assets/share.ts') + scans, /\brule: '([a-z_]+)'/g), ...all(kinds, /'(unknown_field)'/g), ...all(checks, /\bbad\([^\n]*?, '([a-z_]+)'\)/g), ...all(checks, /rule = '([a-z_]+)'/g), ...all(scans, /^\s+\['([a-z_]+)', \//gm),
    ...all(kinds, /\b(type|minLength|maxLength|minItems|maxItems|uniqueItems|pattern|enum|format|minimum|minProperties)\b:/g)])
  for (const known of ['source_mismatch', 'same_as_pass', 'currency_unclear', 'ref_unavailable', 'foreign_org', 'jwt', 'shell_block', 'minLength', 'scope_overclaimed', 'time_zone_required']) assert.ok(rules.has(known), `the reader no longer finds ${known}`)
  for (const r of rules) { assert.ok(RULES[r], `${r} has no words`); assert.doesNotMatch(say(RULES[r]!), /\p{Script=Han}/u, r) }
})
