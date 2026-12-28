import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { digestOf, sha256 } from '#core/util.ts'

const w = await world()
w.env.evalLimits.maxCalls = 100_000; w.env.evalLimits.maxCostMinor = 100_000_000
await w.join('ren', 'studio', ['member', 'maintainer'])          // qualified reviewer who wrote nothing
const mei = await w.session('mei', 'claude_code', 'studio'), ren = await w.session('ren', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), guild = await w.session('lin', 'claude_code', 'guild')
const CAP = 'subtitle-check@1', TASK = 'subtitle_check', GATE = '反转镜头人工复审'
const PARTS = { provider: 'demo', model: 'model-a', model_revision: '2026-12-01', client: 'claude_code', client_version: '2.1.0', tools_digest: sha256('tools'), config_digest: sha256('config'), confidence: 'reported' }

const environment = async (over: Record<string, unknown> = {}, s: Session = mei) => { const { env_id, fingerprint } = await s.call('report_model_version', { ...PARTS, ...over }); return { env_id, fingerprint } as { env_id: string; fingerprint: string } }
type Env = Awaited<ReturnType<typeof environment>>
const full = await mei.call('publish_delivery', { capability: CAP, form: 'full', template: '先校验起止时间，再比较两个半开区间是否真正重叠。遇到非法输入时停止并说明原因，最后交由人工复审反转镜头。', required_checks: [GATE] })
const compact = await mei.call('publish_delivery', { capability: CAP, form: 'compact', template: '校验起止，再判断重叠。', required_checks: [GATE] })

