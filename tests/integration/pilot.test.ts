import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { rejects, type Session, type World } from '../harness.ts'
import { accept, share, submit } from './assets-fixtures.ts'
import { complete, connect, deliver, delivery, EXPERIMENT, PLAN, register, use, workTrial, world } from './business.kit.ts'

const reference = (p: string) => fileURLToPath(new URL(`../../reference/${p}`, import.meta.url))
const result = (s: Session, id: string, outcome = 'passed', extra: object = {}, w?: World) =>
  s.call('record_result', { experiment_id: 'exp', opportunity_id: id, outcome, author_help: false, ...(w ? { completed_at: w.clock.toISOString() } : {}), ...extra })
const arm = async (s: Session, name = 'agent', id = 'exp') => (await s.call('pilot_summary', { experiment_id: id, arm: name })).arms[0]
async function studio() {
  const w = await world()
  const [mei, zhou, lin] = [await w.session('mei', 'claude_code', 'studio'), await w.session('zhou', 'codex', 'studio'), await w.session('lin', 'claude_code', 'studio')]
  return { w, mei: mei!, zhou: zhou!, lin: lin! }
}

test('[G01] four tasks by others plus a self-test and a repeated success give 2/4, as the reference program does', async () => {
  const { w, mei, zhou } = await studio(), f = JSON.parse(readFileSync(reference('fixtures/pilot.json'), 'utf8'))
  await mei.call('register_experiment', { ...EXPERIMENT, synthetic: true, plan: {}, arms: ['agent', 'empty'] })
  for (const r of f.registered) await register(mei, String(r.id), { arm: r.arm, user: r.user, method: `asset:${r.method}`, sample_alias: r.sample })
  const completed_at = w.clock.toISOString(), seen: string[] = []
  for (const e of f.results) {
    assert.equal(e.reviewer, 'mei')
    seen.push((await mei.call('record_result', { experiment_id: 'exp', opportunity_id: String(e.id), outcome: e.passed ? 'passed' : 'failed', author_help: e.help, completed_at, method_used: `asset:${e.used}` })).status)
  }
  assert.deepEqual(seen, ['recorded', 'recorded', 'recorded', 'recorded', 'already_recorded'])
  const expected = JSON.parse(execFileSync('python3', ['-I', '-B', reference('acceptance/pilot_metric.py')], { encoding: 'utf8' }).replaceAll("'", '"'))
  assert.deepEqual((await arm(mei)).reuse, expected)
  assert.deepEqual((await arm(mei)).reuse, { passed: 2, total: 4, rate: 0.5 })
  await result(zhou, '4', 'timeout')
  const a = await arm(mei)
  assert.deepEqual(a.reuse, expected, 'a timeout was already in the denominator')
  assert.deepEqual([a.not_counted, a.author_self_use_excluded], [{ author_helped: 1, timeout: 1 }, 1])
  await rejects(result(mei, '1', 'failed'), 'CONFLICT')
  await rejects(register(mei, '6'), 'PRECONDITION')
  assert.deepEqual((await arm(mei, 'empty')).reuse, { passed: 0, total: 0, rate: null })
})

