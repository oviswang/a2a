/** Which judgment a review may be measured by, what happens to an approval when that judgment falls away, and how old approvals without one are found. */
import test from 'node:test'
import { byColleague } from './second-author.ts'
import assert from 'node:assert/strict'
import { rejects, world, type Session, type World } from '../harness.ts'
import type { AppError } from '#core/errors.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { drainOutbox } from '#domain/worker.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { unsupportedApprovals } from '../../scripts/unsupported-approvals.ts'
import { accept, applicability, complete, LICENSE, share, submit } from './assets-fixtures.ts'

const CAP = 'subtitle-check', TASK = 'subtitle_check', ALL = { task_kinds: ['*'], languages: ['*'], markets: ['*'] }
async function studio() {
  const w = await world(); await byColleague(w)
  for (const u of ['ana', 'bo']) await w.join(u, 'studio', ['member', 'maintainer'])
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_mei')`)
  const s = (u: string) => w.session(u, u === 'zhou' ? 'codex' : 'claude_code', 'studio')
  return { w, mei: await s('mei'), ana: await s('ana'), bo: await s('bo'), lin: await s('lin'), zhou: await s('zhou') }
}
type Studio = Awaited<ReturnType<typeof studio>>
const opinion = (over: Record<string, unknown> = {}) => ({ target: `capability:${CAP}@2`, env_id: 'env-a', sample_digest: 'sample-one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '首尾相接不再误报。', ...over })
const review = (s: Session, over: Record<string, unknown> = {}) => s.confirmed('record_review', opinion(over))
const change = (over: Record<string, unknown> = {}) => ({ capability_id: CAP, task_scope: TASK, env_id: 'env-a', action: 'promote', to_revision: 2, expected_generation: 0, reason: '新版减少误报。', ...over })
const codes = (e: AppError) => (e.details!['reasons'] as { code: string }[]).map((r) => r.code)
const idOf = (ref: string) => ref.split('@')[0]!
const add = async (s: Session, keeper: Session, input: object): Promise<string> => (await accept(keeper, (await submit(s, input)).submission_id)).ref
/** An approved judgment, measured by its own text. */
async function rule({ lin, ana, mei }: Studio, over: Record<string, unknown> = {}): Promise<string> {
  const ref = await add(lin, mei, share('judgment', { title: '字幕评审标准', export_allowed: false, ...over }))
  await review(ana, { target: `asset:${ref}`, env_id: undefined, rubric_ref: ref }); await mei.confirmed('approve_version', { ref, reason: '标准清楚' })
  return ref
}
const due = async (s: Session, ref: string) => ((await s.call('list_due_reviews')).items as any[]).find((x) => x.ref === ref)
async function exported(w: World, mei: Session) {
  const { export_id } = await mei.confirmed('request_export', { scope: 'all' }); await drainOutbox(w.env)
  const { package_digest } = await mei.call('export_status', { export_id }), { body } = await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', export_id)).ticket)
  return Buffer.from(verifyExport(body, 'studio', { receipt: package_digest }).files.get('feedback.jsonl')!).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.type === 'review')
}

test('a review is measured only by a judgment of this organization that its reviewer may use now, for capability, part and form alike', async () => {
  const s = await studio(), { w, mei, ana, bo, lin } = s
  await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,template,est_tokens,digest,created_by) VALUES ('studio','form',1,$1,2,'full','先校验起止，再判断重叠','100',repeat('a',64),'user_mei')`, [CAP])
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('guild','guild-rule','judgment','user_lin'),('studio','secret-rule','judgment','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) VALUES ('guild','guild-rule',1,'judgment','GUILD-ONLY','user_lin','lin','org','r','guild-internal-demo','{}','d','{}','verified',now()),('studio','secret-rule',1,'judgment','字幕评审标准','user_mei','mei','restricted','r','studio-internal-demo','{}','d','{}','verified',now())`)
  for (const id of ['late', 'over', 'made', 'last']) await mei.confirmed('manage_license', { action: 'create', license_id: id, label: id, purposes: id === 'made' ? ['internal_production'] : ['internal_production', 'internal_review'], can_read: true })
  const late = await rule(s, { license_id: 'late' }), over = await rule(s, { license_id: 'over' }), made = await rule(s, { license_id: 'made' }), aged = await rule(s), last = await rule(s, { license_id: 'last' }), candidate = await add(lin, mei, share('judgment', { title: '还没获准的标准' }))
  await w.sql(`UPDATE asset_versions SET revalidate_at='2026-12-24T07:00:00Z' WHERE org_id='studio' AND asset_id=$1`, [idOf(aged)])
  await w.sql(`UPDATE licenses SET valid_from='2027-01-01T00:00:00Z' WHERE org_id='studio' AND license_id='late'`); await w.sql(`UPDATE licenses SET valid_until='2026-12-24T07:00:00Z' WHERE org_id='studio' AND license_id='over'`)
  const targets = [{}, { target: 'asset:skill@2', env_id: undefined }, { target: 'delivery:form@1' }], before = await w.sql('SELECT count(*)::int AS n FROM reviews')
  for (const t of targets) {
    for (const [rubric_ref, code] of [['guild-rule@1', 'NOT_FOUND'], ['judgment@9', 'NOT_FOUND'], ['secret-rule@1', 'NOT_FOUND'], [late, 'PRECONDITION'], [over, 'PRECONDITION'], [made, 'PRECONDITION'], [aged, 'PRECONDITION'], [candidate, 'PRECONDITION'], ['skill@1', 'INVALID'], ['judgment', 'INVALID']] as const) {
      const e = await rejects(ana.call('record_review', opinion({ ...t, rubric_ref })), code); assert.doesNotMatch(JSON.stringify([e.message, e.details]), /GUILD-ONLY|字幕评审标准/)
    }
    assert.equal((await ana.call('record_review', opinion(t))).status, 'confirmation_required', 'the usable one is accepted for the same work')
  }
  assert.deepEqual(await w.sql('SELECT count(*)::int AS n FROM reviews'), before, 'a refused review leaves nothing')
  // What was fine in the preview is checked again when it is saved.
  const asked = await bo.call('record_review', opinion({ rubric_ref: last })); await bo.approve(asked.intent_id)
  await w.sql(`UPDATE licenses SET valid_until='2026-12-24T07:00:00Z' WHERE org_id='studio' AND license_id='last'`)
  await rejects(bo.call('record_review', {}, { intentId: asked.intent_id }), 'PRECONDITION')
})

