import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { drainOutbox } from '#domain/worker.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { shareInterval } from '#domain/evaluation/policy.ts'
import { Db } from '#core/db.ts'
import { newId, sha256 } from '#core/util.ts'
import { migrate } from '../../scripts/migrate.ts'
import { seedDemo } from '../../scripts/seed.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { adminUrl, rejects, type Session, type World } from '../harness.ts'
import { accept, approve, applicability, markVerified, share, submit } from './assets-fixtures.ts'
import { complete, connect, deliver, delivery, EXPERIMENT, FIELDS, register, use, workTrial, world } from './business.kit.ts'

async function studio() {
  const w = await world()
  await w.join('ren', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
  const open = (n: string) => w.session(n, 'codex', 'studio')
  return { w, mei: await open('mei'), zhou: await open('zhou'), lin: await open('lin'), ren: await open('ren'), kim: await open('kim') }
}
const result = (w: World, s: Session, id: string, outcome = 'passed', extra: object = {}) =>
  s.call('record_result', { experiment_id: 'exp', opportunity_id: id, outcome, author_help: false, ...(outcome === 'passed' ? { completed_at: w.clock.toISOString(), method_used: 'asset:skill@1' } : {}), ...extra })
const arm = async (s: Session, name = 'agent') => (await s.call('pilot_summary', { experiment_id: 'exp', arm: name })).arms[0]
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-3, `${a} is not ${b}`)
const BATCH = { source: 'ledger', batch: 'b1', method: 'asset:skill@1', currency: 'CNY', definition: 'accepted@1', market: 'demo', cohort: 'c1', window: { days: 7 }, values: { submitted: 10, accepted: 8, total_minor: 80_000, rework_min: 30 } }
const totals = async (s: Session, more: object = {}) => (await s.call('outcome_summary', more)).groups[0].methods[0]

/* ---------- checkpoints ---------- */
const FLOW = { payload: { sequence: '核对母版，再剪辑，再交付', human_gate: '帧率与版权由人确认', recovery: '帧率不符时回到核对母版' }, details: { ordered_steps: [{ id: 'master', action: '核对母版', confirm: '母版帧率正确', by: '剪辑师' }, { id: 'cut', action: '剪辑成片' }, { id: 'deliver', action: '导出并交付', confirm: '成片帧率与母版一致', by: '交付负责人' }], required_checks: ['master', 'deliver'], resume_point: 'master' } }
async function workflow(t: Awaited<ReturnType<typeof studio>>, more: object = {}): Promise<string> {
  const { ref } = await accept(t.mei, (await submit(t.lin, share('workflow', { ...structuredClone(FLOW), applicability, ...more }))).submission_id)
  await markVerified(t.w, ref); return ref
}
test('[D03][P17] a colleague who takes over sees who confirmed which step, when and on what basis, and continues from there', async () => {
  const t = await studio(), { w, zhou } = t, ref = await workflow(t)
  const u = await use(zhou, { ref: `asset:${ref}` }) as any
  assert.deepEqual(u.checks_to_record.map((c: any) => [c.workflow, c.check, c.by]), [[ref, 'master', '剪辑师'], [ref, 'deliver', '交付负责人']], 'registering is not refused, but says what is still to be recorded')
  assert.match(u.note, /2 项人工检查还没有记录/)
  assert.deepEqual((await use(zhou) as any).checks_to_record, [], 'a skill has none')
  const at = (s: Session, next_step: string, more: object = {}) => s.call('check_workflow', { ref, next_step, use_id: u.use_id, ...more })
  assert.deepEqual((await at(zhou, 'cut')).pending.map((p: any) => p.check), ['master'])
  assert.equal((await at(zhou, 'cut', { confirmed: ['master'] })).can_continue, false, 'what the caller says does not stand in for a record')
  const first = await zhou.call('record_checkpoint', { use_id: u.use_id, ref, step_id: 'master', basis: '抽查三段，帧率为二十五' })
  assert.deepEqual([first.status, first.still_open.map((g: any) => g.check)], ['recorded', ['deliver']])
  w.advance(90)
  const later = await w.session('kim', 'codex', 'studio'), seen = await at(later, 'cut')
  assert.deepEqual([seen.can_continue, seen.recorded], [true, [{ check: 'master', by: 'zhou', at: '2026-12-24T08:00:00.000Z', basis: '抽查三段，帧率为二十五' }]])
  assert.deepEqual((await at(later, 'deliver')).pending.map((p: any) => p.check), ['deliver'])
  await later.call('record_checkpoint', { use_id: u.use_id, ref, step_id: 'deliver', basis: '成片与母版逐帧对比一致' })
  const done = await at(later, 'deliver')
  assert.deepEqual([done.can_continue, done.recorded.map((r: any) => [r.check, r.by])], [true, [['master', 'zhou'], ['deliver', 'kim']]])
})