test('a pass needs the reviewer in person: not the author, not the doer, not a name in the request', async () => {
  const { w, mei, zhou, lin } = await studio()
  await mei.call('register_experiment', { ...EXPERIMENT, plan: { ...PLAN, reviewers: ['lin'] } })
  for (const id of ['1', '2', '3']) await register(mei, id)
  await register(mei, 'cap', { method: 'capability:subtitle-check@2' })
  await rejects(result(zhou, '1', 'passed', {}, w), 'PRECONDITION')
  await rejects(result(lin, '1', 'passed', {}, w), 'PRECONDITION')
  await rejects(result(mei, 'cap', 'passed', {}, w), 'PRECONDITION')                      // mei wrote skill@2, a part of it
  await rejects(result(mei, '1', 'passed', { reviewer: 'mei' }, w), 'INVALID')
  await rejects(result(mei, '1', 'passed'), 'INVALID')
  await w.join('nan', 'studio'); await rejects(result(await w.session('nan', 'codex', 'studio'), '1', 'failed'), 'NOT_FOUND')
  const early = await use(zhou), other = await use(lin)
  await rejects(result(mei, '1', 'passed', { use_id: other.use_id }, w), 'NOT_FOUND')
  await w.sql(`UPDATE uses SET created_at=created_at-interval '1 day' WHERE use_id=$1`, [early.use_id])
  await rejects(result(mei, '1', 'passed', { use_id: early.use_id }, w), 'PRECONDITION')
  const u = await use(zhou)
  await rejects(result(mei, '1', 'passed', { use_id: u.use_id, method_used: 'asset:skill@2' }, w), 'CONFLICT')
  await result(mei, '1', 'passed', { use_id: u.use_id }, w)
  await rejects(result(mei, '2', 'passed', { use_id: u.use_id }, w), 'CONFLICT')
  await result(mei, '2', 'passed', { method_used: 'asset:knowledge@1' }, w)
  w.advance(5 * 1440)
  const later = await w.session('mei', 'claude_code', 'studio')
  await result(later, '3', 'passed', { method_used: 'asset:skill@1' }, w)
  const a = await arm(later)
  assert.deepEqual([a.reuse, a.delivery], [{ passed: 1, total: 4, rate: 0.25 }, { passed: 2, total: 4, rate: 0.5 }])
  assert.deepEqual(a.not_counted, { other_version: 1, late: 1, no_result: 1 })
})

test('a use that was reported through two connections counts for one task, whichever of its records is named', async () => {
  const { w, mei, zhou } = await studio(), phone = await w.session('zhou', 'claude_code', 'studio'); await mei.call('register_experiment', EXPERIMENT)
  for (const id of ['1', '2', '3', '4']) await register(mei, id)
  const [a, b] = [await use(zhou), await use(phone)] as [Record<string, any>, Record<string, any>]; assert.deepEqual([a['possible_repeat_of'], b['possible_repeat_of']], [undefined, a['use_id']])
  await result(mei, '1', 'passed', { use_id: b['use_id'] }, w); await rejects(result(mei, '2', 'passed', { use_id: a['use_id'] }, w), 'CONFLICT')
  const [c, d] = [await use(zhou, { task_alias: 'episode 8' }), await use(phone, { task_alias: 'episode 8' })]; await result(mei, '2', 'passed', { use_id: c.use_id }, w); await rejects(result(mei, '3', 'passed', { use_id: d.use_id }, w), 'CONFLICT')
  assert.equal((await arm(mei)).reuse.passed, 2)
})
test('[G02] no registered task gives null, and another organization is refused without a count', async () => {
  const { w, mei, zhou } = await studio(), guild = await w.session('lin', 'claude_code', 'guild')
  await mei.call('register_experiment', EXPERIMENT)
  const a = await arm(mei)
  assert.deepEqual([a.reuse, a.delivery], [{ passed: 0, total: 0, rate: null }, { passed: 0, total: 0, rate: null }])
  for (const id of ['1', '2', '3']) await register(mei, id)
  const hidden = await rejects(guild.call('pilot_summary', { experiment_id: 'exp' }), 'NOT_FOUND'), missing = await rejects(guild.call('pilot_summary', { experiment_id: 'never' }), 'NOT_FOUND')
  assert.deepEqual([hidden.message, hidden.details], [missing.message, missing.details], 'existing and missing look the same')
  assert.equal(/\d/.test(hidden.message), false)
  for (const op of ['learning_metrics', 'pilot_summary']) await rejects(guild.call(op, { experiment_id: 'exp', org: 'studio' }), 'INVALID')
  await rejects(result(guild, '1', 'failed'), 'NOT_FOUND')
  await rejects(zhou.call('pilot_summary', { experiment_id: 'exp' }), 'FORBIDDEN')
})