test('a judgment has to be meant for the market, the language and the task of what it measures', async () => {
  const s = await studio(), { w, ana, lin, mei } = s
  await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,template,est_tokens,digest,created_by) VALUES ('studio','form',1,$1,2,'full','先校验起止，再判断重叠','100',repeat('a',64),'user_mei')`, [CAP])
  for (const [dim, other] of [['task_kinds', 'poster_check'], ['languages', 'en'], ['markets', 'sg']] as const) {
    const narrow = await rule(s, { applicability: { ...applicability, [dim]: [other] } }), both = await rule(s, { applicability: { ...applicability, [dim]: [other, ...applicability[dim]] } }), any = await rule(s, { applicability: { ...applicability, [dim]: ['*'] } })
    for (const t of [{}, { target: 'asset:skill@2', env_id: undefined }, { target: 'delivery:form@1' }]) {
      assert.deepEqual((await rejects(ana.call('record_review', opinion({ ...t, rubric_ref: narrow })), 'PRECONDITION')).details, { outside: [dim] })
      for (const rubric_ref of [both, any]) assert.equal((await ana.call('record_review', opinion({ ...t, rubric_ref }))).status, 'confirmation_required')
    }
  }
  // Every condition the work names has to be covered: one shared language is not enough. A language covers its regions, not the other way round.
  const wide = await add(lin, mei, share('skill', { title: '双语检查', applicability: { ...applicability, languages: ['zh', 'en'] } })), region = await add(lin, mei, share('skill', { title: '地区检查', applicability: { ...applicability, languages: ['zh-CN'] } }))
  const on = (ref: string, over = {}) => opinion({ target: `asset:${ref}`, env_id: undefined, ...over })
  assert.deepEqual((await rejects(ana.call('record_review', on(wide)), 'PRECONDITION')).details, { outside: ['languages'] }); assert.equal((await ana.call('record_review', on(region))).status, 'confirmation_required')
  const cn = await rule(s, { applicability: { ...applicability, languages: ['zh-CN'] } }); await rejects(ana.call('record_review', opinion({ rubric_ref: cn })), 'PRECONDITION')
})

/** A capability recommended, and a part approved, on nothing but reviews by one judgment. */
async function resting(over: Record<string, unknown> = {}) {
  const s = await studio(), { w, mei, ana, lin, zhou } = s
  await mei.confirmed('manage_license', { action: 'create', license_id: 'rule-only', label: '标准', purposes: ['internal_production', 'internal_review'], can_read: true })
  const PART = { ...applicability, task_kinds: ['part_check'] }, by = await rule(s, { license_id: 'rule-only', applicability: { ...applicability, task_kinds: [TASK, 'part_check'] }, ...over })
  await review(ana, { rubric_ref: by }); await mei.confirmed('set_default', change())
  const part = await add(lin, mei, share('skill', { title: '另一项检查', applicability: PART }))
  assert.deepEqual(codes(await rejects(mei.call('approve_version', { ref: part, reason: '通过' }), 'NOT_READY')), ['no_independent_pass'])
  await review(ana, { target: `asset:${part}`, env_id: undefined, rubric_ref: by }); await mei.confirmed('approve_version', { ref: part, reason: '通过' })
  /** The same question at every place that recommends, offers, approves or hands out. */
  const state = async () => {
    const offers = async (ref: string, input: object): Promise<boolean> => (await zhou.call('suggest_assets', { explicit: true, ...input })).cards.some((c: any) => c.ref === ref)
    const e = await mei.call('set_default', change({ expected_generation: 1 })).then(() => null, (x: AppError) => x)
    return { recommended: (await zhou.call('get_capability', { capability_id: CAP, env_id: 'env-a' })).items[0].recommendation.status, usable: (await zhou.call('search_assets', { ref: part })).items[0].usable, read: (await zhou.call('get_version', { ref: 'skill@2' })).usable,
      level: (await zhou.call('search_assets', { ref: part })).items[0].evidence_level, offered: [await offers(part, { task_kind: 'part_check' }), await offers('skill@2', { task_kind: TASK, env_id: 'env-a' })], again: e ? codes(e) : [], void: (await exported(w, mei)).filter((r) => r.rubric_fault).length, due: [(await due(mei, part))?.due[0].code, (await due(mei, `${CAP}@2`))?.due[0].code] }
  }
  return { ...s, by, part, state }
}
const GOOD = { recommended: 'recommended', usable: true, read: true, level: 'independent_human_review', offered: [true, true], again: [], void: 0, due: [undefined, undefined] }
const GONE = { recommended: 'unverified', usable: false, read: false, level: 'recorded', offered: [false, false], void: 2, due: ['review_void', 'review_void'] }
const count = async (w: World) => (await w.sql(`SELECT (SELECT count(*) FROM reviews)::int AS reviews, (SELECT count(*) FROM audit_log WHERE action IN ('review.recorded','asset.approved','default.promote'))::int AS audit, (SELECT count(*) FROM asset_versions WHERE status='verified')::int AS verified`))[0]

for (const [what, withdraw] of [
  ['suspended', ({ ana, by }) => ana.confirmed('suspend_version', { ref: by, reason: 'wrong_content' })],
  ['left without its license', ({ mei }) => mei.call('manage_license', { action: 'revoke', license_id: 'rule-only' })],
  ['vetoed', ({ bo, by }) => review(bo, { target: `asset:${by}`, env_id: undefined, rubric_ref: by, verdict: 'fail', hard_failure: true, cases: [{ id: 'c1', result: 'fail' }], reasons: '标准本身会放过提前泄露。' })],
  ['found critically wrong', ({ mei, by }) => mei.call('record_learning_event', { source: 'ci', event_id: 'e-1', target: `asset:${by}`, issue_type: 'wrong_rule', severity: 'critical', attempt_alias: 'a-1' })],
  ['no longer licensed for internal review', ({ mei }) => mei.call('manage_license', { action: 'update', license_id: 'rule-only', expected_epoch: 1, purposes: ['internal_production'] })],
  ['closed for reading', ({ mei }) => mei.call('manage_license', { action: 'update', license_id: 'rule-only', expected_epoch: 1, can_read: false })],
  ['left without something it requires', async ({ w, mei, ana, lin, by }) => {
    const basis = await add(lin, mei, share('knowledge', { title: '标准的依据' })); await review(ana, { target: `asset:${basis}`, env_id: undefined }); await mei.confirmed('approve_version', { ref: basis, reason: '通过' })
    await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','l-basis','asset',$1,1,'asset',$2,1,'depends_on','required','依据它判断','user_mei')`, [idOf(by), idOf(basis)])
    await mei.confirmed('suspend_version', { ref: basis, reason: 'wrong_content' })
  }],
] as [string, (s: Awaited<ReturnType<typeof resting>>) => Promise<unknown>][]) {
  test(`once the judgment is ${what}, nothing that rests on it is recommended until it is reviewed by another, and every place says the same`, async () => {
    const s = await resting(), { w, mei, bo, zhou, part } = s
    assert.deepEqual(await s.state(), GOOD)
    const kept = await count(w); await withdraw(s)
    const { again, ...now } = await s.state(); assert.deepEqual(now, GONE); assert.deepEqual(again, ['no_independent_pass'])
    const after = await count(w); assert(after.reviews >= kept.reviews && after.audit >= kept.audit, 'no record goes away'); assert.equal(after.verified, kept.verified - (what === 'suspended' ? 1 : 0), 'no approval is rewritten')
    assert.equal(await due(zhou, part), undefined, 'only maintainers are told'); assert.equal((await due(mei, part)).due[0].reviews[0].why, 'withdrawn')
    // Another pass by a judgment that stands brings back both, without approving anything a second time.
    const next = await rule(s, { applicability: ALL, license_id: LICENSE }); await review(bo, { rubric_ref: next }); await review(bo, { target: `asset:${part}`, env_id: undefined, rubric_ref: next })
    assert.deepEqual({ ...await s.state(), void: 0 }, GOOD)
  })
}