test('a checkpoint is taken from the sign-in, repeated only by a resend, never changed, and tells outsiders nothing', async () => {
  const t = await studio(), { w, zhou, kim } = t, ref = await workflow(t), { use_id } = await use(zhou, { ref: `asset:${ref}` }), other = await use(zhou)
  const say = (s: Session, more: object = {}) => s.call('record_checkpoint', { use_id, ref, step_id: 'master', basis: '帧率一致', ...more })
  await rejects(say(zhou, { confirmed_by: 'mei' }), 'INVALID'); await rejects(say(zhou, { step_id: 'nope' }), 'INVALID')
  await rejects(say(zhou, { basis: '见 /home/zhou/私人/笔记.md' }), 'SENSITIVE_CONTENT'); await rejects(say(zhou, { ref: 'skill@1' }), 'INVALID')
  const wrong = await rejects(say(zhou, { use_id: other.use_id }), 'NOT_FOUND'), none = await rejects(say(zhou, { use_id: 'use_none' }), 'NOT_FOUND')
  assert.deepEqual([wrong.message, wrong.details], [none.message, none.details])
  const a = await say(zhou); w.advance(1)
  const again = await say(await w.session('zhou', 'codex', 'studio'))
  assert.deepEqual([again.checkpoint_id, again.status, again.confirmed_at], [a.checkpoint_id, 'already_recorded', a.confirmed_at])
  assert.equal((await say(kim)).status, 'recorded', 'somebody else confirming it is another record')
  assert.equal((await say(zhou, { basis: '返工后重新核对，帧率一致' })).status, 'recorded')
  assert.deepEqual((await w.sql('SELECT confirmed_by, step_id FROM workflow_checkpoints ORDER BY confirmed_at')).map((r) => r.confirmed_by).sort(), ['user_kim', 'user_zhou', 'user_zhou'])
  const db = (org: string, sql: string) => w.env.db.tx({ user: 'user_lin', org }, (tx) => tx.rows(sql))
  for (const sql of [`UPDATE workflow_checkpoints SET confirmed_by='user_mei'`, 'DELETE FROM workflow_checkpoints', 'UPDATE channel_observations SET numerator=1', 'DELETE FROM channel_observations']) await assert.rejects(db('studio', sql), /permission denied/)
  assert.deepEqual(await db('guild', 'SELECT * FROM workflow_checkpoints'), [])
  await assert.rejects(db('guild', `INSERT INTO channel_observations VALUES ('studio','ledger','b',1,'m','c','e','o',1,2,'x',now())`), /row-level security/)
  const guild = await w.session('lin', 'claude_code', 'guild')
  await rejects(say(guild), 'NOT_FOUND'); await rejects(guild.call('check_workflow', { ref, next_step: 'cut', use_id }), 'NOT_FOUND')
  await w.sql(`UPDATE asset_versions SET status='suspended' WHERE asset_id||'@'||revision=$1`, [ref])
  await rejects(say(zhou, { basis: '停用之后' }), 'NOT_FOUND')
})

test('older workflows, capabilities that need one, and trials of a workflow under review can be recorded too', async () => {
  const t = await studio(), { w, zhou, mei, kim, lin } = t
  const old = await use(zhou, { ref: 'asset:workflow@1' }) as any
  assert.deepEqual(old.checks_to_record.map((c: any) => [c.check, c.confirm]), [['human_gate', '反转镜头人工复审']])
  const look = (more: object = {}) => zhou.call('check_workflow', { ref: 'workflow@1', next_step: '交付', ...more })
  assert.equal((await look({ use_id: old.use_id })).can_continue, false)
  await zhou.call('record_checkpoint', { use_id: old.use_id, ref: 'workflow@1', step_id: 'human_gate', basis: '看过全部反转镜头' })
  assert.deepEqual([(await look({ use_id: old.use_id })).can_continue, (await look({ confirmed: ['human_gate'] })).can_continue], [true, false])
  const cap = await use(zhou, { ref: 'capability:subtitle-check@1' }) as any
  assert.ok(cap.checks_to_record.some((c: any) => c.workflow === 'workflow@1'))
  await zhou.call('record_checkpoint', { use_id: cap.use_id, ref: 'workflow@1', step_id: 'human_gate', basis: '看过全部反转镜头' })
  // Under review: only the reviewer who is trying it out.
  const { ref } = await accept(mei, (await submit(lin, share('workflow', { ...structuredClone(FLOW), title: '候选流程' }))).submission_id), [id, rev] = ref.split('@')
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g1',$1,$2,'user_kim','{read,review}','review','user_mei')`, [id, Number(rev)])
  const trial = await use(kim, { ref: `asset:${ref}`, purpose: 'internal_review' }) as any
  assert.equal(trial.trial, true)
  await kim.call('record_checkpoint', { use_id: trial.use_id, ref, step_id: 'master', basis: '母版帧率为二十五' })
  assert.equal((await kim.call('check_workflow', { ref, next_step: 'cut', use_id: trial.use_id })).can_continue, true)
  await rejects(zhou.call('record_checkpoint', { use_id: trial.use_id, ref, step_id: 'deliver', basis: '不该看到' }), 'NOT_FOUND')
})

