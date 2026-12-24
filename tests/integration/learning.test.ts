import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rejects, world, type Session } from '../harness.ts'
import { sha256 } from '#core/util.ts'
import { runPairs, type PairCase } from '#domain/rules/subtitles.ts'
import { drainOutbox } from '#domain/worker.ts'

const w = await world()
for (const p of [w.env.db.pool, w.admin]) p.on('error', () => {})      // the harness drops the database while pools are still closing
await w.join('ren', 'studio', ['member', 'maintainer'])
const mei = await w.session('mei', 'claude_code', 'studio'), ren = await w.session('ren', 'codex', 'studio'), zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'), guild = await w.session('lin', 'claude_code', 'guild')
const TASK = 'subtitle_check'
let n = 0
const environment = async (model = `model-${++n}`): Promise<string> => (await mei.call('report_model_version', { provider: 'demo', model, model_revision: '2026-12-01', client: 'claude_code', client_version: '2.1.0', tools_digest: sha256('t'), config_digest: sha256('c'), confidence: 'reported' })).env_id
const event = (over: Record<string, unknown> = {}) => ({ source: 'companion', event_id: `ev-${++n}`, target: 'capability:subtitle-check@1', issue_type: 'boundary_false_positive', severity: 'normal', attempt_alias: `try-${n}`, trait: 'touching-intervals', ...over })
const send = (s: Session, over: Record<string, unknown> = {}) => s.call('record_learning_event', event(over))
const issue = async (id: string) => (await mei.call('list_issues')).issues.find((i: any) => i.issue_id === id)
const defaults = () => w.sql(`SELECT * FROM defaults ORDER BY env_id`)
const later = () => new Date(w.clock.getTime() + 14 * 86_400_000).toISOString()
const review = (s: Session, target: string, over: Record<string, unknown> = {}) => s.confirmed('record_review', { target, sample_digest: sha256(`sample-${target}`), rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass', must_pass: true }], reasons: '逐条核对，边界相接不再误报。', ...over })
const promote = async (env_id: string) => {
  await review(ren, 'capability:subtitle-check@1', { env_id })
  await mei.confirmed('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id, action: 'promote', to_revision: 1, expected_generation: 0, reason: '独立复验已通过' })
}

test('[N20] resending an event never counts again, and a changed payload conflicts while the original stays', async () => {
  const body = event({ evidence: { expected: '不重叠', observed: '误报重叠' } })
  const all = await Promise.all(Array.from({ length: 5 }, () => zhou.call('record_learning_event', body)))
  assert.equal(new Set(all.map((r) => r.issue_id)).size, 1); assert.equal(all.filter((r) => !r.duplicate).length, 1)
  assert.equal((await zhou.call('record_learning_event', body)).occurrences, 1)
  const kept = await w.sql('SELECT * FROM learning_events WHERE event_id=$1', [body.event_id])
  for (const over of [{ severity: 'critical' }, { attempt_alias: 'other' }, { evidence: { observed: '改过的说法' } }, { target: 'capability:subtitle-check@2' }, { trait: 'x' }]) await assert.rejects(mei.call('record_learning_event', { ...body, ...over }), (e: any) => e.code === 'CONFLICT')
  assert.deepEqual(await w.sql('SELECT * FROM learning_events WHERE event_id=$1', [body.event_id]), kept)
  assert.equal((await issue(all[0].issue_id)).occurrences, 1)
})

test('server half of C08: one failure delivered three times counts once, three real failures become one issue with three attempts', async () => {
  const env_id = await environment(), once = event({ env_id })
  for (let i = 0; i < 3; i++) await zhou.call('record_learning_event', once)
  const first = (await zhou.call('record_learning_event', once))
  assert.equal(first.occurrences, 1)
  for (let i = 0; i < 2; i++) assert.equal((await send(zhou, { env_id })).issue_id, first.issue_id)
  const i = await issue(first.issue_id)
  assert.equal(i.occurrences, 3); assert.equal(new Set(i.attempts.map((a: any) => a.attempt_alias)).size, 3)
  // The same attempt reported under a new event id is kept, but it is still one failure.
  await send(zhou, { env_id, attempt_alias: once.attempt_alias })
  assert.equal((await issue(first.issue_id)).occurrences, 3); assert.equal((await issue(first.issue_id)).attempts.length, 4)
  // Another environment, trait or type is another issue.
  for (const over of [{ env_id: await environment() }, { env_id, trait: 'nested' }, { env_id, issue_type: 'missed_overlap' }]) assert.notEqual((await send(zhou, over)).issue_id, first.issue_id)
})

test('[D06] the same boundary false positive submitted twice is one record, the old rule reproduces it and the new version has regression evidence', async () => {
  const touching: PairCase = [0, 1000, 1000, 1800, false], frozen: PairCase[] = [touching, [0, 1000, 999, 1800, true], [0, 1000, 200, 300, true], [0, 1000, 1500, 1800, false], [5, 5, 1, 2, null]]
  const old = runPairs([touching], 1), fresh = runPairs(frozen, 2)
  assert.equal(old.passed, 0); assert.equal(old.cases[0]!.observed, true)                             // reproduced on the old version
  assert.equal(fresh.passed, frozen.length); assert.ok(runPairs(frozen, 1).passed < frozen.length)

  const body = event({ target: 'asset:skill@1', trait: 'd06', evidence: { reproducer_ref: 'case-0-1000-1000-1800', expected: '不重叠', observed: '重叠', failing_inputs: ['case-0-1000-1000-1800'], regression_ref: 'frozen-boundary-set' } })
  const a = await zhou.call('record_learning_event', body, { idempotencyKey: 'd06' }), again = await zhou.call('record_learning_event', body, { idempotencyKey: 'd06' }), resent = await zhou.call('record_learning_event', body)
  assert.deepEqual(again, a); assert.equal(resent.duplicate, true); assert.equal(resent.occurrences, 1)
  assert.equal((await issue(a.issue_id)).attempts.length, 1)

  const program = await review(mei, 'asset:skill@2', { reviewer_kind: 'program', baseline_rev: 1, sample_digest: sha256(JSON.stringify(frozen)), cases: fresh.cases.map((c, i) => ({ id: `b${i}`, result: c.pass ? 'pass' : 'fail', must_pass: true, expected: c.expected, observed: c.observed })) })
  const failing = await review(mei, 'asset:skill@1', { reviewer_kind: 'program', verdict: 'fail', cases: [{ id: 'b0', result: 'fail', expected: false, observed: true }] })
  const close = (over: Record<string, unknown>) => mei.call('close_issue', { issue_id: a.issue_id, changed: '首尾相接的两句不再算重叠', follow_up_by: 'mei', watch_until: later(), fixed_ref: 'asset:skill@2', ...over })
  await rejects(close({ regression_refs: [failing.review_id] }), 'PRECONDITION')                       // evidence about another version, and a failure
  assert.equal((await close({ regression_refs: [program.review_id] })).regression_evidence, true)
  const closed = await issue(a.issue_id)
  assert.equal(closed.fixed_ref, 'asset:skill@2'); assert.deepEqual(closed.regression_refs, [program.review_id])
})

test('closing needs what changed, a follow-up person and a future watch date; recurrence reopens', async () => {
  const env_id = await environment(), r = await send(zhou, { env_id }), base = { issue_id: r.issue_id, changed: '检查步骤已改为先核对帧率', follow_up_by: 'ren', watch_until: later() }
  await rejects(zhou.call('close_issue', base), 'FORBIDDEN')
  await rejects(mei.call('close_issue', { issue_id: r.issue_id }), 'INVALID')
  await rejects(mei.call('close_issue', { ...base, watch_until: '2026-01-01T00:00:00Z' }), 'INVALID')
  await rejects(mei.call('close_issue', { ...base, follow_up_by: 'nobody' }), 'INVALID')
  await rejects(mei.call('close_issue', { ...base, fixed_ref: 'capability:subtitle-check@1' }), 'PRECONDITION')
  await rejects(guild.call('close_issue', base), 'NOT_FOUND')
  await mei.call('close_issue', base)
  await rejects(mei.call('close_issue', base), 'CONFLICT')
  assert.equal((await zhou.call('record_learning_event', { ...event({ env_id }), attempt_alias: 'fresh' })).status, 'reopened')
  assert.equal((await issue(r.issue_id)).occurrences, 2)
})

test('a member\'s critical report waits for confirmation; a confirmed one blocks that environment at once', async () => {
  const here = await environment(), there = await environment()
  await promote(here); await promote(there)
  const status = async (e: string) => (await defaults()).find((d) => d.env_id === e)
  const reported = await send(zhou, { env_id: here, severity: 'critical', issue_type: 'spoiler_missed' })
  assert.equal(reported.awaiting_confirmation, true); assert.equal(reported.quarantined, false); assert.equal((await status(here)).status, 'active')
  assert.equal((await send(zhou, { env_id: here, severity: 'critical', issue_type: 'spoiler_missed', evidence: { review_id: 'review_invented' } })).quarantined, false)

  const confirmed = await send(mei, { env_id: here, severity: 'critical', issue_type: 'spoiler_missed' })
  assert.equal(confirmed.issue_id, reported.issue_id); assert.equal(confirmed.quarantined, true)
  assert.equal((await status(here)).status, 'suspended'); assert.equal((await status(here)).capability_revision, 1); assert.equal((await status(there)).status, 'active')
  const states = await w.sql(`SELECT env_id, state FROM adaptation_state WHERE state='quarantined'`)
  assert.ok(states.length && states.every((s) => s.env_id === here))
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM adaptation_decisions WHERE env_id=$1 AND disposition='quarantine'`, [here]))[0].n, 1)

  // A failed review already on file confirms it too, and a broken required asset blocks what depends on it.
  const veto = await review(ren, 'asset:skill@1', { env_id: there, verdict: 'fail', hard_failure: true, cases: [{ id: 'c1', result: 'fail', must_pass: true }], reasons: '关键名词提前出现。' })
  assert.equal((await send(zhou, { target: 'asset:skill@1', env_id: there, severity: 'critical', issue_type: 'spoiler_missed', evidence: { review_id: veto.review_id } })).quarantined, true)
  assert.equal((await status(there)).status, 'suspended')
})

test('a confirmed critical failure without a known environment marks only "environment unknown"', async () => {
  const known = await environment(), before = await defaults()
  const r = await send(mei, { severity: 'critical', issue_type: 'no_environment' })
  assert.equal(r.quarantined, true); assert.equal((await issue(r.issue_id)).env_id, '*')
  assert.deepEqual(await defaults(), before)
  assert.deepEqual((await w.sql(`SELECT DISTINCT env_id FROM adaptation_state WHERE state='quarantined' AND updated_at > now() - interval '1 second' AND env_id IN ('*',$1)`, [known])).map((x) => x.env_id), ['*'])
  await w.sql(`UPDATE issues SET status='closed' WHERE issue_id=$1`, [r.issue_id])
})

test('[D10][N25] a machine revision that fails the holdout stays a candidate, and recurrence reopens the issue without promoting anything', async () => {
  const env_id = await environment()
  await promote(env_id)
  const before = { defaults: await defaults(), events: await w.sql('SELECT * FROM default_events ORDER BY id') }, unchanged = async () => {
    assert.deepEqual(await defaults(), before.defaults); assert.deepEqual(await w.sql('SELECT * FROM default_events ORDER BY id'), before.events)
    assert.deepEqual((await w.sql(`SELECT revision, status FROM capability_versions WHERE capability_id='subtitle-check' ORDER BY revision`)), [{ revision: 1, status: 'verified' }, { revision: 2, status: 'candidate' }])
  }
  // The problem was found on version 1 and closed with version 2 as the proposed fix.
  const problem = { issue_type: 'missed_containment', trait: 'nested-cues', env_id }, original = await send(zhou, problem)
  await mei.call('close_issue', { issue_id: original.issue_id, changed: '提出新版规则，等待复验', follow_up_by: 'ren', watch_until: later(), fixed_ref: 'capability:subtitle-check@2' })

  // Version 2 passes the samples it was made from, then fails on the held-out one.
  const samples: PairCase[] = [[0, 1000, 1000, 1800, false], [0, 1000, 999, 1800, true]]
  assert.equal(runPairs(samples, 2).passed, 2)
  await review(mei, 'capability:subtitle-check@2', { env_id, reviewer_kind: 'program', holdout: false, sample_digest: sha256('development samples'), cases: [{ id: 'd1', result: 'pass' }, { id: 'd2', result: 'pass' }], reasons: '开发样例全部通过。' })
  const failed = await review(ren, 'capability:subtitle-check@2', { env_id, verdict: 'fail', holdout: true, sample_digest: sha256('holdout'), cases: [{ id: 'h3', result: 'fail', must_pass: true, note: '第三句被首句包含' }], reasons: '保留样本漏报包含关系。' })
  const bad = { target: 'capability:subtitle-check@2', env_id, issue_type: 'holdout_failure', trait: 'nested-cues' }
  await rejects(send(mei, { ...bad, evidence: { rollback_ref: 'capability:subtitle-check@2' } }), 'PRECONDITION')
  await rejects(send(mei, { ...bad, evidence: { rollback_ref: 'capability:subtitle-check@9' } }), 'NOT_FOUND')
  const holdout = await send(mei, { ...bad, evidence: { failing_inputs: ['h3', `sha256:${sha256('h3')}`], baseline_ref: 'capability:subtitle-check@1', rollback_ref: 'capability:subtitle-check@1', review_id: failed.review_id } })
  const noted = (await issue(holdout.issue_id)).attempts[0].evidence
  assert.deepEqual(noted.failing_inputs, ['h3', `sha256:${sha256('h3')}`]); assert.equal(noted.rollback_ref, 'capability:subtitle-check@1')
  await unchanged()
  const refused = await rejects(mei.call('set_default', { capability_id: 'subtitle-check', task_scope: TASK, env_id, action: 'promote', to_revision: 2, expected_generation: 1, reason: '旧样例通过' }), 'NOT_READY')
  assert.ok((refused.details!['reasons'] as { code: string }[]).some((r) => ['sample_failed', 'hard_failure'].includes(r.code)))

  // The original problem shows up again, on the revision that was meant to fix it.
  const again = await send(zhou, { ...problem, target: 'capability:subtitle-check@1' })
  assert.equal(again.status, 'reopened')
  await mei.call('close_issue', { issue_id: original.issue_id, changed: '重新整理了包含关系的说明', follow_up_by: 'ren', watch_until: later() })
  assert.deepEqual((await send(mei, { ...problem, target: 'capability:subtitle-check@2' })).reopened, [original.issue_id])
  const reopened = await issue(original.issue_id)
  assert.equal(reopened.status, 'reopened'); assert.equal(reopened.attempts.length, 2)
  assert.equal((await w.sql('SELECT verdict FROM reviews WHERE review_id=$1', [failed.review_id]))[0].verdict, 'fail')
  await drainOutbox(w.env)
  await unchanged()
})

test('people see only their own receipts and only issues of versions they may see', async () => {
  const env_id = await environment(), r = await send(zhou, { env_id, issue_type: 'repeat_question' })
  const mine = async (s: Session) => (await s.call('my_feedback_receipts')).receipts.find((x: any) => x.issue_id === r.issue_id)
  assert.equal((await mine(zhou)).status, 'open'); assert.equal(await mine(lin), undefined)
  await mei.call('close_issue', { issue_id: r.issue_id, changed: '现在会先检查角色是否知情', follow_up_by: 'mei', watch_until: later(), fixed_ref: 'capability:subtitle-check@2' })
  const seen = await mine(zhou)
  assert.equal(seen.changed, '现在会先检查角色是否知情'); assert.equal(seen.fixed, null)              // the fix is still an unapproved candidate
  assert.equal(JSON.stringify(seen).includes('subtitle-check@2'), false); assert.equal('occurrences' in seen, false)
  await w.sql(`UPDATE capability_versions SET status='verified' WHERE capability_id='subtitle-check' AND revision=2`)
  await w.sql(`UPDATE asset_versions SET status='verified' WHERE asset_id='skill' AND revision=2 AND org_id='studio'`)
  assert.deepEqual((await mine(zhou)).fixed, { ref: 'capability:subtitle-check@2', verified: true, recommended: false })

  // A required part becomes restricted: the capability's issues disappear for people without a grant.
  const listed = async (s: Session) => (await s.call('list_issues', { env_id })).issues.length
  assert.equal(await listed(lin), 1)
  await w.sql(`ALTER TABLE asset_versions DISABLE TRIGGER freeze_body`)
  await w.sql(`UPDATE asset_versions SET scope='restricted' WHERE asset_id='knowledge' AND org_id='studio'`)
  assert.equal(await listed(zhou), 0)
  await w.join('chen', 'studio')
  const chen = await w.session('chen', 'codex', 'studio')
  await rejects(send(chen, { env_id }), 'NOT_FOUND'); await rejects(send(chen, { env_id, target: 'capability:subtitle-check@77' }), 'NOT_FOUND')
  await w.sql(`UPDATE asset_versions SET scope='org' WHERE asset_id='knowledge' AND org_id='studio'`)
  await w.sql(`ALTER TABLE asset_versions ENABLE TRIGGER freeze_body`)
  assert.deepEqual((await guild.call('list_issues')).issues, []); assert.deepEqual((await guild.call('my_feedback_receipts')).receipts, [])
  const member = (await zhou.call('list_issues', { env_id })).issues[0]
  assert.equal('attempts' in member, false); assert.equal('follow_up_by' in member, false)
})

test('events from service or connector sources, unknown environments and private content are refused', async () => {
  await w.sql(`INSERT INTO connector_grants(org_id,connector_id,source,projects,fields,purpose,retention_days,valid_until,key_ref,approved_by) VALUES ('studio','conn-1','loomore','{}','{}','demo',30,now()+interval '1 day','kms:demo','user_mei')`)
  for (const source of ['evaluation', 'feedback', 'Review', 'connector:x', 'loomore', 'conn-1']) await rejects(send(mei, { source }), 'FORBIDDEN')
  await rejects(send(mei, { env_id: 'env_missing' }), 'NOT_FOUND')
  await rejects(send(mei, { target: 'capability:subtitle-check' }), 'INVALID')
  const before = (await w.sql('SELECT count(*)::int AS n FROM issues'))[0].n
  await rejects(send(mei, { evidence: { observed: 'token ghp_abcdefghijklmnop1234' } }), 'SENSITIVE_CONTENT')
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM issues'))[0].n, before)
  assert.equal(w.logs.concat(await w.sql('SELECT detail::text AS d FROM audit_log').then((r) => r.map((x) => x.d))).some((l) => l.includes('ghp_')), false)
})

test('issue pages follow each other without gaps or repeats', async () => {
  for (let i = 0; i < 55; i++) await send(zhou, { issue_type: `page_${i}` })
  const ids: string[] = []
  let cursor: string | undefined
  do { const r = await zhou.raw('list_issues', cursor ? { cursor } : {}); ids.push(...r.data.issues.map((i: any) => i.issue_id)); cursor = r.next_cursor } while (cursor)
  assert.equal(new Set(ids).size, ids.length); assert.equal(ids.length, (await w.sql(`SELECT count(*)::int AS n FROM issues WHERE org_id='studio'`))[0].n)
  await rejects(zhou.call('list_issues', { cursor: 'nonsense' }), 'INVALID')
})