test('a real trial cannot start with blanks or zero limits', async () => {
  const { mei } = await studio()
  const e = await rejects(mei.call('register_experiment', { ...EXPERIMENT, plan: { ...PLAN, stop_rule: undefined, budget: { ...PLAN.budget, max_calls: 0 } } }), 'NOT_READY')
  assert.deepEqual(e.details?.['missing'], ['stop_rule', 'budget.max_calls'])
  await mei.call('register_experiment', EXPERIMENT)
  assert.equal((await mei.call('register_experiment', EXPERIMENT)).status, 'already_registered')
  await rejects(mei.call('register_experiment', { ...EXPERIMENT, rule_version: 'rules@2' }), 'CONFLICT')
  await rejects(register(mei, '1', { deadline: '2026-12-31T00:00:00Z' }), 'INVALID')
  await rejects(register(mei, '1', { method: 'asset:skill@9' }), 'NOT_FOUND')
  await register(mei, '1')
  await rejects(register(mei, '1', { deadline: '2026-12-27T00:00:00Z' }), 'CONFLICT')
  await rejects(register(mei, '2', { sample_alias: 'clip-1' }), 'CONFLICT')
})

test('a real trial of working modes must cite the complete registered plan and agree with it', async () => {
  const { mei } = await studio(), { plan_id, ...bare } = await workTrial(mei)
  assert.deepEqual((await rejects(mei.call('register_experiment', bare), 'NOT_READY')).details?.['missing'], ['plan_id'])
  await rejects(mei.call('register_experiment', { ...bare, plan_id: 'plan_missing' }), 'NOT_FOUND')
  const differs = async (over: Record<string, any>) => (await rejects(mei.call('register_experiment', { ...bare, plan_id, ...over, plan: { ...bare['plan'], ...over['plan'] } }), 'PRECONDITION')).details?.['differs']
  assert.deepEqual(await differs({ arms: ['W1', 'W2'] }), ['arms'])
  assert.deepEqual(await differs({ observe_until: '2026-12-31T00:00:00Z' }), ['window'])
  assert.deepEqual(await differs({ plan: { minimum_benefit: 0.01 } }), ['minimum_benefit'])
  assert.deepEqual(await differs({ plan: { quality_margin: 0.5, stop_rule: '另一条规则' } }), ['stop_rule', 'quality_margin'])
  assert.deepEqual(await differs({ plan: { budget: { ...PLAN.budget, max_calls: 11 } } }), ['budget.max_calls'])
  assert.deepEqual(await differs({ plan: { baseline_arm: 'W0' } }), ['primary_comparison'])
  await rejects(mei.call('register_experiment', { ...EXPERIMENT, plan_id }), 'INVALID')
  await rejects(workTrial(mei, {}, { randomization_rule: null }), 'INVALID')                              // so the fields the trial itself has no room for are complete too
  assert.equal((await mei.call('register_experiment', { ...bare, plan_id })).status, 'registered')
  assert.equal((await mei.call('register_experiment', { ...bare, plan_id })).status, 'already_registered')
  await rejects(mei.call('register_experiment', { ...bare, plan_id, experiment_id: 'second-try' }), 'CONFLICT')      // one plan, one trial: no running it twice and showing the better one
  assert.equal((await mei.call('register_experiment', { ...bare, plan_id: undefined, experiment_id: 'practice', synthetic: true })).status, 'registered')
})