test('recorded checks leave with the workflow in an export, without the use, and only if the owner was shown them', async () => {
  const t = await studio(), { w, zhou, mei } = t, ref = await workflow(t), closed = await workflow(t, { title: '不外传流程', export_allowed: false })
  const a = await use(zhou, { ref: `asset:${ref}` }), b = await use(zhou, { ref: `asset:${closed}` })
  const say = (use_id: string, r: string, basis: string) => zhou.call('record_checkpoint', { use_id, ref: r, step_id: 'master', basis })
  await say(a.use_id, ref, '抽查三段一致'); await say(b.use_id, closed, '内部流程的依据')
  const c = await mei.call('request_export', { scope: 'all' })
  assert.equal(c.preview.included.checkpoints, 1); assert.equal(c.preview.excluded.reference_not_exported, 1)
  await say(a.use_id, ref, '预览之后又查了一次')
  await mei.approve(c.intent_id)
  const { export_id } = await mei.call('request_export', {}, { intentId: c.intent_id }); await drainOutbox(w.env)
  const { body } = await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', export_id)).ticket), pack = verifyExport(body, 'studio')
  const rows = Buffer.from(pack.files.get('feedback.jsonl')!).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.type === 'checkpoint')
  assert.deepEqual(rows, [{ org: 'studio', type: 'checkpoint', ref, use: `use-${sha256(a.use_id).slice(0, 16)}`, step_id: 'master', confirmed_by: 'zhou', confirmed_at: '2026-12-24T08:00:00.000Z', basis: '抽查三段一致' }])
  assert.doesNotMatch(Buffer.from(body).toString(), new RegExp(`${a.use_id}|内部流程的依据|预览之后又查|user_zhou`))
})

/* ---------- business figures ---------- */
test('[D08][P34] viewer figures are kept per channel and exposure, apart from cost, and unknown stays unknown', async () => {
  const { w, mei, zhou } = await studio(), one = (more: object = {}) => ({ metric: 'completion@1', channel: '短视频', exposure: '推荐', numerator: 420, denominator: 1000, source: 'channel-report', ...more })
  const send = (observations: object[], more: object = {}) => mei.call('record_outcome', { ...BATCH, observations, ...more })
  await rejects(send([one({ numerator: 1001 })]), 'INVALID'); await rejects(send([one(), one({ numerator: 1 })]), 'INVALID'); await rejects(zhou.call('record_outcome', { ...BATCH, observations: [one()] }), 'FORBIDDEN')
  await send([one(), one({ exposure: '搜索', numerator: 90, denominator: 100 }), one({ metric: 'retention_d7@1', numerator: 0, denominator: 0 }), one({ channel: '长视频', numerator: null, denominator: 50 })])
  assert.equal((await send([one(), one({ exposure: '搜索', numerator: 90, denominator: 100 }), one({ metric: 'retention_d7@1', numerator: 0, denominator: 0 }), one({ channel: '长视频', numerator: null, denominator: 50 })])).status, 'already_recorded')
  await rejects(send([one({ numerator: 421 })]), 'CONFLICT')
  const m = await totals(mei)
  assert.deepEqual(m.observations.map((o: any) => [o.metric, o.channel, o.exposure, o.numerator, o.denominator, o.rate]).sort(), [['completion@1', '短视频', '推荐', 420, 1000, 0.42], ['completion@1', '短视频', '搜索', 90, 100, 0.9], ['completion@1', '长视频', '推荐', null, 50, null], ['retention_d7@1', '短视频', '推荐', 0, 0, null]].sort())
  assert.deepEqual([m.total_minor, m.cost_per_accepted.amount], [80_000, '100.00'], 'cost is what it was')
  assert.match(m.notes.join(), /观众数据按渠道和曝光条件分别列出/)
  const before = w.clock.toISOString(); w.advance(60)
  const later = await w.session('mei', 'codex', 'studio')
  await later.call('record_outcome', { ...BATCH, revision: 2, observations: [one({ numerator: 500 })] })
  assert.deepEqual((await totals(later)).observations.map((o: any) => o.numerator), [500], 'the same batch, corrected')
  assert.equal((await totals(later, { as_of: before })).observations.length, 4)
  await later.call('record_outcome', { ...BATCH, batch: 'seen-only', values: {}, observations: [one()] })
  await rejects(later.call('record_outcome', { ...BATCH, batch: 'nothing', values: {}, observations: [one({ numerator: null, denominator: null })] }), 'INVALID')
})