for (const [what, move] of [
  ['has a newer version', async ({ lin, ana, mei, by }) => { const ref = await add(lin, mei, share('judgment', { asset_id: idOf(by), base_revision: 1, export_allowed: false, applicability: ALL, payload: { ...complete.judgment.payload, rubric: '关键字幕不得提前泄露情节和人物' } })); await review(ana, { target: `asset:${ref}`, env_id: undefined, rubric_ref: ref }); await mei.confirmed('approve_version', { ref, reason: '写得更清楚' }) }],
  ['is past the end of its license', ({ w }) => w.sql(`UPDATE licenses SET valid_until='2026-12-24T07:00:00Z' WHERE org_id='studio' AND license_id='rule-only'`)],
  ['is due for its own next review', ({ w, by }) => w.sql(`UPDATE asset_versions SET revalidate_at='2026-12-24T07:00:00Z' WHERE org_id='studio' AND asset_id=$1`, [idOf(by)])],
] as [string, (s: Awaited<ReturnType<typeof resting>>) => Promise<unknown>][]) {
  test(`a judgment that ${what} stops nothing it was used for: the review keeps the meaning its version had, and maintainers are told to look`, async () => {
    const s = await resting(), { mei, zhou, bo, part, by } = s
    await move(s)
    assert.deepEqual(await s.state(), { ...GOOD, due: ['rubric_changed', 'rubric_changed'] })
    assert.deepEqual([(await due(mei, part)).due[0].rubrics, await due(zhou, part)], [[by], undefined])
    if (what === 'has a newer version') await review(bo, { rubric_ref: `${idOf(by)}@2` })
    else await rejects(bo.call('record_review', opinion({ rubric_ref: by })), 'PRECONDITION')      // it may stand for what was, not measure anything new
    assert.equal((await due(mei, `${CAP}@2`))?.due[0].code, what === 'has a newer version' ? undefined : 'rubric_changed', 'one review by the new version is enough')
  })
}