test('[N26] someone trained in W2 who returns to W1 is flagged, stays allocated, and is analysed separately', async () => {
  const { w, mei } = await studio()
  await w.join('nan', 'studio')
  await mei.call('register_experiment', await workTrial(mei))
  await register(mei, 'w2', { arm: 'W2', deadline: '2026-12-25T00:00:00Z' })
  assert.equal((await register(mei, 'back', { arm: 'W1' })).contaminated, 'worked_in_new_arm_first', 'seen at registration')
  assert.equal((await register(mei, 'other-class', { arm: 'W1', task_class: 'layout' })).contaminated, null)
  await register(mei, 'clean', { arm: 'W1', user: 'nan' })
  await register(mei, 'told-later', { arm: 'W1', user: 'nan' })
  const before = (await w.sql('SELECT opportunity_id, arm, digest FROM opportunities ORDER BY opportunity_id'))
  await mei.confirmed('mark_contamination', { experiment_id: 'exp', opportunity_id: 'told-later', reason: '旁听过 W2 讲解' })
  await rejects(mei.confirmed('mark_contamination', { experiment_id: 'exp', opportunity_id: 'told-later', reason: '另一个理由' }), 'CONFLICT')
  assert.deepEqual(await w.sql('SELECT opportunity_id, arm, digest FROM opportunities ORDER BY opportunity_id'), before)
  await result(mei, 'back', 'passed', { method_used: 'asset:skill@1' }, w)
  await result(mei, 'clean', 'failed')
  const a = await arm(mei, 'W1')
  assert.deepEqual(a.reuse, { passed: 1, total: 4, rate: 0.25 }, 'the main result keeps the original allocation')
  assert.equal(a.contamination.flagged, 2)
  assert.deepEqual(a.sensitivity_without_flagged.reuse, { passed: 0, total: 2, rate: 0 })
  assert.equal('sensitivity_without_flagged' in await arm(mei, 'W2'), false)
})

const HANDOFF = { ...EXPERIMENT, purpose: 'handoff', arms: ['exit'] }
const FIVE = ['knowledge', 'skill', 'workflow', 'judgment', 'success']
async function five(mei: Session) {
  await mei.call('register_experiment', HANDOFF)
  for (const id of FIVE) await register(mei, id, { arm: 'exit', method: `asset:${id}@1` })
}
test('[C20] five key capabilities, three pass, one fails, one untested: 3/5, listed apart, no dependency claimed', async () => {
  const { w, mei } = await studio()
  await five(mei)
  for (const id of ['knowledge', 'skill', 'workflow']) await result(mei, id, 'passed', { method_used: `asset:${id}@1` }, w)
  await result(mei, 'judgment', 'failed')
  const m = await mei.call('learning_metrics', { experiment_id: 'exp' })
  assert.deepEqual([m.passed, m.total, m.rate, m.failed, m.untested], [3, 5, 0.6, ['asset:judgment@1'], ['asset:success@1']])
  assert.match(m.note, /其余 2 项风险未消除，其中 1 项已观察到未通过，1 项未测。未测不等于依赖原作者/)
  await mei.confirmed('mark_contamination', { experiment_id: 'exp', opportunity_id: 'success', reason: '事先看过答案' })
  const after = await mei.call('learning_metrics', { experiment_id: 'exp' }); assert.deepEqual([m.contaminated, m.contaminated_because, after.contaminated, after.contaminated_because], [0, [], 1, ['事先看过答案']])
  assert.equal(m.window.until, '2026-12-30T00:00:00.000Z')
})

test('[N27] leaving out a failure or an untested capability does not shrink the denominator or add a pass', async () => {
  const { w, mei, zhou } = await studio()
  await five(mei)
  await rejects(register(mei, 'skill', { arm: 'exit', method: 'asset:decision@1' }), 'CONFLICT')     // cannot be swapped for an easier one
  await result(mei, 'knowledge', 'passed', { method_used: 'asset:knowledge@1' }, w)
  // The failure on "skill" is never reported.
  const silent = await mei.call('learning_metrics', { experiment_id: 'exp' })
  assert.deepEqual([silent.passed, silent.total, silent.untested.length, silent.failed.length], [1, 5, 4, 0])
  await rejects(result(zhou, 'skill', 'passed', { method_used: 'asset:skill@1' }, w), 'PRECONDITION')
  await rejects(register(mei, 'extra', { arm: 'exit', method: 'asset:decision@1' }), 'PRECONDITION')
  await rejects(mei.call('register_experiment', { ...HANDOFF, arms: ['exit', 'b'] }), 'CONFLICT')
  assert.deepEqual([(await arm(mei, 'exit')).reuse, (await arm(mei, 'exit')).not_counted], [{ passed: 1, total: 5, rate: 0.2 }, { no_result: 4 }])
  await result(zhou, 'skill', 'not_found')
  const said = await mei.call('learning_metrics', { experiment_id: 'exp' })
  assert.deepEqual([said.passed, said.total, said.failed, said.untested.length], [1, 5, ['asset:skill@1'], 3])
  await assert.rejects(w.env.db.tx({ user: 'user_mei', org: 'studio' }, (tx) => tx.run('DELETE FROM opportunity_results')), /permission denied/)
})