test('[D08] correcting a batch lists the outcome assets that quote it, and what needs them, for another look', async () => {
  const { w, mei } = await studio()
  const [quoted] = await w.sql(`SELECT asset_id||'@'||revision AS ref, payload->>'source' AS source, payload->>'batch' AS batch FROM asset_versions WHERE org_id='studio' AND kind='outcome' LIMIT 1`)
  const batch = { ...BATCH, source: quoted.source, batch: quoted.batch }, listed = async () => (await mei.call('list_affected', {})).recorded.filter((x: any) => x.cause === 'ledger_corrected')
  await mei.call('record_outcome', batch); await mei.call('record_outcome', { ...BATCH, batch: 'unrelated' })
  assert.deepEqual(await listed(), [], 'a first record corrects nothing')
  await mei.call('record_outcome', { ...BATCH, batch: 'unrelated', revision: 2 }); assert.deepEqual(await listed(), [])
  await mei.call('record_outcome', { ...batch, revision: 2, values: { ...BATCH.values, accepted: 7 } })
  await drainOutbox(w.env)
  assert.deepEqual((await listed()).map((x: any) => [x.ref, x.cause_ref]), [[`asset:${quoted.ref}`, `asset:${quoted.ref}`]])
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key) VALUES ('studio','impact.rebuild','later')`); await drainOutbox(w.env)
  assert.equal((await listed()).length, 1, 'rebuilding the list does not forget it')
})

test('[P13][P19] piece costs from an approved source are summed per batch, apart from the ledger total; no currency or two currencies stop an import', async () => {
  const { w, mei } = await studio(), extra = [...FIELDS, 'cost_minor', 'currency']
  await rejects(connect(w, mei, { fields: [...FIELDS, 'cost_minor'] }), 'INVALID'); await rejects(connect(w, mei, { fields: [...FIELDS, 'currency'] }), 'INVALID')
  const plain = await connect(w, mei, { source: 'plain', projects: { other: 'other-in-house' } }), c = await connect(w, mei, { fields: extra })
  const head = 'event_id,project,delivery_id,revision,source_revision,status,cost_minor,currency\n', look = (content: string, id = c.id) => mei.call('import_preview', { connector_id: id, format: 'csv', content: head + content })
  const errors = async (content: string, id?: string) => { const p = await look(content, id); return [p.can_commit, p.errors.map((e: any) => [e.row, e.field, e.rule])] }
  assert.deepEqual(await errors('i-1,story,d-1,1,1,accepted,1200,\n'), [false, [[1, 'currency', 'missing']]])
  assert.deepEqual(await errors('i-1,story,d-1,1,1,accepted,,CNY\n'), [false, [[1, 'cost_minor', 'missing']]])
  assert.deepEqual(await errors('i-1,story,d-1,1,1,accepted,1200,CNY\ni-2,story,d-2,1,1,accepted,900,USD\n'), [false, [[2, 'currency', 'currency_conflict']]])
  assert.deepEqual(await errors('i-1,story,d-1,1,1,accepted,12.5,CNY\n'), [false, [[1, 'cost_minor', 'invalid']]])
  assert.deepEqual((await errors('i-1,other,d-1,1,1,accepted,1200,CNY\n', plain.id))[1], [[1, 'cost_minor', 'field_not_approved'], [1, 'currency', 'field_not_approved']])
  const good = await look('i-1,story,d-1,1,1,accepted,12000000000,CNY\ni-2,story,d-2,1,1,rejected,900,CNY\ni-3,story,d-3,1,1,accepted,,\n')
  assert.equal(good.can_commit, true)
  await mei.confirmed('import_commit', { import_id: good.import_id }); await drainOutbox(w.env)
  await deliver(w, c, { event_id: 'e-4', delivery_id: 'd-4', cost_minor: 700, currency: 'USD' })
  assert.deepEqual((await mei.call('get_deliveries', { delivery_id: 'd-2' })).deliveries[0].metrics, { cost_minor: 900, currency: 'CNY' })
  await mei.call('record_outcome', { ...BATCH, values: { submitted: 5 }, deliveries: ['d-1', 'd-2', 'd-3', 'd-4', 'd-5'].map((d) => delivery(d)) })
  const m = await totals(mei)
  assert.deepEqual(m.batches[0].receipt_cost, { known_minor: 12_000_000_900, pieces: 5, pieces_with_cost: 2, pieces_in_other_currency: 1 })
  assert.deepEqual([m.total_minor, m.cost_per_accepted, m.cost_unavailable_because], [null, null, 'total_cost_unknown'], 'an unknown total stays unknown')
  await deliver(w, c, { event_id: 'e-5', delivery_id: 'd-2', source_revision: 2, cost_minor: 1000, currency: 'CNY' })
  assert.equal((await totals(mei)).batches[0].receipt_cost.known_minor, 12_000_001_000, 'a corrected receipt replaces the amount')
})

test('[P37] the first-pass share counts each listed piece once, only when its first revision was never sent back', async () => {
  const { w, mei } = await studio(), c = await connect(w, mei)
  let n = 0
  const say = (delivery_id: string, status: string, revision = 1, source_revision = 1) => deliver(w, c, { event_id: `f-${++n}`, delivery_id, status, revision, source_revision })
  const batch = (id: string, ds: object[]) => mei.call('record_outcome', { ...BATCH, batch: id, values: { submitted: ds.length, accepted: null, total_minor: 1000 }, deliveries: ds })
  assert.equal((await mei.call('outcome_summary', {})).groups.length, 0)
  await say('good', 'accepted'); await say('redone', 'rejected'); await say('redone', 'accepted', 2); await say('returned', 'rejected'); await say('returned', 'accepted', 1, 2)
  await batch('b1', [delivery('good'), delivery('redone', 2), delivery('returned')]); await batch('b2', [delivery('good')])
  const { first_pass: f, accepted, submitted, acceptance_interval: a } = await totals(mei)
  assert.deepEqual([accepted, submitted, f.numerator, f.denominator, f.unknown, f.interval.units], [3, 3, 1, 3, 0, 3], 'all are accepted in the end, one at once')
  near(f.rate, 1 / 3); near(f.interval.low, 0.0615); near(f.interval.high, 0.7923); assert.equal(a.units, 3)
  await batch('b3', [delivery('no-word')])
  assert.deepEqual([(await totals(mei)).first_pass].map((x: any) => [x.numerator, x.denominator, x.unknown, x.rate, x.interval]), [[1, 4, 1, null, null]])
  await mei.call('record_outcome', { ...BATCH, batch: 'b9', currency: 'USD' })
  assert.equal((await mei.call('outcome_summary', { currency: 'USD' })).groups[0].methods[0].first_pass, null, 'nobody listed pieces, so nobody knows')
})

/* ---------- trials ---------- */
test('[P18] a trial use counts as reuse once that same version is approved, and its month is still published', async () => {
  const { w, mei, zhou, ren } = await studio(), c = await connect(w, mei)
  await w.sql(`UPDATE asset_versions SET status='candidate', verified_at=NULL WHERE org_id='studio' AND asset_id='skill' AND revision=1`)
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio','g1','skill',1,'user_zhou','{read,review}','review','user_mei')`)
  await mei.call('register_experiment', EXPERIMENT); await register(mei, '1'); await register(mei, '2')
  await complete(w, c, zhou, ren, '1', { purpose: 'internal_review' })
  const before = await arm(mei)
  assert.deepEqual([before.reuse.passed, before.proven_reuse.passed, before.not_counted], [0, 0, { trial_use: 1, no_result: 1 }])
  w.clock = new Date('2027-01-02T08:00:00Z')
  const publish = async () => { await w.sql(`UPDATE outbox SET next_at=now() WHERE topic='contributions.publish' AND payload->>'month'<$1`, [w.clock.toISOString().slice(0, 7)]); await drainOutbox(w.env) }
  await publish()
  assert.deepEqual(await w.sql('SELECT * FROM contribution_snapshots'), [])
  await approve(await w.session('mei', 'codex', 'studio'), await w.session('ren', 'codex', 'studio'), 'skill@1')
  await w.sql(`UPDATE asset_versions SET verified_at='2027-01-20T00:00:00Z' WHERE org_id='studio' AND asset_id='skill' AND revision=1`)   // the service stamps the real time of day
  const now = await arm(await w.session('mei', 'codex', 'studio'))
  assert.deepEqual([now.reuse.passed, now.proven_reuse.passed, now.not_counted], [1, 1, { no_result: 1 }])
  w.clock = new Date('2027-02-02T08:00:00Z'); await publish()
  assert.deepEqual(await w.sql(`SELECT asset_id, revision, to_char(window_start,'YYYY-MM') AS month, distinct_reusers FROM contribution_snapshots`), [{ asset_id: 'skill', revision: 1, month: '2027-01', distinct_reusers: 1 }], 'counted in the month the last piece of proof arrived')
})