test('an approval from before the check is found, is not recommended until reviewed again, and keeps its records; first judgments and versions nobody reviewed are left alone', async () => {
  const s = await studio(), { w, mei, bo, lin, zhou } = s, first = await rule(s, { title: '第一条标准' })
  const old = await add(lin, mei, share('skill', { title: '旧方法' })), wrong = await add(lin, mei, share('skill', { title: '用未获准标准批准的方法' })), fine = await add(lin, mei, share('skill', { title: '合格的方法' })), draft = await add(lin, mei, share('judgment', { title: '一直没获准的标准' })), other = await rule(s, { applicability: { ...applicability, languages: ['en'] } })
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id=ANY($1)`, [[old, wrong, fine].map(idOf)])
  await w.sql(`UPDATE capability_versions SET status='verified', verified_at=now() WHERE capability_id=$1 AND revision=2`, [CAP]); await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id='studio' AND asset_id='skill' AND revision=2`)
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,updated_by) VALUES ('studio',$1,$2,'env-a',2,'user_mei')`, [CAP, TASK])
  const put = (id: string, type: string, target: string, rubric: string, env: string | null = null) => w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,holdout,verdict,reasons) VALUES ('studio',$1,$2,$3,$4,$5,'s-'||$1,$6,'user_ana','human',true,true,'pass','逐条看过。')`, [id, env, type, idOf(target), Number(target.split('@')[1]), rubric])
  await put('r-old', 'asset', old, 'skill@1'); await put('r-wrong', 'asset', wrong, draft); await put('r-fine', 'asset', fine, 'judgment@1'); await put('r-cap', 'capability', `${CAP}@2`, other, 'env-a')
  const was = await count(w), looks = async (ref: string) => (await zhou.call('search_assets', { ref })).items[0].usable
  const why = async () => Object.fromEntries(((await mei.call('list_due_reviews')).items as any[]).filter((x) => x.due[0].code === 'review_void').map((x) => [x.ref, x.due[0].reviews.map((r: any) => r.why)]))
  assert.deepEqual(await why(), { [old]: ['not_a_judgment'], [wrong]: ['never_approved'], [`${CAP}@2`]: ['out_of_scope'] })
  assert.match((await mei.call('list_due_reviews')).next_step, /重新独立评审/); assert.doesNotMatch(JSON.stringify(await zhou.call('list_due_reviews')), /review_void|r-old/)
  assert.deepEqual([await looks(old), await looks(wrong), await looks(fine), await looks(first), await looks('knowledge@1'), (await zhou.call('get_capability', { capability_id: CAP, env_id: 'env-a' })).items[0].recommendation.status], [false, false, true, true, true, 'unverified'])
  // The operator sees the same, as counts and references, from a transaction that cannot write.
  const found = await unsupportedApprovals(w.url)
  assert.deepEqual(found, [{ org: 'guild', found: {} }, { org: 'studio', found: { [`asset:${old}`]: ['not_a_judgment'], [`asset:${wrong}`]: ['never_approved'], [`capability:${CAP}@2`]: ['out_of_scope'] } }])
  assert.doesNotMatch(JSON.stringify(found), /旧方法|逐条看过|user_|ana/)
  assert.deepEqual(await count(w), was, 'looking changes nothing')
  await review(bo, { target: `asset:${old}`, env_id: undefined }); await review(bo)
  assert.deepEqual([await why(), await looks(old), (await zhou.call('get_capability', { capability_id: CAP, env_id: 'env-a' })).items[0].recommendation.status], [{ [wrong]: ['never_approved'] }, true, 'recommended'])
  assert.deepEqual(await w.sql(`SELECT rubric_ref FROM reviews WHERE review_id='r-old'`), [{ rubric_ref: 'skill@1' }], 'the old review stays as it was')
})