test('[N30] no rechecks, or only internal ratings: null ratios, no commercial conclusion, no automatic expansion', async () => {
  const { w, mei } = await studio()
  await mei.call('register_experiment', EXPERIMENT)
  const empty = await mei.call('pilot_summary', { experiment_id: 'exp' })
  assert.deepEqual([empty.arms[0].delivery.rate, empty.arms[0].reuse.rate, empty.arms[0].business_receipts.rate], [null, null, null])
  await register(mei, '1')
  await result(mei, '1', 'passed', { method_used: 'asset:skill@1', blind: true }, w)
  const before = await w.sql('SELECT * FROM experiments'), s = await mei.call('pilot_summary', { experiment_id: 'exp' })
  assert.deepEqual(s.arms[0].business_receipts, { accepted: 0, linked: 0, unknown: 1, rate: null })
  // The internal figures stay, marked as such. Reuse proven by the business has no ratio at all.
  assert.deepEqual([s.arms[0].basis, s.arms[0].reuse.rate, s.arms[0].proven_reuse], ['internal_review', 1, { passed: 0, total: 1, rate: null }])
  assert.equal(empty.arms[0].proven_reuse.rate, null)
  for (const r of [empty, s]) {
    assert.deepEqual([r.commercial_conclusion, r.expand_automatically], [null, false])
    assert.match(r.limits.join(), /只有内部评审.*不能推断商业收益/)
    assert.match(r.limits.join(), /是否扩大试点由人决定/)
  }
  assert.deepEqual(await w.sql('SELECT * FROM experiments'), before)
  await mei.call('register_experiment', { ...await workTrial(mei), experiment_id: 'modes' })
  const m = await mei.call('learning_metrics', { experiment_id: 'modes' })
  assert.deepEqual(m.contaminated_because, [])
  assert.deepEqual([m.net_benefit_minor, m.verified, m.not_shown_because.includes('no_delivered_work')], [null, false, true])
})

test('[C19] three registered lessons, one spread in the window: total 3, incomplete 2, median not reached', async () => {
  const { w, mei, zhou } = await studio(), c = await connect(w, mei)
  // Seeded versions carry the real clock; place their acceptance one day before the test clock.
  await w.sql(`ALTER TABLE asset_versions DISABLE TRIGGER freeze_body; UPDATE asset_versions SET created_at='2026-12-23T08:00:00Z' WHERE org_id='studio'; ALTER TABLE asset_versions ENABLE TRIGGER freeze_body`)
  await mei.call('register_experiment', { ...EXPERIMENT, purpose: 'propagation' })
  for (const id of ['skill', 'knowledge', 'workflow']) await register(mei, id, { method: `asset:${id}@1` })
  await complete(w, c, zhou, mei, 'skill')
  await complete(w, c, zhou, mei, 'knowledge', { ref: 'asset:knowledge@1', receipt: null })              // reviewed, but the business has not accepted it
  const m = await mei.call('learning_metrics', { experiment_id: 'exp' })
  assert.deepEqual([m.total, m.completed, m.incomplete, m.median_hours, m.median_text], [3, 1, 2, null, '未达到'])
  assert.deepEqual(Object.fromEntries(m.items.map((i: any) => [i.method, i.hours])), { 'asset:skill@1': 24, 'asset:knowledge@1': null, 'asset:workflow@1': null })
  w.advance(60)
  await deliver(w, c, { event_id: 'late', delivery_id: 'piece-knowledge' })
  const two = await mei.call('learning_metrics', { experiment_id: 'exp' })
  assert.deepEqual([two.completed, two.median_hours], [2, 25], 'known once more than half are done; the unfinished one still ranks last')
  assert.equal(two.cut_off, w.clock.toISOString())
})