test('[P36] nobody judges the same sample twice in one trial; another reviewer can', async () => {
  const { w, mei, ren } = await studio()
  await mei.call('register_experiment', await workTrial(mei))
  await register(mei, 'a', { arm: 'W1', sample_alias: '样本甲' }); const second = await register(mei, 'b', { arm: 'W2', user: 'kim', sample_alias: '样本甲', task_class: 'other' })
  await register(mei, 'c', { arm: 'W2', user: 'kim', sample_alias: '样本乙' })
  assert.match(second.notices.join(), /同一个样本也登记在另一组/)
  await result(w, mei, 'a'); assert.equal((await result(w, mei, 'a')).status, 'already_recorded')
  await rejects(result(w, mei, 'b'), 'CONFLICT'); await rejects(result(w, mei, 'b', 'failed'), 'CONFLICT')
  await result(w, ren, 'b'); await result(w, mei, 'c')
  assert.equal((await arm(mei, 'W2')).delivery.passed, 2)
})

test('[P20][P36][P38] strata, blind verdicts, refusals and the environments really used are shown per group, and gaps stay unknown', async () => {
  const { w, mei, zhou, kim } = await studio()
  await mei.call('register_experiment', { ...EXPERIMENT, arms: ['agent', 'other'] })
  const full = await register(mei, '1', { strata: { experience: '新人', language: 'zh', market: 'demo', difficulty: '中', channel: '短视频' } })
  assert.deepEqual([full.strata_missing, full.notices], [[], []])
  assert.deepEqual((await register(mei, '2', { strata: { language: 'zh', difficulty: '高' } })).strata_missing, ['experience', 'market', 'channel'])
  await register(mei, '3', { user: 'kim' }); await register(mei, '4')
  await rejects(register(mei, '1', { strata: { language: 'en' } }), 'CONFLICT'); await rejects(register(mei, '5', { strata: { mood: '好' } }), 'INVALID')
  const { env_id } = await zhou.call('report_model_version', { provider: 'demo', model: 'model-a', model_revision: '1', client: 'codex', client_version: '1', tools_digest: sha256('t'), config_digest: sha256('c'), confidence: 'reported' })
  const u = await use(zhou, { env_id })
  await result(w, mei, '1', 'passed', { use_id: u.use_id, blind: true }); await result(w, mei, '2')
  await rejects(result(w, zhou, '3', 'refused'), 'NOT_FOUND'); await result(w, kim, '3', 'refused')
  const a = await arm(mei)
  assert.deepEqual(a.strata.language, [{ value: 'zh', tasks: 2, delivered: 2 }, { value: null, tasks: 2, delivered: 0 }])
  assert.deepEqual(a.strata.difficulty.map((x: any) => [x.value, x.tasks]), [['中', 1], ['高', 1], [null, 2]])
  assert.deepEqual(a.environments, [{ env_id: null, model: null, client: null, tasks: 3 }, { env_id, model: 'model-a', client: 'codex', tasks: 1 }])
  assert.deepEqual([a.reviews, a.not_counted, a.delivery.total], [{ blind: 1, not_blind: 1 }, { refused: 1, no_result: 1 }, 4], 'a refusal stays in the denominator')
  const limits = async (name: string) => (await mei.call('pilot_summary', { experiment_id: 'exp', arm: name })).limits.join()
  assert.match(await limits('agent'), /不是盲评/); assert.doesNotMatch(await limits('other'), /不是盲评/)
  assert.deepEqual((await arm(mei, 'other')).strata.language, [])
  await mei.call('register_experiment', { ...await workTrial(mei), experiment_id: 'modes' })
  await register(mei, 'm1', { experiment_id: 'modes', arm: 'W1', strata: { difficulty: '高' } }); await register(mei, 'm2', { experiment_id: 'modes', arm: 'W2', user: 'kim', strata: { difficulty: '低' } })
  const m = await mei.call('learning_metrics', { experiment_id: 'modes' })
  assert.deepEqual([m.baseline.strata.difficulty, m.new.strata.difficulty], [[{ value: '高', tasks: 1, delivered: 0 }], [{ value: '低', tasks: 1, delivered: 0 }]], 'unlike groups are seen to be unlike')
  assert.equal(m.baseline.uncertainty.units, 1)
})