test('a pass by a judgment that was withdrawn can neither keep a dispute open nor be what settles it; the objection stays', async () => {
  const s = await studio(), { w, mei, ana, bo, zhou } = s, by = await rule(s)
  await w.join('kim', 'studio', ['member', 'maintainer']); await w.join('eva', 'studio', ['member', 'maintainer']); const kim = await w.session('kim', 'codex', 'studio'), eva = await w.session('eva', 'codex', 'studio')
  await review(ana, { rubric_ref: by }); await review(bo, { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }], reasons: '反转镜头误报。' })
  const ruling = { target: `capability:${CAP}@2`, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass', reasons: '第一位的依据充分。' }, asked = await kim.call('adjudicate', ruling); await kim.approve(asked.intent_id)
  assert.equal(asked.status, 'confirmation_required')
  await mei.confirmed('suspend_version', { ref: by, reason: 'wrong_content' })
  await mei.confirmed('assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_ana' })
  // Both the ruling already shown and a new one: the pass it would confirm rests on nothing any more.
  await rejects(kim.call('adjudicate', {}, { intentId: asked.intent_id }), 'PRECONDITION'); await rejects(eva.call('adjudicate', ruling), 'PRECONDITION')
  assert.deepEqual(codes(await rejects(ana.call('set_default', change()), 'FORBIDDEN').then(async () => { await mei.confirmed('assign_maintainer', { type: 'capability', id: CAP, user_id: 'user_ana' }); return rejects(ana.call('set_default', change()), 'NOT_READY') })), ['sample_failed', 'no_independent_pass'])
  // A new pass by a standing judgment makes it a dispute again, and then it can be settled.
  await review(eva); await kim.confirmed('adjudicate', ruling); await ana.confirmed('set_default', change())
  assert.equal((await zhou.call('get_capability', { capability_id: CAP, env_id: 'env-a' })).items[0].recommendation.status, 'recommended')
})