let samples = 0
/** A complete plan in the shape of experiment-template.json. */
const planOf = (envs: Env[], over: Record<string, unknown> = {}) => ({
  live_enabled: true, plan_id: null, org_id: null, permission_ref: 'demo-permission-1', owner_ref: 'mei', experiment: 'M', arms: ['M0', 'M1', 'M2', 'M3'], environment_refs: envs.map((e) => e.env_id),
  sample_manifest_digest: sha256(`holdout-${++samples}`), independent_unit: 'work', planned_units: 5, repeats: 1, randomization_rule: 'shuffle per task', primary_comparison: 'M3-M2', metric_definition: 'blind quality score 0-100',
  minimum_benefit: { quality: 5, relative_saving: 0.1 }, quality_margin: 2, hard_gate_refs: ['judgment@1'], blind_review_protocol: 'two reviewers, arms hidden', reviewer_aliases: ['ren'], stop_rule: 'stop when any limit is reached',
  budget: { max_calls: 200, max_cost_minor: 1_000_000, currency: 'CNY', max_minutes: 5000 }, window_utc: { from: '2026-12-24T00:00:00Z', to: '2027-01-24T00:00:00Z' },
  capability_ref: CAP, tasks: ['t1', 't2', 't3', 't4', 't5'], deliveries: { M2: full.delivery, M3: compact.delivery },
  sample_isolation: { development_digest: sha256('development'), holdout_excluded_from_context: true, separate_sessions: true }, ...over,
})
const register = async (envs: Env[], over: Record<string, unknown> = {}): Promise<string> => (await mei.call('request_adaptation_eval', { plan: planOf(envs, over) })).plan_id
const slot = (plan_id: string, e: Env, task: string, arm: string, over: Record<string, unknown> = {}) => ({ plan_id, env_id: e.env_id, task, arm, repeat: 1, attempt: 1, max_cost_minor: 200, max_minutes: 20, ...over })
const report = (run_id: string, e: Env, task: string, over: Record<string, unknown> = {}) => ({ run_id, env_fingerprint: e.fingerprint, input_digest: sha256(`input-${task}`), passed: true, hard_failure: false, quality: 80, minutes: 10, cost_minor: 100, observed: { false_positives: 0 }, injected_skills: [], ...over })
const run = async (plan: string, e: Env, task: string, arm: string, result: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => {
  const { run_id } = await mei.call('reserve_eval_run', slot(plan, e, task, arm, over))
  return { run_id: run_id as string, receipt: await mei.call('record_eval_run', report(run_id, e, task, result)) }
}
/** Synthetic results for a whole plan: every run is reported, `by` gives what each arm produced. */
async function runAll(plan: string, e: Env, by: (arm: string, task: string) => Record<string, unknown>, tasks = ['t1', 't2', 't3', 't4', 't5'], repeats = 1) {
  for (const task of tasks) for (const arm of ['M0', 'M1', 'M2', 'M3']) for (let repeat = 1; repeat <= repeats; repeat++) await run(plan, e, task, arm, by(arm, task), { repeat })
}
const useful = (arm: string) => ({ quality: { M0: 40, M1: 60, M2: 85, M3: 85 }[arm], cost_minor: arm === 'M3' ? 60 : 100 })
const review = (target: string, e: Env, over: Record<string, unknown> = {}, by: Session = ren) => by.confirmed('record_review', { target, env_id: e.env_id, sample_digest: sha256(`review-${target}`), rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '新样本逐条核对，没有误报。', ...over })
const promote = (e: Env, over: Record<string, unknown> = {}) => mei.confirmed('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id: e.env_id, action: 'promote', to_revision: 1, expected_generation: 0, reason: '独立复验已通过', ...over })
const decision = (e: Env | '*', disposition: string, plan_id?: string, over: Record<string, unknown> = {}) => mei.call('record_adaptation_decision', { capability: CAP, task_scope: TASK, env_id: e === '*' ? '*' : e.env_id, disposition, reason: '根据对照评测结果', ...(plan_id ? { plan_id } : {}), ...over })
const pointers = () => w.sql(`SELECT * FROM defaults ORDER BY env_id, task_scope`)
const stateIn = async (e: Env) => (await w.sql(`SELECT state FROM adaptation_state WHERE env_id=$1 AND task_scope=$2 AND capability_revision=1`, [e.env_id, TASK]))[0]?.state

test('a missing or floating part makes the environment unknown, and nobody can report it as verified', async () => {
  for (const over of [{ model_revision: undefined }, { model_revision: 'latest' }, { client_version: '' }, { tools_digest: 'unknown' }, { config_digest: undefined }]) {
    const r = await mei.call('report_model_version', { ...PARTS, model: 'model-gap', ...over })
    assert.equal(r.confidence, 'unknown'); assert.equal(r.missing.length, 1)
  }
  await rejects(mei.call('report_model_version', { ...PARTS, confidence: 'verified' }), 'INVALID')
  const a = await mei.call('report_model_version', { ...PARTS, model: 'model-same' }), b = await zhou.call('report_model_version', { ...PARTS, model: 'model-same' })
  assert.equal(a.env_id, b.env_id); assert.equal(a.confidence, 'reported')
})

test('only a maintainer can verify an environment, with evidence, complete parts and their own approval', async () => {
  const e = await environment({ model: 'model-verify' }), gap = await environment({ model: 'model-verify', client_version: undefined })
  const evidence = { method: '客户端关于页面截图核对', evidence_ref: 'demo-check-7' }
  await rejects(zhou.call('verify_environment', { env_id: e.env_id, evidence }), 'FORBIDDEN')
  await rejects(mei.call('verify_environment', { env_id: gap.env_id, evidence }), 'PRECONDITION')
  await rejects(mei.call('verify_environment', { env_id: e.env_id, evidence: { method: '待补', evidence_ref: '待补' } }), 'INVALID')
  const asked = await mei.call('verify_environment', { env_id: e.env_id, evidence })
  assert.equal(asked.status, 'confirmation_required')
  assert.equal((await w.sql('SELECT confidence FROM environments WHERE env_id=$1', [e.env_id]))[0].confidence, 'reported')
  await mei.approve(asked.intent_id)
  assert.equal((await mei.call('verify_environment', {}, { intentId: asked.intent_id })).confidence, 'verified')
  await zhou.call('report_model_version', { ...PARTS, model: 'model-verify', confidence: 'unknown' })
  assert.equal((await w.sql('SELECT confidence FROM environments WHERE env_id=$1', [e.env_id]))[0].confidence, 'verified')
})

test('[N13] an environment with an unconfirmed model version is unknown and inherits no verified standing', async () => {
  const known = await environment({ model: 'n13' })
  await review(`capability:${CAP}`, known); await promote(known)
  const asked = { capability_id: 'subtitle-check', revision: 1, task_kind: TASK, language: 'zh', market: 'demo' }
  assert.equal((await zhou.call('get_capability', { ...asked, env_id: known.env_id })).items[0].recommendation.recommended, true)

  const unknown = await mei.call('report_model_version', { ...PARTS, model: 'n13', model_revision: undefined })
  assert.equal(unknown.confidence, 'unknown'); assert.deepEqual(unknown.missing, ['model_revision'])
  const before = await pointers()
  assert.notEqual((await zhou.call('get_capability', { ...asked, env_id: unknown.env_id })).items[0]?.recommendation.recommended, true)
  const refused = await rejects(mei.call('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id: unknown.env_id, action: 'promote', to_revision: 1, expected_generation: 0, reason: '沿用已验证结论' }), 'NOT_READY')
  assert.ok((refused.details!['reasons'] as { code: string }[]).some((r) => r.code === 'env_unknown'))
  // Even a pass recorded in the unknown environment does not qualify it.
  await review(`capability:${CAP}`, unknown)
  await rejects(mei.call('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id: unknown.env_id, action: 'promote', to_revision: 1, expected_generation: 0, reason: '沿用已验证结论' }), 'NOT_READY')
  const d = await decision(unknown, 'keep')
  assert.equal(d.disposition, 'retest'); assert.equal(d.requested, 'keep'); assert.ok(d.downgraded_because.includes('environment_unknown'))
  assert.deepEqual(await pointers(), before)
  assert.equal(await stateIn(unknown), 'retest')
})

test('no delivery form can drop a required check, carry a script, or exist before the full form', async () => {
  const drop = (over: Record<string, unknown>) => mei.call('publish_delivery', { capability: CAP, form: 'compact', template: '只判断重叠。', required_checks: [], ...over })
  assert.deepEqual((await rejects(drop({}), 'PRECONDITION')).details!['missing'], [GATE])
  await rejects(drop({ form: 'context_only', template: undefined }), 'PRECONDITION')
  await rejects(drop({ form: 'full' }), 'PRECONDITION')
  await rejects(drop({ required_checks: [GATE], template: '```bash\nrm -rf x\n```' }), 'UNSUPPORTED_CONTENT')
  await rejects(drop({ capability: 'subtitle-check@2', required_checks: [GATE] }), 'PRECONDITION')
  await rejects(zhou.call('publish_delivery', { capability: CAP, form: 'full', template: '模板内容', required_checks: [GATE] }), 'FORBIDDEN')
  const context = await drop({ form: 'context_only', template: undefined, required_checks: [GATE] })
  assert.match(context.delivery, /^subtitle-check\.[0-9a-f]{8}@1$/, 'the reference, which reviewers see, does not say which form it is')
  const again = await drop({ template: '校验起止，再判断重叠。', required_checks: [GATE] })
  assert.equal(again.delivery, compact.delivery); assert.equal(again.created, false)
  // A check added by one form binds every later form of the same version.
  const extra = await mei.call('publish_delivery', { capability: CAP, form: 'full', template: '另一种完整写法。', required_checks: [GATE, '核对帧率'], delivery_id: 'subtitle-check.full-b' })
  assert.equal(extra.created, true)
  assert.deepEqual((await rejects(drop({ required_checks: [GATE], template: '新的精简写法。' }), 'PRECONDITION')).details!['missing'], ['核对帧率'])
  await w.sql(`ALTER TABLE delivery_versions DISABLE ROW LEVEL SECURITY`)          // undo, so that later tests keep their fixtures
  await w.sql(`DELETE FROM delivery_versions WHERE delivery_variant_id='subtitle-check.full-b'`)
  await w.sql(`ALTER TABLE delivery_versions ENABLE ROW LEVEL SECURITY`)
})

test('people who may use the capability can read a delivery form; others learn nothing, and its context and environments are fixed with it', async () => {
  const e = await environment({ model: 'reads' }), other = await environment({ model: 'reads-other' }), read = (s: Session, input: object = {}) => s.call('get_delivery', { delivery: full.delivery, ...input })
  const got = await read(zhou)
  assert.deepEqual([got.capability, got.form, got.required_checks, got.context_refs, got.env_ids, got.fits_environment, got.digest], [CAP, 'full', [GATE], [], [], true, full.digest])
  assert.match(got.template, /^先校验起止时间/); assert.ok(got.est_tokens > 0)
  const missing = await rejects(read(zhou, { delivery: 'subtitle-check.nothing@1' }), 'NOT_FOUND')
  const elsewhere = await rejects(read(guild), 'NOT_FOUND')
  assert.deepEqual([elsewhere.message, elsewhere.details], [missing.message, missing.details])

  const make = (over: Record<string, unknown> = {}) => mei.call('publish_delivery', { capability: CAP, form: 'full', template: '带上下文的完整写法。', required_checks: [GATE], delivery_id: 'subtitle-check.bound', context_refs: ['judgment@1', 'knowledge@1'], env_ids: [e.env_id], ...over })
  const bound = await make()
  assert.equal((await make()).created, false)
  assert.notEqual((await make({ context_refs: ['knowledge@1', 'judgment@1'] })).digest, bound.digest)
  assert.notEqual((await make({ env_ids: [other.env_id] })).digest, bound.digest)
  assert.notEqual((await make({ env_ids: undefined, context_refs: undefined })).digest, bound.digest)
  await rejects(make({ context_refs: ['nothing@1'] }), 'NOT_FOUND'); await rejects(make({ env_ids: ['env_nothing'] }), 'NOT_FOUND')
  // Members could never open a form that loads something nobody approved, unless it is approved together with the capability.
  assert.deepEqual((await rejects(make({ context_refs: ['skill@2'] }), 'PRECONDITION')).details, { not_approved: 'skill@2' })
  assert.deepEqual((await make({ capability: 'subtitle-check@2', context_refs: ['skill@2'], delivery_id: 'subtitle-check.next' })).context_refs, ['skill@2'])
  const here = await read(zhou, { delivery: bound.delivery, env_id: e.env_id })
  assert.deepEqual([here.context_refs, here.env_ids, here.fits_environment], [['judgment@1', 'knowledge@1'], [e.env_id], true])
  assert.deepEqual([(await read(zhou, { delivery: bound.delivery, env_id: other.env_id })).fits_environment, (await read(zhou, { delivery: bound.delivery })).fits_environment], [false, null])
  await rejects(mei.call('request_adaptation_eval', { plan: planOf([other], { deliveries: { M2: bound.delivery, M3: compact.delivery } }) }), 'PRECONDITION')

  // A failed form is not handed to members, its sibling still is, and maintainers can go on examining it.
  await review(`delivery:${bound.delivery}`, e, { verdict: 'fail', hard_failure: true, cases: [{ id: 'c1', result: 'fail', must_pass: true }] })
  await rejects(read(zhou, { delivery: bound.delivery, env_id: e.env_id }), 'NOT_FOUND')
  assert.equal((await read(zhou, { env_id: e.env_id })).form, 'full'); assert.equal((await read(ren, { delivery: bound.delivery })).template, '带上下文的完整写法。')
  // So is one that failed an ordinary independent review, or a run of the registered comparison, in that environment.
  const thin = await mei.call('publish_delivery', { capability: CAP, form: 'full', template: '另一份完整写法，先校验再判断。', required_checks: [GATE], delivery_id: 'subtitle-check.thin' })
  await read(zhou, { delivery: thin.delivery, env_id: e.env_id })
  await review(`delivery:${thin.delivery}`, e, { verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] })
  await rejects(read(zhou, { delivery: thin.delivery, env_id: e.env_id }), 'NOT_FOUND')
  await read(zhou, { delivery: compact.delivery, env_id: other.env_id })
  await run(await register([other]), other, 't1', 'M3', { passed: false, hard_failure: true })
  await rejects(read(zhou, { delivery: compact.delivery, env_id: other.env_id }), 'NOT_FOUND')
  await read(zhou, { env_id: other.env_id })
  // Context or a required part that this person may not read hides the form as well.
  const scope = async (to: string) => { await w.sql('ALTER TABLE asset_versions DISABLE TRIGGER freeze_body'); await w.sql(`UPDATE asset_versions SET scope=$1 WHERE org_id='studio' AND asset_id='knowledge'`, [to]); await w.sql('ALTER TABLE asset_versions ENABLE TRIGGER freeze_body') }
  await scope('restricted')
  const hidden = await rejects(read(zhou), 'NOT_FOUND')
  assert.deepEqual([hidden.message, hidden.details], [missing.message, missing.details])
  await scope('org')
  await w.sql(`ALTER TABLE reviews DISABLE TRIGGER USER; ALTER TABLE reviews DISABLE ROW LEVEL SECURITY; DELETE FROM reviews WHERE target_id IN ('subtitle-check.bound','subtitle-check.thin'); ALTER TABLE reviews ENABLE ROW LEVEL SECURITY; ALTER TABLE reviews ENABLE TRIGGER USER`)
  await w.sql(`DELETE FROM delivery_versions WHERE delivery_variant_id IN ('subtitle-check.bound','subtitle-check.thin','subtitle-check.next')`)                  // undo, so that later tests keep their fixtures
})

test('publishing a form belongs to the assigned maintainer or an owner; any maintainer may stop one', async () => {
  const e = await environment({ model: 'whose' }), form = { capability: CAP, form: 'full', template: '别人的写法。', required_checks: [GATE], delivery_id: 'subtitle-check.ren' }
  await rejects(ren.call('publish_delivery', form), 'FORBIDDEN')
  const say = (disposition: string) => ren.call('record_adaptation_decision', { capability: CAP, task_scope: TASK, env_id: e.env_id, disposition, reason: '复核时发现漏报' })
  for (const ordinary of ['keep', 'retest']) await rejects(say(ordinary), 'FORBIDDEN')
  assert.equal((await say('quarantine')).state, 'quarantined')
  assert.equal(await stateIn(e), 'quarantined')
})

test('a plan is refused when incomplete, unlimited, unisolated, without baseline, in an unknown environment, or when live evaluation is off', async () => {
  const e = await environment({ model: 'plans' }), unknown = await environment({ model: 'plans', client_version: undefined })
  const ask = (over: Record<string, unknown>, envs = [e]) => mei.call('request_adaptation_eval', { plan: planOf(envs, over) })
  const template = JSON.parse((await import('node:fs')).readFileSync(new URL('../../reference/acceptance/experiment-template.json', import.meta.url), 'utf8'))
  const blank = await rejects(mei.call('request_adaptation_eval', { plan: template }), 'INVALID')
  assert.ok((blank.details!['missing'] as string[]).includes('permission_ref'))
  for (const k of ['permission_ref', 'owner_ref', 'metric_definition', 'quality_margin', 'stop_rule', 'blind_review_protocol', 'sample_manifest_digest', 'randomization_rule', 'primary_comparison', 'hard_gate_refs']) await rejects(ask({ [k]: null }), 'INVALID')
  await rejects(ask({ stop_rule: '待补' }), 'INVALID')
  for (const k of ['max_calls', 'max_cost_minor', 'max_minutes']) {
    const budget = { max_calls: 10, max_cost_minor: 10, currency: 'CNY', max_minutes: 10, [k]: 0 }
    assert.deepEqual((await rejects(ask({ budget }), 'INVALID')).details!['zero'], [`budget.${k}`])
  }
  await rejects(ask({ live_enabled: false }), 'PRECONDITION')
  await rejects(ask({ org_id: 'guild' }), 'INVALID')
  const iso = { development_digest: sha256('development'), holdout_excluded_from_context: true, separate_sessions: true }
  await rejects(ask({ sample_isolation: { ...iso, holdout_excluded_from_context: false } }), 'PRECONDITION')
  await rejects(ask({ sample_isolation: { ...iso, separate_sessions: false } }), 'PRECONDITION')
  await rejects(ask({ sample_isolation: iso, sample_manifest_digest: iso.development_digest }), 'PRECONDITION')
  await rejects(ask({ arms: ['M0', 'M1', 'M3'] }), 'PRECONDITION')
  await rejects(ask({ deliveries: { M3: compact.delivery } }), 'PRECONDITION')
  await rejects(ask({ arms: ['M0', 'M1', 'W1'], primary_comparison: 'M1-M0' }), 'INVALID')
  await rejects(ask({ planned_units: 6 }), 'INVALID')
  await rejects(ask({}, [unknown]), 'PRECONDITION')
  await rejects(ask({}, [{ env_id: 'env_missing', fingerprint: '' }]), 'NOT_FOUND')
  await rejects(zhou.call('request_adaptation_eval', { plan: planOf([e]) }), 'FORBIDDEN')
  await rejects((await w.connect('mei', 'cursor', { singleOrg: 'studio' })).call('request_adaptation_eval', { plan: planOf([e]) }), 'UNTRUSTED_SESSION')
  assert.equal((await ask({ exploratory: true }, [unknown])).exploratory, true)

  const limits = { ...w.env.evalLimits }
  w.env.evalLimits.maxCalls = 0
  await rejects(ask({}), 'PRECONDITION')
  w.env.evalLimits.maxCalls = 210                                                    // one open plan already holds 200
  await rejects(ask({}), 'BUDGET')
  Object.assign(w.env.evalLimits, limits)

  const plan = planOf([e]), first = await mei.call('request_adaptation_eval', { plan }), second = await mei.call('request_adaptation_eval', { plan })
  assert.equal(second.plan_id, first.plan_id); assert.equal(second.created, false); assert.equal(first.planned_runs, 20)
})

test('[N15] concurrent requests take the budget once, and drift pauses new runs and keeps versions apart', async () => {
  const e = await environment({ model: 'n15' }), plan = await register([e], { budget: { max_calls: 3, max_cost_minor: 10_000, currency: 'CNY', max_minutes: 1000 } })
  const same = await Promise.allSettled(Array.from({ length: 6 }, () => mei.call('reserve_eval_run', slot(plan, e, 't1', 'M0'))))
  assert.equal(same.filter((r) => r.status === 'fulfilled').length, 1)
  assert.ok(same.every((r) => r.status === 'fulfilled' || r.reason.code === 'CONFLICT'))
  const replay = await Promise.all(Array.from({ length: 3 }, () => mei.call('reserve_eval_run', slot(plan, e, 't1', 'M1'), { idempotencyKey: 'same-request' })))
  assert.equal(new Set(replay.map((r) => r.run_id)).size, 1)
  const many = await Promise.allSettled(['t2', 't3', 't4', 't5'].flatMap((t) => ['M0', 'M1'].map((a) => mei.call('reserve_eval_run', slot(plan, e, t, a)))))
  assert.equal(many.filter((r) => r.status === 'fulfilled').length, 1)
  assert.ok(many.every((r) => r.status === 'fulfilled' || r.reason.code === 'BUDGET'))
  const [p] = await w.sql('SELECT * FROM eval_plans WHERE plan_id=$1', [plan])
  assert.equal(p.used_calls, 3); assert.equal(p.held_cost_minor, 600); assert.equal(p.status, 'stopped')

  // Money and time run out the same way.
  const tight = await register([e], { budget: { max_calls: 100, max_cost_minor: 500, currency: 'CNY', max_minutes: 45 } })
  const paid = await Promise.allSettled(['t1', 't2', 't3', 't4'].map((t) => mei.call('reserve_eval_run', slot(tight, e, t, 'M0'))))
  assert.equal(paid.filter((r) => r.status === 'fulfilled').length, 2)

  // The client updates itself halfway through.
  const steady = await register([e, await environment({ model: 'n15-other' })]), moved = await environment({ model: 'n15', client_version: '2.2.0' })
  await run(steady, e, 't1', 'M0'); await run(steady, e, 't1', 'M1')
  const drifted = await run(steady, e, 't1', 'M2', { env_fingerprint: moved.fingerprint })
  assert.equal(drifted.receipt.contaminated, 'env_drift'); assert.equal(drifted.receipt.set_aside.length, 3); assert.equal(drifted.receipt.rerun, 'new_plan_for_current_environment')
  await rejects(mei.call('reserve_eval_run', slot(steady, e, 't2', 'M0')), 'PRECONDITION')
  const s = await mei.call('eval_summary', { plan_id: steady }), here = s.environments.find((x: any) => x.env_id === e.env_id)
  assert.equal(here.arms[0].units, 0)
  assert.equal(here.contaminated.find((r: any) => r.reason === 'env_drift').observed_fingerprint, moved.fingerprint)
  assert.notEqual(moved.env_id, e.env_id)
})

test('[N14] an existing skill injected into an M0 session contaminates the run, and the whole matched set is set aside and retested', async () => {
  const e = await environment({ model: 'n14' }), plan = await register([e])
  for (const arm of ['M1', 'M2', 'M3']) assert.equal((await run(plan, e, 't1', arm)).receipt.contaminated, null)
  const clean = await run(plan, e, 't2', 'M0')
  const bad = await run(plan, e, 't1', 'M0', { injected_skills: ['skill@1'], quality: 99 })
  assert.equal(bad.receipt.contaminated, 'injected_skill'); assert.equal(bad.receipt.set_aside.length, 4); assert.equal(bad.receipt.rerun, 'whole_matched_set_with_next_attempt')
  let here = (await mei.call('eval_summary', { plan_id: plan })).environments[0]
  assert.deepEqual(here.contaminated.map((r: any) => r.arm).sort(), ['M0', 'M1', 'M2', 'M3'])
  assert.ok(here.contaminated.every((r: any) => r.task === 't1'))
  assert.equal(here.arms.find((a: any) => a.arm === 'M0').units, 1)
  assert.equal(here.deltas[0].paired_units, 0)

  await rejects(mei.call('reserve_eval_run', slot(plan, e, 't2', 'M0', { attempt: 2 })), 'CONFLICT')      // a good result cannot be rerun to pick a better one
  assert.equal(clean.receipt.contaminated, null)
  for (const arm of ['M0', 'M1', 'M2', 'M3']) assert.equal((await run(plan, e, 't1', arm, {}, { attempt: 2 })).receipt.contaminated, null)
  here = (await mei.call('eval_summary', { plan_id: plan })).environments[0]
  assert.equal(here.deltas[0].paired_units, 1); assert.equal(here.contaminated.length, 4)
  assert.equal((await w.sql('SELECT used_cost_minor FROM eval_plans WHERE plan_id=$1', [plan]))[0].used_cost_minor, 900)
})

test('a leaked answer spoils the matched set and needs fresh samples; mismatched inputs are not compared', async () => {
  const e = await environment({ model: 'leak' }), body = planOf([e]), plan = (await mei.call('request_adaptation_eval', { plan: body })).plan_id
  await run(plan, e, 't1', 'M1')
  assert.equal((await run(plan, e, 't1', 'M2', { answer_leak: true })).receipt.set_aside.length, 2)
  await rejects(mei.call('reserve_eval_run', slot(plan, e, 't1', 'M3')), 'PRECONDITION')
  await rejects(mei.call('request_adaptation_eval', { plan: { ...body, stop_rule: 'another rule' } }), 'PRECONDITION')
  await run(plan, e, 't2', 'M1')
  assert.equal((await run(plan, e, 't2', 'M2', { input_digest: sha256('other material') })).receipt.contaminated, 'input_mismatch')
  assert.equal((await run(plan, e, 't3', 'M2', { injected_skills: [compact.delivery] })).receipt.contaminated, 'injected_skill')
  assert.equal((await run(plan, e, 't4', 'M2', { injected_skills: [full.delivery] })).receipt.contaminated, null)
})

test('[N16] the same result counts once, and changed observations are refused', async () => {
  const e = await environment({ model: 'n16' }), plan = await register([e]), { run_id } = await mei.call('reserve_eval_run', slot(plan, e, 't1', 'M2')), body = report(run_id, e, 't1')
  const all = await Promise.all(Array.from({ length: 4 }, () => mei.call('record_eval_run', body)))
  assert.equal(all.filter((r) => !r.duplicate).length, 1); assert.equal(new Set(all.map((r) => r.receipt)).size, 1)
  for (const over of [{ observed: { false_positives: 3 } }, { quality: 81 }, { passed: false }, { cost_minor: null }, { env_fingerprint: sha256('x') }]) await rejects(mei.call('record_eval_run', { ...body, ...over }), 'CONFLICT')
  const [r] = await w.sql('SELECT quality, passed, observed FROM eval_runs WHERE run_id=$1', [run_id]), [p] = await w.sql('SELECT used_calls, used_cost_minor, held_cost_minor FROM eval_plans WHERE plan_id=$1', [plan])
  assert.deepEqual(r, { quality: 80, passed: true, observed: { false_positives: 0 } })
  assert.equal(p.used_calls, 1); assert.equal(Number(p.used_cost_minor), 100); assert.equal(Number(p.held_cost_minor), 0)
  await rejects(mei.call('record_eval_run', { ...body, run_id: 'run_missing' }), 'NOT_FOUND')
  await rejects(guild.call('record_eval_run', body), 'NOT_FOUND')
})

test('failed attempts keep their cost, and an unknown charge freezes its ceiling until it is reconciled', async () => {
  const e = await environment({ model: 'cost' }), plan = await register([e], { budget: { max_calls: 100, max_cost_minor: 450, currency: 'CNY', max_minutes: 1000 } })
  const failed = await run(plan, e, 't1', 'M2', { passed: null, quality: null, cost_minor: null })
  assert.equal(failed.receipt.state, 'cost_unknown'); assert.equal(failed.receipt.cost_held, true)
  await run(plan, e, 't1', 'M2', { cost_minor: 90 }, { attempt: 2 })
  await rejects(mei.call('reserve_eval_run', slot(plan, e, 't2', 'M2')), 'BUDGET')        // 90 spent + 200 frozen + 200 asked > 450
  let arm = (await mei.call('eval_summary', { plan_id: plan })).environments[0].arms[2]
  assert.equal(arm.cost_minor, null); assert.equal(arm.known_cost_minor, 90); assert.equal(arm.failed_attempts, 1); assert.equal(arm.no_result, 1)
  await rejects(zhou.call('reconcile_eval_cost', { run_id: failed.run_id, cost_minor: 40, evidence_ref: 'bill-1' }), 'FORBIDDEN')
  await rejects(mei.call('reconcile_eval_cost', { run_id: failed.run_id, cost_minor: 40, evidence_ref: '待补' }), 'INVALID')
  await mei.call('reconcile_eval_cost', { run_id: failed.run_id, cost_minor: 40, evidence_ref: 'bill-1' })
  assert.equal((await mei.call('reconcile_eval_cost', { run_id: failed.run_id, cost_minor: 40, evidence_ref: 'bill-1' })).duplicate, true)
  await rejects(mei.call('reconcile_eval_cost', { run_id: failed.run_id, cost_minor: 41, evidence_ref: 'bill-2' }), 'CONFLICT')
  await mei.call('reserve_eval_run', slot(plan, e, 't2', 'M2'))
  arm = (await mei.call('eval_summary', { plan_id: plan })).environments[0].arms[2]
  assert.equal(arm.cost_minor, 130); assert.equal(arm.recorded_attempts, 2)
  await rejects(mei.call('record_eval_run', { ...report(failed.run_id, e, 't1'), hard_failure: true }), 'INVALID')
})

test('environments that differ in several parts are described only as a combination', async () => {
  const a = await environment({ model: 'combo' }), b = await environment({ model: 'combo-2', client: 'codex', client_version: '9' }), c = await environment({ model: 'combo-2' })
  const s = await mei.call('eval_summary', { plan_id: await register([a, b, c]) }), pair = (x: Env, y: Env) => s.between_environments.find((d: any) => [d.from, d.to].includes(x.env_id) && [d.from, d.to].includes(y.env_id))
  assert.equal(pair(a, b).reading, 'combination_only'); assert.deepEqual(pair(a, b).changed, ['model', 'client'])
  assert.equal(pair(a, c).reading, 'single_change')
  await rejects(zhou.call('eval_summary', { plan_id: s.plan_id }), 'FORBIDDEN')
  await rejects(guild.call('eval_summary', { plan_id: s.plan_id }), 'NOT_FOUND')
})

test('[N17] a compact form with a good mean but a critical regression stops being recommended', async () => {
  const e = await environment({ model: 'n17' }), plan = await register([e])
  await review(`capability:${CAP}`, e); await review(`delivery:${compact.delivery}`, e)
  await promote(e, { delivery: compact.delivery })
  await runAll(plan, e, (arm, task) => (arm === 'M3' ? task === 't3' ? { quality: 70, passed: false, hard_failure: true, cost_minor: 40 } : { quality: 99, cost_minor: 40 } : useful(arm)))
  const m3 = (await mei.call('eval_summary', { plan_id: plan })).environments[0].deltas.find((d: any) => d.comparison === 'M3-M2')
  assert.ok(m3.quality.mean > 5); assert.deepEqual(m3.regressions, ['t3'])
  const d = await decision(e, 'simplify', plan)
  assert.equal(d.verdict, 'BLOCK'); assert.equal(d.disposition, 'retest'); assert.equal(d.requested, 'simplify'); assert.ok(d.downgraded_because.includes('key_regression'))
  const [p] = (await pointers()).filter((x) => x.env_id === e.env_id)
  assert.equal(p.status, 'suspended'); assert.equal(`${p.delivery_variant_id}@1`, compact.delivery)
  const seen = await zhou.call('get_capability', { capability_id: 'subtitle-check', revision: 1, task_kind: TASK, language: 'zh', market: 'demo', env_id: e.env_id })
  assert.notEqual(seen.items[0]?.recommendation.recommended, true)
  const back = await rejects(mei.call('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id: e.env_id, action: 'promote', to_revision: 1, delivery: compact.delivery, expected_generation: p.generation, reason: '均值更好' }), 'NOT_READY')
  assert.ok((back.details!['reasons'] as { code: string }[]).some((r) => r.code === 'critical_issue'))
  assert.equal((await decision(e, 'simplify', plan)).disposition, 'retest')                         // asking again changes nothing
  assert.equal((await w.sql(`SELECT occurrences FROM issues WHERE target_type='delivery' AND env_id=$1`, [e.env_id]))[0].occurrences, 1)
})

test('[N18] a small sample without a difference only yields a retest, and no other environment moves', async () => {
  const e = await environment({ model: 'n18' }), other = await environment({ model: 'n18-other' }), tasks = ['t1', 't2', 't3']
  for (const x of [e, other]) { await review(`capability:${CAP}`, x); await promote(x) }
  const plan = await register([e], { tasks, planned_units: 3, repeats: 2, primary_comparison: 'M2-M1' })
  await runAll(plan, e, () => ({ quality: 80 }), tasks, 2)
  const before = await pointers(), states = () => w.sql(`SELECT * FROM adaptation_state WHERE env_id<>'*' AND env_id<>$1 ORDER BY 1,2,3,4,5`, [e.env_id]), untouched = await states()
  const everywhere = await decision('*', 'retire', plan)
  assert.equal(everywhere.disposition, 'retest'); assert.equal(everywhere.requested, 'retire'); assert.ok(everywhere.downgraded_because.includes('single_environment_only'))
  const here = await decision(e, 'retire', plan)
  assert.equal(here.disposition, 'retest'); assert.ok(here.downgraded_because.includes('too_few_units'))
  assert.deepEqual(await pointers(), before); assert.deepEqual(await states(), untouched)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM adaptation_decisions WHERE plan_id=$1 AND disposition='retire'`, [plan]))[0].n, 0)
  assert.deepEqual((await w.sql(`SELECT env_id, disposition FROM adaptation_decisions WHERE plan_id=$1`, [plan])).sort((a, b) => (a.env_id < b.env_id ? -1 : 1)), [{ env_id: '*', disposition: 'retest' }, { env_id: e.env_id, disposition: 'retest' }], 'the advice to retest is what is on record')
  // The untested neighbour cannot borrow this plan either.
  assert.ok((await decision(other, 'retire', plan)).downgraded_because.includes('environment_not_tested'))
})

test('[N19] a recorded decision alone changes neither the default pointer nor who can see what', async () => {
  const e = await environment({ model: 'n19' }), plan = await register([e], { primary_comparison: 'M2-M1' })
  await runAll(plan, e, useful); await review(`capability:${CAP}`, e)
  const picture = async () => ({
    pointers: await pointers(), events: await w.sql('SELECT * FROM default_events ORDER BY org_id,id'), grants: await w.sql('SELECT * FROM grants ORDER BY grant_id'),
    versions: await w.sql('SELECT asset_id,revision,status,scope FROM asset_versions ORDER BY org_id,asset_id,revision'), capabilities: await w.sql('SELECT capability_id,revision,status FROM capability_versions ORDER BY 1,2'),
    member: (await zhou.call('get_capability', { task_kind: TASK, language: 'zh', market: 'demo', env_id: e.env_id })).items.map((i: any) => [i.revision, i.recommendation.recommended]),
  })
  const before = await picture()
  const kept = await decision(e, 'keep', plan)
  assert.equal(kept.disposition, 'keep', JSON.stringify(kept.downgraded_because)); assert.equal(kept.default_changed, false)
  assert.equal(await stateIn(e), 'verified')
  assert.deepEqual(await picture(), before)
  // Asking for the switch without the person's approval does not switch either.
  const asked = await mei.call('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id: e.env_id, action: 'promote', to_revision: 1, expected_generation: 0, reason: '评测支持保留' })
  assert.equal(asked.status, 'confirmation_required')
  await rejects(mei.call('set_default', {}, { intentId: asked.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.deepEqual(await picture(), before)
  // The same holds for every other disposition, and once there is a default to move.
  await promote(e)
  const { member: _, ...standing } = await picture(), found = async () => (await zhou.call('search_assets', { limit: 50 })).items.map((x: any) => x.ref), sees = await found()
  for (const want of ['simplify', 'rebuild', 'retire', 'retest', 'keep']) {
    assert.equal((await decision(e, want, plan)).default_changed, false, want)
    const { member: _m, ...now } = await picture(); assert.deepEqual(now, standing, want); assert.deepEqual(await found(), sees, want)
  }
  assert.equal(standing.pointers.find((p: any) => p.env_id === e.env_id)!.status, 'active')
  await rejects(zhou.call('record_adaptation_decision', { capability: CAP, task_scope: TASK, env_id: e.env_id, disposition: 'keep', reason: '成员自行决定' }), 'FORBIDDEN')
})

test('good evidence supports simplify or retire in one environment only; incomplete, unreviewed or disputed evidence does not', async () => {
  const e = await environment({ model: 'decide' }), other = await environment({ model: 'decide-2' }), plan = await register([e, other], { repeats: 2 })
  await run(plan, e, 't1', 'M2')
  assert.ok((await decision(e, 'simplify', plan)).downgraded_because.includes('incomplete'))
  const complete = await register([e], { repeats: 2 })
  await runAll(complete, e, (arm) => useful(arm), undefined, 2)
  assert.deepEqual((await decision(e, 'simplify', complete)).downgraded_because, ['no_independent_review'])
  assert.deepEqual((await decision(e, 'retire', complete)).downgraded_because.sort(), ['quality_loss_not_ruled_out'])
  const r = await review(`capability:${CAP}`, e)
  assert.equal(r.independent, true)
  assert.equal((await decision(e, 'simplify', complete)).disposition, 'simplify')
  // A second qualified person disagrees about the same sample.
  await w.join('wu', 'studio', ['member', 'maintainer'])
  await review(`capability:${CAP}`, e, { verdict: 'fail', reasons: '同一批样本里有漏报。' }, await w.session('wu', 'codex', 'studio'))
  const disputed = await decision(e, 'simplify', complete)
  assert.equal(disputed.disposition, 'retest'); assert.ok(disputed.downgraded_because.includes('review_conflict'))

  const flat = await environment({ model: 'decide-flat' }), even = await register([flat], { repeats: 2, primary_comparison: 'M2-M1' })
  await runAll(even, flat, () => ({ quality: 80 }), undefined, 2)
  const retired = await decision(flat, 'retire', even)
  assert.equal(retired.disposition, 'retire', JSON.stringify(retired.downgraded_because)); assert.equal(await stateIn(flat), 'retired')
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM adaptation_state WHERE state='retired'`))[0].n, 1)
  const rebuilt = await decision(flat, 'rebuild', even)
  assert.equal(rebuilt.disposition, 'rebuild'); assert.equal(rebuilt.state, 'retest')                 // a new form has to be tested before anything else
  assert.ok((await decision(e, 'rebuild', complete)).downgraded_because.includes('current_form_still_works'))
})

test('a clean hard failure on file confirms a member\'s critical report, a contaminated one does not', async () => {
  const e = await environment({ model: 'proof' }), plan = await register([e]), hard = { passed: false, hard_failure: true, quality: 10 }
  await review(`capability:${CAP}`, e); await promote(e)
  const spoiled = await run(plan, e, 't1', 'M2', { ...hard, injected_skills: [compact.delivery] }), clean = await run(plan, e, 't2', 'M2', hard)
  const tell = (run_id: string) => zhou.call('record_learning_event', { source: 'companion', event_id: `proof-${run_id}`, target: `capability:${CAP}`, env_id: e.env_id, issue_type: 'missed_overlap', severity: 'critical', attempt_alias: run_id, evidence: { run_id } })
  assert.equal((await tell(spoiled.run_id)).quarantined, false); assert.equal((await tell(clean.run_id)).quarantined, true)
  assert.equal((await pointers()).find((d) => d.env_id === e.env_id).status, 'suspended')
})

test('running out of budget halfway never supports a change', async () => {
  const e = await environment({ model: 'halfway' }), plan = await register([e], { budget: { max_calls: 2, max_cost_minor: 10_000, currency: 'CNY', max_minutes: 1000 } })
  await run(plan, e, 't1', 'M2'); await run(plan, e, 't1', 'M3')
  const d = await decision(e, 'simplify', plan)
  assert.equal(d.disposition, 'retest'); assert.ok(d.downgraded_because.includes('budget_stopped'))
})

test('quarantine works at once, only in its environment, even while writes are paused, and only a new review lifts it', async () => {
  const e = await environment({ model: 'quar' }), other = await environment({ model: 'quar-2' }), plan = await register([e], { primary_comparison: 'M2-M1' })
  for (const x of [e, other]) { await review(`capability:${CAP}`, x); await promote(x) }
  await runAll(plan, e, useful)
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  await rejects(decision(e, 'keep', plan), 'UNAVAILABLE')
  const q = await decision(e, 'quarantine')
  await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  assert.equal(q.defaults_suspended, 1)
  const status = async (x: Env) => (await pointers()).find((d) => d.env_id === x.env_id)
  assert.equal((await status(e)).status, 'suspended'); assert.equal((await status(e)).capability_revision, 1); assert.equal((await status(other)).status, 'active')
  const early = await decision(e, 'keep', plan)
  assert.ok(early.downgraded_because.includes('quarantine_needs_new_review')); assert.equal(await stateIn(e), 'quarantined')
  await review(`capability:${CAP}`, e, { sample_digest: sha256('after quarantine') })
  assert.equal((await decision(e, 'keep', plan)).disposition, 'keep')
  assert.equal((await status(e)).status, 'suspended')                                                 // recommending again still takes set_default
  assert.equal((await decision(e, 'retest')).state, 'retest')
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run(`UPDATE adaptation_decisions SET disposition='keep'`)), /permission denied/)
})

test('a run without a result says why, counted by reason; a run with a result cannot', async () => {
  const e = await environment({ model: 'why-none' }), plan = await register([e]), none = { passed: null, quality: null }
  const { run_id } = await mei.call('reserve_eval_run', slot(plan, e, 't1', 'M2'))
  await rejects(mei.call('record_eval_run', report(run_id, e, 't1', { no_result_reason: 'timeout' })), 'INVALID')
  await rejects(mei.call('record_eval_run', report(run_id, e, 't1', { ...none, no_result_reason: 'bored' })), 'INVALID')
  const said = report(run_id, e, 't1', { ...none, no_result_reason: 'timeout' })
  await mei.call('record_eval_run', said); assert.equal((await mei.call('record_eval_run', said)).duplicate, true)
  await rejects(mei.call('record_eval_run', { ...said, no_result_reason: 'refused' }), 'CONFLICT')
  await run(plan, e, 't2', 'M2', { ...none, no_result_reason: 'refused' }); await run(plan, e, 't3', 'M2', { ...none, no_result_reason: 'missing_credential' }); await run(plan, e, 't4', 'M2', { ...none, no_result_reason: 'env_unknown' }); await run(plan, e, 't5', 'M2', none)
  const arms = (await mei.call('eval_summary', { plan_id: plan })).environments[0].arms
  assert.deepEqual([arms[2].no_result, arms[2].no_result_reasons], [5, { timeout: 1, refused: 1, missing_credential: 1, env_unknown: 1, not_stated: 1 }])
  await assert.rejects(w.sql(`UPDATE eval_runs SET no_result_reason='timeout' WHERE passed`), /check/)
})

test('inheritance: the capabilities that hold in a new environment over all that were listed, untested ones included', async () => {
  const e = await environment({ model: 'inherit' }), elsewhere = await environment({ model: 'inherit-other' }), blank = 'capability:subtitle-check@2'
  const trial = { experiment_id: 'inherit', purpose: 'inheritance', arms: ['target'], rule_version: 'rules@1', observe_from: '2026-12-24T00:00:00Z', observe_until: '2099-01-01T00:00:00Z', synthetic: true, plan: {}, targets: { env_id: e.env_id, capabilities: [`capability:${CAP}`, blank] } }
  const { targets, ...bare } = trial
  await rejects(mei.call('register_experiment', bare), 'INVALID'); await rejects(mei.call('register_experiment', { ...trial, purpose: 'reuse' }), 'INVALID')
  await rejects(mei.call('register_experiment', { ...trial, targets: { ...targets, env_id: 'env_none' } }), 'NOT_FOUND'); await rejects(mei.call('register_experiment', { ...trial, targets: { ...targets, capabilities: ['capability:never@1'] } }), 'NOT_FOUND')
  await mei.call('register_experiment', trial)
  await rejects(mei.call('register_experiment', { ...trial, targets: { ...targets, capabilities: [`capability:${CAP}`] } }), 'CONFLICT')      // the list cannot shrink later
  await rejects(mei.call('register_opportunity', { experiment_id: 'inherit', opportunity_id: '1', arm: 'target', user: 'zhou', sample_alias: 's', task_class: 't', deadline: '2027-01-01T00:00:00Z' }), 'INVALID')
  await rejects(mei.call('pilot_summary', { experiment_id: 'inherit' }), 'PRECONDITION')
  const read = async (id = 'inherit') => { const m = await mei.call('learning_metrics', { experiment_id: id }); return [m.passed, m.total, m.rate, m.failed, m.untested] }
  await review(`capability:${CAP}`, elsewhere)
  assert.deepEqual(await read(), [0, 2, 0, [], [`capability:${CAP}`, blank]], 'a pass somewhere else says nothing here')
  await review(`capability:${CAP}`, e)
  assert.deepEqual(await read(), [1, 2, 0.5, [], [blank]])
  const { uncertainty } = await mei.call('learning_metrics', { experiment_id: 'inherit' })
  assert.equal(uncertainty.units, 2); assert.ok(uncertainty.low < 0.5 && uncertainty.high > 0.5)
  await mei.call('register_experiment', { ...trial, experiment_id: 'inherit-later', observe_from: '2098-01-01T00:00:00Z' })
  assert.deepEqual((await read('inherit-later')).slice(0, 2), [0, 2], 'a review from before the window is not a new one')
  await review(blank, e, { verdict: 'fail', reasons: '有误报' })
  assert.deepEqual(await read(), [1, 2, 0.5, [blank], []])
})

test('an evaluation is measured only by judgments its planner may use for this work, and proves nothing once one of them is withdrawn', async () => {
  const e = await environment({ model: 'gates' }), ask = (over: Record<string, unknown>) => mei.call('request_adaptation_eval', { plan: planOf([e], over) }), plans = () => w.sql('SELECT count(*)::int AS n FROM eval_plans')
  for (const [org, id, scope, applies] of [['guild', 'guild-gate', 'org', '{}'], ['studio', 'hidden-gate', 'restricted', '{}'], ['studio', 'en-gate', 'org', '{"languages":["en"]}'], ['studio', 'aged-gate', 'org', '{}'], ['studio', 'my-gate', 'org', '{"languages":["zh"],"task_kinds":["subtitle_check"]}']] as const) {
    await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ($1,$2,'judgment','user_lin')`, [org, id])
    await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at,revalidate_at) VALUES ($1,$2,1,'judgment','SECRET-TITLE','user_lin','lin',$3,'r',$1||'-internal-demo','{}','d',$4,'verified',now(),$5)`, [org, id, scope, applies, id === 'aged-gate' ? '2026-12-24T07:00:00Z' : null])
  }
  const before = await plans()
  for (const [ref, code] of [['guild-gate@1', 'NOT_FOUND'], ['hidden-gate@1', 'NOT_FOUND'], ['aged-gate@1', 'PRECONDITION'], ['en-gate@1', 'PRECONDITION'], ['skill@1', 'INVALID'], ['judgment', 'INVALID']] as const) {
    const { message, details } = await rejects(ask({ hard_gate_refs: ['judgment@1', ref] }), code); assert.doesNotMatch(JSON.stringify([message, details]), /SECRET-TITLE/)
  }
  assert.deepEqual(await plans(), before)
  const plan = await register([e], { repeats: 2, hard_gate_refs: ['judgment@1', 'my-gate@1'] }); await runAll(plan, e, useful, undefined, 2); await review(`capability:${CAP}`, e)
  assert.equal((await decision(e, 'simplify', plan)).disposition, 'simplify')
  const receipts = () => w.sql('SELECT count(*)::int AS n FROM eval_runs WHERE plan_id=$1', [plan]), kept = await receipts()
  await mei.confirmed('suspend_version', { ref: 'my-gate@1', reason: 'wrong_content' })
  const d = await decision(e, 'simplify', plan); assert.equal(d.disposition, 'retest'); assert.deepEqual(d.downgraded_because, ['rubric_unfit']); assert.deepEqual(await receipts(), kept, 'the runs stay on record')
})

test('a plan registered before its gates were checked keeps what it was registered with, and is still the same plan', async () => {
  const e = await environment({ model: 'older-plan' }), doc = planOf([e]), named = { ...doc, hard_gate_refs: ['no-missed-overlap'] }, { plan_id: plan } = await mei.call('request_adaptation_eval', { plan: doc })
  // As the version before wrote it: the name of a gate, which nothing asked about then.
  const { live_enabled: _l, plan_id: _p, org_id: _o, ...stored } = named; await w.sql('UPDATE eval_plans SET doc=$2, digest=$3, rubric_ref=$4 WHERE plan_id=$1', [plan, stored, digestOf(stored), 'no-missed-overlap'])
  await runAll(plan, e, useful); await review(`capability:${CAP}`, e)
  const again = await mei.call('request_adaptation_eval', { plan: named }); assert.deepEqual([again.plan_id, again.created], [plan, false])
  const d = await decision(e, 'simplify', plan); assert.deepEqual([d.disposition, d.downgraded_because ?? []], ['simplify', []])
  await rejects(mei.call('request_adaptation_eval', { plan: { ...named, stop_rule: 'another plan' } }), 'INVALID')
})