test('[P37] intervals come from independent works, not from tasks, and an empty group has none', async () => {
  for (const [rate, units, low, high] of [[0.5, 4, 0.15, 0.85], [0, 10, 0, 0.2775], [1, 10, 0.7225, 1]] as const) { const i = shareInterval(rate, units)!; near(i.low, low); near(i.high, high) }
  assert.deepEqual([shareInterval(null, 5), shareInterval(0.5, 0)], [null, null])
  const { w, mei, ren } = await studio()
  await mei.call('register_experiment', { ...EXPERIMENT, arms: ['agent', 'empty'] })
  await register(mei, '1', { sample_alias: '样本甲' }); await register(mei, '2', { sample_alias: '样本甲', user: 'kim' }); await register(mei, '3', { sample_alias: '样本乙' }); await register(mei, '4', { sample_alias: '样本乙', user: 'kim' })
  await result(w, mei, '1'); await result(w, ren, '2')
  const a = await arm(mei)
  assert.deepEqual([a.reuse, a.uncertainty.reuse.units, a.uncertainty.proven_reuse, a.uncertainty.business_receipts], [{ passed: 2, total: 4, rate: 0.5 }, 2, null, null])
  near(a.uncertainty.reuse.low, 0.0945); near(a.uncertainty.delivery.high, 0.9055)
  assert.deepEqual((await arm(mei, 'empty')).uncertainty, { delivery: null, reuse: null, proven_reuse: null, business_receipts: null })
})