/** Three more people, for what takes more than one opinion. */
async function crowd() {
  const s = await studio(), more: Record<string, Session> = {}
  for (const u of ['kim', 'eva', 'gil']) { await s.w.join(u, 'studio', ['member', 'maintainer']); more[u] = await s.w.session(u, 'codex', 'studio') }
  const status = async () => (await s.zhou.call('get_capability', { capability_id: CAP, env_id: 'env-a' })).items[0]?.recommendation.status
  return { ...s, kim: more['kim']!, eva: more['eva']!, gil: more['gil']!, status }
}
const KEY = [{ id: 'c1', result: 'pass', must_pass: true }], part = (ref: string, over = {}) => ({ target: `asset:${ref}`, env_id: undefined, ...over })

test('a case that must pass is passed by two people who both ran it on the same sample, for a part, a capability and a form', async () => {
  const s = await crowd(), { w, mei, ana, bo, kim, lin, gil } = s
  await w.sql(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,template,est_tokens,digest,created_by) VALUES ('studio','form',1,$1,2,'full','先校验起止，再判断重叠','100',repeat('a',64),'user_zhou')`, [CAP])
  const ref = await add(lin, mei, share('skill', { title: '关键方法' })), approve = () => mei.call('approve_version', { ref, reason: '通过' }), promote = () => gil.call('set_default', change({ delivery: 'form@1' }))
  for (const [type, id] of [['capability', CAP], ['asset', 'skill']]) await mei.confirmed('assign_maintainer', { type, id, user_id: 'user_gil' })
  for (const [on, ask, keeper] of [[part(ref), approve, mei], [{}, () => gil.call('set_default', change()), gil], [{ target: 'delivery:form@1' }, promote, gil]] as const) {
    // Who keeps it has given their own opinion on the case, so they are told what is missing. They are one of the two.
    await review(keeper, { ...on, cases: KEY }); const refused = async (why: string, code = 'needs_second_reviewer') => assert.deepEqual(codes(await rejects(ask(), 'NOT_READY')), [code], why)
    await refused('one alone')
    await review(ana, { ...on, sample_digest: 'unrelated', cases: [{ id: 'zzz', result: 'pass' }], reasons: '看了标题。' }); await refused('the second judged something else')
    await review(bo, { ...on, cases: [{ id: 'c1', result: 'not_run' }, { id: 'c2', result: 'pass' }], reasons: '这个用例没有运行。' }); await refused('the second says that they did not run it')
    await review(ana, { ...on, sample_digest: 'unrelated', cases: KEY }); await refused('the same case on another sample is another one, which its keeper has yet to run', 'case_open')
    await review(bo, { ...on, sample_digest: 'unrelated', cases: KEY }); await refused('two have passed that, and still only one the first', 'case_open')
    await review(kim, { ...on, cases: [{ id: 'c1', result: 'pass' }] }); assert.equal((await ask()).status, 'confirmation_required')
  }
})

test('what took two reviewers is not restored by one, whether both reviews fell away or only one', async () => {
  for (const both of [true, false]) {
    const s = await crowd(), { mei, ana, bo, kim, status } = s, by = await rule(s)
    await review(ana, { rubric_ref: by, cases: KEY }); await review(bo, { cases: KEY, ...(both ? { rubric_ref: by } : {}) }); await mei.confirmed('set_default', change()); assert.equal(await status(), 'recommended')
    await mei.confirmed('suspend_version', { ref: by, reason: 'wrong_content' })
    const stopped = async () => assert.deepEqual([await status(), (await due(mei, `${CAP}@2`))?.due[0].code, (await unsupportedApprovals(s.w.url))![1]!.found], ['unverified', 'review_void', { [`capability:${CAP}@2`]: ['withdrawn'] }])
    await stopped()
    if (both) { await review(ana, { sample_digest: 'sample-two', cases: KEY }); await stopped(); await review(ana, { sample_digest: 'sample-two', cases: KEY }); await stopped(); await review(bo, { sample_digest: 'sample-three', cases: [{ id: 'easy', result: 'pass' }] }); await stopped() }
    await review(kim, { sample_digest: both ? 'sample-two' : 'sample-one', cases: KEY }); assert.deepEqual([await status(), await due(mei, `${CAP}@2`)], ['recommended', undefined])
  }
})

test('a judgment that waits for its own new review measures nothing new; what it measured stands, and maintainers see it', async () => {
  const s = await crowd(), { mei, ana, bo, lin, zhou, status } = s, first = await rule(s, { title: '规则' })
  const fixed = await add(lin, mei, share('judgment', { asset_id: idOf(first), base_revision: 1, export_allowed: false, payload: { ...complete.judgment.payload, rubric: '改正后的标准：反转镜头也要看' } }))
  await review(ana, part(fixed, { rubric_ref: first })); await mei.confirmed('approve_version', { ref: fixed, reason: '改正错误' }); await review(ana, { rubric_ref: fixed }); await mei.confirmed('set_default', change())
  await mei.confirmed('suspend_version', { ref: first, reason: 'wrong_content' })      // the mistake that `fixed` corrects
  assert.deepEqual([await status(), (await zhou.call('search_assets', { ref: fixed })).items[0].usable, (await due(mei, fixed)).due[0].code, (await due(mei, `${CAP}@2`)).due[0].code], ['recommended', false, 'review_void', 'rubric_changed'])
  await rejects(bo.call('record_review', opinion({ rubric_ref: fixed })), 'PRECONDITION')
  await review(bo, part(fixed, { rubric_ref: fixed })); assert.equal((await bo.call('record_review', opinion({ rubric_ref: fixed }))).status, 'confirmation_required', 'measured by its own text, it stands on its own')
  assert.deepEqual([await status(), await due(mei, `${CAP}@2`)], ['recommended', undefined])
})

test('a ruling for a pass falls with that pass: the objection counts again until somebody passes that very sample and it is ruled on anew', async () => {
  const s = await crowd(), { mei, ana, bo, kim, eva, gil, status } = s, by = await rule(s), ruling = { target: `capability:${CAP}@2`, sample_digest: 'sample-one', env_id: 'env-a', verdict: 'pass', reasons: '第一位的依据充分。' }
  await review(ana, { rubric_ref: by }); await review(bo, { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }], reasons: '反转镜头误报。' }); await kim.confirmed('adjudicate', ruling); await mei.confirmed('set_default', change()); assert.equal(await status(), 'recommended')
  await mei.confirmed('suspend_version', { ref: by, reason: 'wrong_content' }); assert.equal(await status(), 'failed')
  await review(eva, { sample_digest: 'easy-sample' }); assert.equal(await status(), 'failed', 'an easier sample answers nothing')
  await review(eva); assert.notEqual(await status(), 'recommended'); await gil.confirmed('adjudicate', ruling); assert.equal(await status(), 'recommended')
})

test('a capability that stops because of a part is listed under its own name, with that part, for maintainers and for the operator', async () => {
  const s = await crowd(), { w, mei, ana, bo, lin, zhou, status } = s, by = await rule(s)
  const ref = await add(lin, mei, share('skill', { title: '单独评审过的部分' })); await review(ana, part(ref, { rubric_ref: by })); await mei.confirmed('approve_version', { ref, reason: '通过' })
  await mei.call('link_assets', { src: `capability:${CAP}@2`, dst: `asset:${ref}`, relation: 'depends_on', requirement: 'required', basis: '要用到它' }); await review(ana); await mei.confirmed('set_default', change()); assert.equal(await status(), 'recommended')
  await mei.confirmed('suspend_version', { ref: by, reason: 'wrong_content' }); assert.equal(await status(), 'unverified')
  const whole = await due(mei, `${CAP}@2`); assert.deepEqual([whole.due[0].code, whole.due[0].needs, (await due(mei, ref)).due[0].code, await due(zhou, `${CAP}@2`)], ['part_void', [`asset:${ref}`], 'review_void', undefined])
  assert.deepEqual((await unsupportedApprovals(w.url))![1]!.found, { [`asset:${ref}`]: ['withdrawn'], [`capability:${CAP}@2`]: [`needs asset:${ref}`] })
  await review(bo, part(ref)); assert.deepEqual([await status(), await due(mei, `${CAP}@2`), (await unsupportedApprovals(w.url))![1]!.found], ['recommended', undefined, {}])
})

test('how many assets were reviewed does not decide how often their judgments are looked at', async () => {
  const looked = async (n: number) => {
    const { w, mei } = await studio(), zhou = await w.session('zhou', 'codex', 'studio')
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'studio','m-'||g,'skill','user_mei' FROM generate_series(1,$1) g`, [n])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT 'studio','m-'||g,1,'skill','检查方法 '||g,'user_lin','lin','org','r',$2,'{}','d',$3,'verified',now() FROM generate_series(1,$1) g`, [n, LICENSE, applicability])
    for (const u of ['ana', 'bo']) await w.sql(`INSERT INTO reviews(org_id,review_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,holdout,verdict,reasons) SELECT 'studio','r-'||$2||g,'asset','m-'||g,1,'s-'||g,'judgment@1','user_'||$2,'human',true,true,'pass','好' FROM generate_series(1,$1) g`, [n, u])
    // Comparing the conditions of a judgment is what every look ends in. The database counts it. It reports a connection's counts when that one ends.
    const reconnect = () => w.sql('SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()')
    await w.sql('ANALYZE'); await w.sql(`ALTER DATABASE ${new URL(w.url).pathname.slice(1)} SET track_functions='all'`); await reconnect()
    const slow: string[] = []
    for (const [name, ask] of Object.entries({ search: () => zhou.call('search_assets', { query: '检查' }), task: () => zhou.call('search_assets', { task_kind: TASK }), suggest: () => zhou.call('suggest_assets', { task_kind: TASK, explicit: true }), due: () => mei.call('list_due_reviews', {}),
      capability: () => mei.call('get_capability', { capability_id: CAP }), export: () => mei.call('request_export', { scope: 'all' }) })) {
      const times: number[] = []; for (let i = 0; i < 3; i++) { const t = performance.now(); await ask(); times.push(performance.now() - t) }
      if (Math.min(...times) > 1500) slow.push(`${name} ${times.map(Math.round).join(' ')} ms`)      // about 50 to 150 ms on an idle machine
    }
    assert.deepEqual(slow, []); await reconnect(); await w.sql('SELECT pg_stat_clear_snapshot()')
    return w.sql(`SELECT funcname, calls::int FROM pg_stat_user_functions WHERE funcname IN ('rubric_faults','outside_scope','open_cases','has_judged') ORDER BY 1`)
  }
  const [few, many] = await Promise.all([looked(30), looked(300)]); assert.deepEqual(many, few); assert(few.some((f) => f.funcname === 'outside_scope'), JSON.stringify(few))
})