test('[C19] lessons that spread only after the window closed stay unfinished, and the median stays not reached', async () => {
  const { w, mei, zhou } = await studio(), c = await connect(w, mei)
  // Real acceptance starts the clock: lin's three lessons are proposed and accepted through the service.
  const lin = await w.session('lin', 'claude_code', 'studio'), refs: string[] = []
  for (const n of [1, 2, 3]) refs.push((await accept(mei, (await submit(lin, share('skill', { title: `经验 ${n}` }))).submission_id)).ref)
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE org_id='studio' AND asset_id||'@'||revision=ANY($1)`, [refs, w.clock])
  await mei.call('register_experiment', { ...EXPERIMENT, purpose: 'propagation' })
  for (const [i, ref] of refs.entries()) await register(mei, `l${i}`, { method: `asset:${ref}` })
  w.advance(120)
  await complete(w, c, zhou, mei, 'l0', { ref: `asset:${refs[0]}` })
  for (const i of [1, 2]) await complete(w, c, zhou, mei, `l${i}`, { ref: `asset:${refs[i]}`, receipt: null })
  w.advance(7 * 1440)                                                                                      // the window closed on 30 December
  for (const i of [1, 2]) await deliver(w, c, { event_id: `ev-l${i}`, delivery_id: `piece-l${i}` })
  const m = await (await w.session('mei', 'claude_code', 'studio')).call('learning_metrics', { experiment_id: 'exp' })
  assert.deepEqual([m.total, m.completed, m.incomplete, m.median_hours, m.median_text, m.cut_off], [3, 1, 2, null, '未达到', '2026-12-30T00:00:00.000Z'])
  assert.deepEqual(m.items.map((i: any) => i.hours), [2, null, null])
})

test('[C21] missing maintenance or review cost: no verified net benefit, and the missing source and window are named', async () => {
  const { w, mei } = await studio()
  await w.join('nan', 'studio')
  await mei.call('register_experiment', await workTrial(mei))
  for (const id of ['b1', 'b2']) await register(mei, id, { arm: 'W1' })
  for (const id of ['n1', 'n2']) await register(mei, id, { arm: 'W2', user: 'nan' })
  for (const id of ['b1', 'b2', 'n1', 'n2']) await result(mei, id, 'passed', { method_used: 'asset:skill@1' }, w)
  const window = { from: EXPERIMENT.observe_from, to: EXPERIMENT.observe_until }
  const cost = (s: Session, arm: string, kind: string, amount_minor: number, extra: object = {}) => s.call('record_pilot_cost', { experiment_id: 'exp', arm, kind, amount_minor, currency: 'CNY', source: 'ledger', window, ...extra })
  for (const kind of ['production', 'confirmation', 'model', 'infrastructure', 'maintenance', 'review']) {
    await cost(mei, 'W1', kind, 10_000)
    if (kind !== 'maintenance' && kind !== 'review') await cost(mei, 'W2', kind, 7_000)
  }
  w.advance(7 * 1440)
  const late = await w.session('mei', 'claude_code', 'studio'), metrics = () => late.call('learning_metrics', { experiment_id: 'exp' })
  const m = await metrics(), span = { from: '2026-12-24T00:00:00.000Z', until: '2026-12-30T00:00:00.000Z' }
  assert.deepEqual([m.verified, m.net_benefit_minor, m.not_shown_because], [false, null, ['costs_missing']])
  assert.deepEqual(m.missing_costs, [{ arm: 'W2', kind: 'maintenance', window: span, reason: 'not_recorded' }, { arm: 'W2', kind: 'review', window: span, reason: 'not_recorded' }])
  assert.equal(m.new.total_cost_minor, null, 'a partial sum is not shown as a total')
  await cost(late, 'W2', 'maintenance', 5_000, { window: { from: window.from, to: '2026-12-26T00:00:00Z' } })
  await cost(late, 'W2', 'review', 9_000)
  assert.deepEqual((await metrics()).missing_costs, [{ arm: 'W2', kind: 'maintenance', window: span, reason: 'other_window' }])
  await rejects(cost(late, 'W2', 'maintenance', 6_000), 'CONFLICT')
  await cost(late, 'W2', 'maintenance', 6_000, { revision: 2 })
  const full = await metrics()
  // Complete, and still not verified: with costs per group only, the uncertainty over works is unknown.
  assert.deepEqual([full.verified, full.net_benefit_minor, full.finding, full.not_shown_because, full.currency], [false, null, 'uncertain', [], 'CNY'])
  assert.equal(full.observed.total_difference_minor, 60_000 - 43_000)
  await cost(late, 'W2', 'model', 7_000, { revision: 2, currency: 'USD' })
  assert.deepEqual((await metrics()).not_shown_because, ['currencies_differ'])
  await rejects((await w.session('zhou', 'codex', 'studio')).call('record_pilot_cost', { experiment_id: 'exp', arm: 'W1', kind: 'review', amount_minor: 1, currency: 'CNY', source: 'x', window }), 'FORBIDDEN')
})

test('an observed saving is measured per delivered piece against the preregistered minimum, sample size and quality', async () => {
  const kinds = ['production', 'maintenance', 'confirmation', 'review', 'model', 'infrastructure']
  /** Tasks passed out of tasks given, and the total cost, for each of the two groups. */
  const measure = async (base: [number, number, number], next: [number, number, number], plan: object = {}) => {
    const { w, mei } = await studio()
    await w.join('nan', 'studio')
    await mei.call('register_experiment', await workTrial(mei, { plan }))
    const groups = [['W1', 'zhou', base], ['W2', 'nan', next]] as const
    for (const [arm, user, [, given]] of groups) for (let i = 0; i < given; i++) await register(mei, `${arm}-${i}`, { arm, user })
    for (const [arm, , [passed, given, total]] of groups) {
      for (let i = 0; i < given; i++) await result(mei, `${arm}-${i}`, i < passed ? 'passed' : 'failed', { method_used: 'asset:skill@1' }, w)
      for (const kind of kinds) await mei.call('record_pilot_cost', { experiment_id: 'exp', arm, kind, amount_minor: kind === 'production' ? total : 0, currency: 'CNY', source: 'ledger', window: { from: EXPERIMENT.observe_from, to: EXPERIMENT.observe_until } })
    }
    w.advance(7 * 1440)
    const m = await (await w.session('mei', 'claude_code', 'studio')).call('learning_metrics', { experiment_id: 'exp' })
    assert.equal(m.verified, false)
    return m
  }
  const tiny = await measure([1, 1, 10_000], [1, 1, 9_999])
  assert.deepEqual([tiny.finding, tiny.not_shown_because, tiny.units], ['not_shown', ['planned_units_not_reached', 'below_minimum_benefit'], { planned: 4, completed: 2 }])
  assert.equal(tiny.observed.relative_reduction.toFixed(4), '0.0001')
  // Cheaper in total only because it made less; each piece cost more.
  const smaller = await measure([4, 4, 40_000], [2, 2, 24_000])
  assert.deepEqual([smaller.observed.cost_per_delivered_minor, smaller.observed.relative_reduction, smaller.observed.total_difference_minor, smaller.not_shown_because], [{ baseline: 10_000, new: 12_000 }, -0.2, null, ['below_minimum_benefit']])
  assert.deepEqual((await measure([4, 4, 40_000], [2, 4, 10_000], { quality_margin: 0.1 })).not_shown_because, ['quality_below_margin'])
  const free = await measure([2, 2, 0], [2, 2, 0])
  assert.deepEqual([free.observed.relative_reduction, free.not_shown_because], [null, ['baseline_cost_zero']])
  assert.deepEqual((await measure([2, 2, 20_000], [2, 2, 10_000])).finding, 'uncertain')
})

test('the cost of single tasks is summed per currency, and what nobody recorded is counted as unknown', async () => {
  const { w, mei } = await studio()
  await mei.call('register_experiment', EXPERIMENT)
  for (const id of ['1', '2', '3', '4']) await register(mei, id)
  await result(mei, '1', 'passed', { method_used: 'asset:skill@1', cost_minor: 777, currency: 'CNY' }, w); await result(mei, '2', 'failed', { cost_minor: 777, currency: 'CNY' }); await result(mei, '3', 'failed', { cost_minor: 50, currency: 'USD' })
  assert.deepEqual((await arm(mei)).effort.cost_minor, { known_by_currency: { CNY: 1554, USD: 50 }, unknown_tasks: 1 })
})

test('[C18] a late pass for ledger revision 1 after a withdrawal: history kept, still withdrawn, reuse and cost recomputed', async () => {
  const { w, mei, zhou } = await studio(), c = await connect(w, mei)
  await mei.call('register_experiment', EXPERIMENT)
  await register(mei, 'a'); await register(mei, 'b')
  await complete(w, c, zhou, mei, 'a'); await complete(w, c, zhou, mei, 'b', { receipt: null })
  const costs = async () => { const m = (await mei.call('outcome_summary', {})).groups[0].methods[0]; return [m.accepted, m.total_minor, m.cost_per_accepted?.amount ?? null, m.cost_unavailable_because ?? null] }
  await mei.call('record_outcome', { source: 'ledger', batch: 'b-1', method: 'asset:skill@1', currency: 'CNY', definition: 'accepted-cut@1', market: 'demo', cohort: 'pilot', window: { days: 7 },
    values: { submitted: 2, accepted: 2, total_minor: 80000 }, deliveries: [delivery('piece-a'), delivery('piece-b')] })
  assert.deepEqual(await costs(), [null, 80000, null, 'accepted_unknown'], 'a piece without a receipt is unknown, not accepted')
  // For piece b the withdrawal (ledger revision 2) arrives before the pass it withdraws.
  await deliver(w, c, { event_id: 'b-2', delivery_id: 'piece-b', source_revision: 2, status: 'withdrawn' })
  assert.deepEqual(await costs(), [1, 80000, '800.00', null])
  await deliver(w, c, { event_id: 'b-1', delivery_id: 'piece-b', source_revision: 1 })
  assert.deepEqual(await costs(), [1, 80000, '800.00', null], 'the late pass changes nothing')
  assert.deepEqual((await arm(mei)).reuse, { passed: 1, total: 2, rate: 0.5 })
  const before = (await mei.call('outcome_summary', {})).as_of
  w.advance(1)
  await deliver(w, c, { event_id: 'a-2', delivery_id: 'piece-a', source_revision: 2, status: 'withdrawn' })
  await deliver(w, c, { event_id: 'a-1-again', delivery_id: 'piece-a', source_revision: 1, review_ref: 'r-9' })
  const d = await mei.call('get_deliveries', { delivery_id: 'piece-a' })
  assert.deepEqual([d.deliveries[0].status, d.deliveries[0].source_revision], ['withdrawn', 2])
  assert.deepEqual(d.history.map((h: any) => [h.source_revision, h.status, h.state]), [[1, 'accepted', 'applied'], [2, 'withdrawn', 'applied'], [1, 'accepted', 'historical']])
  assert.deepEqual((await arm(mei)).reuse, { passed: 0, total: 2, rate: 0 })
  assert.deepEqual((await arm(mei)).not_counted, { receipt_not_accepted: 2 })
  assert.deepEqual(await costs(), [0, 80000, null, 'no_accepted_pieces'])
  assert.equal((await mei.call('outcome_summary', { as_of: before })).groups[0].methods[0].cost_per_accepted.amount, '800.00', 'the earlier report is still reproducible')
})