test('[P37] known problems that came back are divided by the tasks that could meet them, and effort by every assigned task', async () => {
  const { w, mei } = await studio(), risk = { risk_types: ['overlap', 'frame_rate'] }
  await mei.call('register_experiment', EXPERIMENT)
  for (const id of ['1', '2']) await register(mei, id, risk)
  await register(mei, '3', { risk_types: [] }); await register(mei, '4')
  await rejects(result(w, mei, '1', 'failed', { issue_types_seen: ['spelling'] }), 'INVALID'); await rejects(result(w, mei, '4', 'failed', { issue_types_seen: [] }), 'INVALID')
  await result(w, mei, '1', 'failed', { issue_types_seen: ['overlap', 'frame_rate'], review_minutes: 10, rework_minutes: 20, confirmation_minutes: 3, evaluation_minutes: 4, maintenance_minutes: 5 })
  let a = await arm(mei)
  assert.deepEqual([a.repeated_problems, a.review_and_rework.minutes_per_task, a.review_and_rework.unknown_tasks], [{ numerator: 1, denominator: 2, unknown: 1, rate: null, uncertainty: null, risk_not_stated: 1 }, null, 3], 'no figure while something is unknown')
  await result(w, mei, '2', 'passed', { issue_types_seen: [], review_minutes: 10, rework_minutes: 0 }); await result(w, mei, '3', 'passed', { review_minutes: 5, rework_minutes: 5 }); await result(w, mei, '4', 'passed', { review_minutes: 10, rework_minutes: 0 })
  a = await arm(mei)
  assert.deepEqual([a.repeated_problems.numerator, a.repeated_problems.denominator, a.repeated_problems.rate, a.repeated_problems.uncertainty.units], [1, 2, 0.5, 2], 'two problems in one task are one task')
  assert.deepEqual([a.review_and_rework.known_minutes, a.review_and_rework.minutes_per_task, a.review_and_rework.uncertainty.units], [60, 15, 4]); assert.ok(a.review_and_rework.uncertainty.low < 15 && a.review_and_rework.uncertainty.high > 15)
  assert.deepEqual([a.effort.confirmation_minutes, a.effort.evaluation_minutes, a.effort.maintenance_minutes, a.effort.rework_minutes], [{ known: 3, unknown_tasks: 3 }, { known: 4, unknown_tasks: 3 }, { known: 5, unknown_tasks: 3 }, { known: 25, unknown_tasks: 0 }], 'listed apart, not added in')
})

test('[P37] handoff: median time to the first independent pass beside what did not succeed, timed out, and the cut-off', async () => {
  const { w, mei } = await studio(), KINDS = ['knowledge', 'skill', 'judgment'], read = async (s: Session) => (await s.call('learning_metrics', { experiment_id: 'exp' }))
  await mei.call('register_experiment', { ...EXPERIMENT, purpose: 'handoff' })
  for (const id of KINDS) await register(mei, id, { method: `asset:${id}@1` })
  assert.deepEqual([(await read(mei)).time_to_first_pass.median_hours, (await read(mei)).time_to_first_pass.not_passed], [null, 3])
  const at = async (hours: number) => { w.clock = new Date(Date.parse('2026-12-24T08:00:00Z') + hours * 3_600_000); return w.session('mei', 'codex', 'studio') }
  await result(w, await at(10), 'knowledge', 'passed', { method_used: 'asset:knowledge@1', completed_at: '2026-12-24T14:00:00Z' })
  const late = await at(30); await result(w, late, 'judgment', 'refused'); await result(w, late, 'skill', 'passed')
  const m = await read(late)
  assert.deepEqual(m.time_to_first_pass, { total: 3, passed: 2, not_passed: 1, passed_at_unknown_time: 0, cut_off: w.clock.toISOString(), timed_out_tasks: 0, median_hours: 30, median_text: '30 小时' })
  assert.deepEqual([m.untested, m.failed, m.uncertainty.units], [['asset:judgment@1'], [], 3], 'declined is not the same as failed')
  await w.sql(`UPDATE opportunity_results SET completed_at=NULL WHERE opportunity_id='skill'`)       // as recorded before the time was kept
  assert.deepEqual([(await read(late)).time_to_first_pass].map((x: any) => [x.passed, x.passed_at_unknown_time, x.median_hours, x.median_text]), [[2, 1, null, '未知']])
})

