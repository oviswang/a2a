/** What trials and evaluations count: one set of runs at a time, no silence as a pass, the order things really happened in. Made-up content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { sha256 } from '#core/util.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { EXPERIMENT, register, workTrial, world } from './business.kit.ts'

type Obj = Record<string, any>
const STEP = 600_000, SKILL = 'asset:skill@1'
async function studio() {
  const w = await world(); w.env.evalLimits.maxCalls = 100_000; w.env.evalLimits.maxCostMinor = 100_000_000
  return { w, mei: await w.session('mei', 'claude_code', 'studio'), zhou: await w.session('zhou', 'codex', 'studio') }
}

// ---- runs of an evaluation ----
async function evaluation(w: World, mei: Session, name: string) {
  const { env_id, fingerprint } = await mei.call('report_model_version', { provider: 'demo', model: name, model_revision: '1', client: 'codex', client_version: '1', tools_digest: sha256('t'), config_digest: sha256('c'), confidence: 'reported' })
  const { plan_id } = await mei.call('request_adaptation_eval', { plan: {
    live_enabled: true, permission_ref: 'permit-1', owner_ref: 'mei', experiment: 'W', arms: ['W0', 'W1', 'W2'], environment_refs: [env_id], sample_manifest_digest: sha256(`holdout-${name}`), independent_unit: 'work', planned_units: 2, repeats: 1, randomization_rule: 'shuffle',
    primary_comparison: 'W2-W1', metric_definition: 'share of works delivered', minimum_benefit: { quality: 5, relative_saving: 0.1 }, quality_margin: 2, hard_gate_refs: ['judgment@1'], blind_review_protocol: 'arms hidden', reviewer_aliases: ['mei'], stop_rule: 'stop at the limit',
    budget: { max_calls: 100, max_cost_minor: 100_000, currency: 'CNY', max_minutes: 5000 }, window_utc: { from: '2026-12-24T00:00:00Z', to: '2027-01-24T00:00:00Z' }, tasks: ['t1', 't2'], sample_isolation: { development_digest: sha256('dev'), holdout_excluded_from_context: true, separate_sessions: true } } })
  const reserve = async (arm: string, attempt = 1): Promise<string> => (await mei.call('reserve_eval_run', { plan_id, env_id, task: 't1', arm, repeat: 1, attempt, max_cost_minor: 200, max_minutes: 20 })).run_id
  const report = (run_id: string, over: Obj = {}): Promise<Obj> => mei.call('record_eval_run', { run_id, env_fingerprint: fingerprint, input_digest: sha256('input'), passed: true, hard_failure: false, quality: 80, minutes: 10, cost_minor: 100, observed: {}, injected_skills: [], ...over })
  const summary = async (): Promise<Obj> => (await mei.call('eval_summary', { plan_id })).environments[0]
  return { env_id, plan_id, reserve, report, summary }
}
const SPOILED = { injected_skills: ['skill@1'], quality: 99 }

test('[N14] when the spoiled run comes first, the receipt names just what has to run again, and what is compared was all begun after it', async () => {
  const { w, mei } = await studio(), { reserve, report, summary } = await evaluation(w, mei, 'first')
  const bad = await report(await reserve('W0'), SPOILED); assert.deepEqual([bad['set_aside'].length, bad['repeat']], [1, [{ arm: 'W0', attempt: 2 }]])
  for (const arm of ['W1', 'W2']) assert.equal((await report(await reserve(arm), { quality: 50 }))['contaminated'], null)
  assert.equal((await summary())['deltas'].find((d: Obj) => d['comparison'] === 'W1-W0').paired_units, 0)
  for (const { arm, attempt } of bad['repeat']) assert.equal((await report(await reserve(arm, attempt)))['contaminated'], null)
  const s = await summary(); assert.deepEqual([s['deltas'].map((d: Obj) => d['paired_units']), s['contaminated'].length], [[1, 1], 1])
  await rejects(reserve('W1', 2), 'CONFLICT')                       // a good result of this set is not run again to pick a better one
  // Spoiled once more: everything begun since the last time goes, and every arm has its own next number.
  const again = await evaluation(w, mei, 'twice'); await again.report(await again.reserve('W0'), SPOILED); const w1 = await again.reserve('W1'), next = await again.report(await again.reserve('W0', 2), SPOILED)
  assert.deepEqual(next['repeat'], [{ arm: 'W0', attempt: 3 }, { arm: 'W1', attempt: 2 }]); assert.equal((await again.report(w1))['contaminated'], 'matched_run')
})

test('[N14] runs that were all reserved before belong to the spoiled set, whichever is reported first', async () => {
  const { w, mei } = await studio(), { reserve, report, summary } = await evaluation(w, mei, 'reserved'), ids: Obj = {}
  for (const arm of ['W0', 'W1', 'W2']) ids[arm] = await reserve(arm)
  const bad = await report(ids['W0'], SPOILED); assert.deepEqual(bad['repeat'].map((r: Obj) => [r['arm'], r['attempt']]), [['W0', 2], ['W1', 2], ['W2', 2]])
  for (const arm of ['W1', 'W2']) assert.equal((await report(ids[arm], { quality: 10 }))['contaminated'], 'matched_run')
  for (const { arm, attempt } of bad['repeat']) await report(await reserve(arm, attempt), { quality: 80 })
  const s = await summary(); assert.deepEqual([s['deltas'].map((d: Obj) => [d['paired_units'], d['quality'].mean]), s['contaminated'].length], [[[1, 0], [1, 0]], 3])
})

test('who verified an environment, when and by what evidence stands beside the results measured in it', async () => {
  const { w, mei } = await studio(), { env_id, summary } = await evaluation(w, mei, 'seen'), evidence = { method: '客户端关于页面截图核对', evidence_ref: 'demo-check-7' }
  assert.equal((await summary())['verified'], null); await mei.confirmed('verify_environment', { env_id, evidence })
  assert.deepEqual((await summary())['verified'], { by: 'mei', at: w.clock.toISOString(), evidence })
})

test('where evaluations are switched off, a trial that needs one is refused for that at once, before anything is asked for', async () => {
  const { w, mei } = await studio(), { plan_id, ...bare } = await workTrial(mei); w.env.evalLimits.maxCalls = 0
  const OFF = '当前服务没有开启真实评测。'
  for (const [tool, input] of [['register_experiment', bare], ['register_experiment', { ...bare, plan: {} }], ['request_adaptation_eval', { plan: { experiment: 'W' } }]] as const) assert.equal((await rejects(mei.call(tool, input), 'PRECONDITION')).message, OFF)
  assert.equal((await mei.call('register_experiment', { ...bare, plan_id })).status, 'registered', 'a plan made while they were on still holds')
  assert.equal((await mei.call('register_experiment', { ...bare, experiment_id: 'practice', synthetic: true })).status, 'registered'); assert.equal((await mei.call('register_experiment', { ...EXPERIMENT, experiment_id: 'usual' })).status, 'registered')
})

// ---- trials ----
const passed = (s: Session, id: string, at: Date, experiment_id = 'exp') => s.call('record_result', { experiment_id, opportunity_id: id, outcome: 'passed', author_help: false, method_used: SKILL, completed_at: at.toISOString() })

test('[N27] an ability is taken over only when every registered task of it passed; one that nobody reports leaves it untested', async () => {
  const { w, mei, zhou } = await studio(), two = (id: string) => ({ arm: 'exit', method: `asset:${id}@1` })
  await mei.call('register_experiment', { ...EXPERIMENT, purpose: 'handoff', arms: ['exit'] })
  for (const id of ['knowledge', 'skill', 'workflow', 'judgment']) for (const n of [1, 2]) await register(mei, `${id}-${n}`, two(id))
  const pass = (id: string, method: string) => mei.call('record_result', { experiment_id: 'exp', opportunity_id: id, outcome: 'passed', author_help: false, method_used: `asset:${method}@1`, completed_at: w.clock.toISOString() }), rate = async () => { const m = await mei.call('learning_metrics', { experiment_id: 'exp' }); return [m.passed, m.total, m.failed, m.untested] }
  for (const id of ['knowledge', 'skill', 'workflow']) await pass(`${id}-1`, id)
  assert.deepEqual(await rate(), [0, 4, [], ['asset:judgment@1', 'asset:knowledge@1', 'asset:skill@1', 'asset:workflow@1']])
  await pass('knowledge-2', 'knowledge'); await zhou.call('record_result', { experiment_id: 'exp', opportunity_id: 'skill-2', outcome: 'refused', author_help: false }); await mei.call('record_result', { experiment_id: 'exp', opportunity_id: 'workflow-2', outcome: 'failed', author_help: false })
  assert.deepEqual(await rate(), [1, 4, ['asset:workflow@1'], ['asset:judgment@1', 'asset:skill@1']], 'one pass and one failure is a failure')
})

test('[N26] a later training marks the old-way tasks already registered, and a task that is finished is not touched', async () => {
  const { w, mei } = await studio(); await mei.call('register_experiment', await workTrial(mei)); const flags = async () => Object.fromEntries((await w.sql('SELECT experiment_id, opportunity_id, contaminated FROM opportunities')).map((o: Obj) => [`${o['experiment_id']}/${o['opportunity_id']}`, o['contaminated']]))
  await register(mei, 'before', { arm: 'W1', deadline: '2026-12-26T00:00:00Z' }); await register(mei, 'after', { arm: 'W1', deadline: '2026-12-28T00:00:00Z' }); await register(mei, 'layout', { arm: 'W1', task_class: 'layout' })
  await register(mei, 'new', { arm: 'W2', deadline: '2026-12-27T00:00:00Z' })
  assert.deepEqual(await flags(), { 'exp/before': null, 'exp/after': 'worked_in_new_arm_first', 'exp/layout': null, 'exp/new': null })
  // The training stands in another trial and is registered last.
  await mei.call('register_experiment', { ...await workTrial(mei, { experiment_id: 'second' }, { metric_definition: 'share of works delivered, second trial' }), experiment_id: 'second' })
  const old = { experiment_id: 'second', arm: 'W1', task_class: 'layout' }; await register(mei, 'done', { ...old, deadline: '2026-12-29T00:00:00Z' }); await register(mei, 'open', { ...old, deadline: '2026-12-29T00:00:00Z' }); await passed(mei, 'done', w.clock, 'second')
  await register(mei, 'training', { arm: 'W2', task_class: 'layout', deadline: '2026-12-27T00:00:00Z' })
  const now = await flags(); assert.deepEqual([now['second/done'], now['second/open'], now['exp/layout']], [null, 'worked_in_new_arm_first', 'worked_in_new_arm_first'])
})

test('[N26] the order in which tasks were really finished counts, whatever was planned and in whichever trial', async () => {
  const { w, mei } = await studio(); await mei.call('register_experiment', await workTrial(mei)); await mei.call('register_experiment', { ...await workTrial(mei, { experiment_id: 'second' }, { metric_definition: 'share of works delivered, second trial' }), experiment_id: 'second' }); await w.join('nan', 'studio')
  // Planned: the old way first. For zhou it came last, for nan it did not.
  for (const [user, task_class] of [['zhou', 'subtitle_check'], ['nan', 'subtitle_check'], ['zhou', 'dubbing']] as const) { const who = `${user}-${task_class.slice(0, 3)}`; await register(mei, `old-${who}`, { user, task_class, arm: 'W1', deadline: '2026-12-26T00:00:00Z' }); await register(mei, `new-${who}`, { user, task_class, experiment_id: 'second', arm: 'W2', deadline: '2026-12-28T00:00:00Z' }) }
  const flag = async (id: string) => (await w.sql('SELECT contaminated FROM opportunities WHERE opportunity_id=$1', [id]))[0].contaminated, start = +w.clock, at = (n: number) => new Date(start + n * STEP)
  assert.deepEqual([await flag('old-zhou-sub'), await flag('old-nan-sub'), await flag('old-zhou-dub')], [null, null, null]); w.advance(60)
  await passed(mei, 'new-zhou-sub', at(1), 'second'); await passed(mei, 'old-zhou-sub', at(2)); await passed(mei, 'old-nan-sub', at(3)); await passed(mei, 'new-nan-sub', at(4), 'second')
  assert.deepEqual([await flag('old-zhou-sub'), await flag('old-nan-sub'), await flag('old-zhou-dub')], ['worked_in_new_arm_first', null, null])
  // Reported the other way round it is the same.
  await passed(mei, 'old-zhou-dub', at(6)); assert.equal(await flag('old-zhou-dub'), null); await passed(mei, 'new-zhou-dub', at(5), 'second'); assert.equal(await flag('old-zhou-dub'), 'worked_in_new_arm_first')
  assert.equal((await mei.call('pilot_summary', { experiment_id: 'exp', arm: 'W1' })).arms[0].contamination.flagged, 2)
})