test('[N5] reporting a use never enters a trial\'s reuse rate by itself, and says so', async () => {
  const { w, mei, zhou } = await studio(), c = await connect(w, mei)
  await mei.call('register_experiment', EXPERIMENT); await register(mei, '1')
  const u = await use(zhou, { delivery: delivery('d-9') }) as any; await deliver(w, c, { event_id: 'n5', delivery_id: 'd-9' })
  assert.match(u.note, /只有事先登记的任务才计入/); assert.deepEqual((await arm(mei)).reuse, { passed: 0, total: 1, rate: 0 })
})

/* ---------- a database with data in it ---------- */
test('the migration applies to a filled database, old rows keep their meaning, and it can be taken back with new rows present', async () => {
  const name = `t_${newId('db').slice(3, 19)}`, u = new URL(adminUrl); u.pathname = '/' + name; const url = u.toString()
  const run = async (at: string, sql: string) => { const c = new pg.Client({ connectionString: at }); await c.connect(); try { return (await c.query(sql)).rows } finally { await c.end() } }
  await run(adminUrl, `CREATE DATABASE ${name}`); after(() => run(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`))
  await migrate(url, 'up')
  const db = new Db(url, 1); await seedDemo(db); await db.close()
  const later = (await run(url, 'SELECT name FROM schema_migrations')).filter((r) => r.name >= '026').length
  await migrate(url, 'down', later)
  await run(url, `INSERT INTO experiments(org_id,experiment_id,purpose,arms,rule_version,observe_from,observe_until,digest,created_by) VALUES ('studio','old','handoff','{a}','r','2026-12-01','2026-12-30','d','user_mei');
    INSERT INTO opportunities(org_id,experiment_id,opportunity_id,arm,user_id,method_ref,sample_alias,task_class,deadline,digest,created_by) VALUES ('studio','old','1','a','user_zhou','asset:skill@1','s','t','2026-12-20','d','user_mei');
    INSERT INTO opportunity_results(org_id,experiment_id,opportunity_id,outcome,author_help,on_time,digest,recorded_by) VALUES ('studio','old','1','passed',false,true,'d','user_mei')`)
  const old = await run(url, 'SELECT * FROM opportunity_results'), strip = ({ completed_at, rework_minutes, confirmation_minutes, evaluation_minutes, issue_types_seen, ...rest }: any) => [rest, [completed_at, rework_minutes, confirmation_minutes, evaluation_minutes, issue_types_seen]]
  await migrate(url, 'up')
  assert.deepEqual((await run(url, 'SELECT * FROM opportunity_results')).map(strip), old.map((r) => [r, [null, null, null, null, null]]))
  assert.deepEqual(await run(url, 'SELECT strata, risk_types FROM opportunities'), [{ strata: {}, risk_types: null }])
  await run(url, `INSERT INTO experiments(org_id,experiment_id,purpose,arms,rule_version,observe_from,observe_until,digest,created_by) VALUES ('studio','new','inheritance','{a}','r','2026-12-01','2026-12-30','d','user_mei');
    INSERT INTO opportunities(org_id,experiment_id,opportunity_id,arm,user_id,sample_alias,task_class,deadline,digest,created_by) VALUES ('studio','old','2','a','user_zhou','s2','t','2026-12-20','d','user_mei');
    INSERT INTO opportunity_results(org_id,experiment_id,opportunity_id,outcome,author_help,on_time,digest,recorded_by) VALUES ('studio','old','2','refused',false,false,'d','user_zhou')`)
  await migrate(url, 'down', later)
  assert.deepEqual((await run(url, 'SELECT outcome FROM opportunity_results ORDER BY opportunity_id')).map((r) => r.outcome), ['passed', 'refused'], 'nothing is lost on the way back')
  await assert.rejects(run(url, `INSERT INTO experiments(org_id,experiment_id,purpose,arms,rule_version,observe_from,observe_until,digest,created_by) VALUES ('studio','x','inheritance','{a}','r','2026-12-01','2026-12-30','d','user_mei')`), /experiments_purpose_check/)
  await migrate(url, 'up')
  assert.equal((await run(url, 'SELECT count(*)::int AS n FROM experiments'))[0]!.n, 2)
})
