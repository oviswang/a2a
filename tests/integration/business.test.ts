import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { drainOutbox } from '#domain/worker.ts'
import { rejects, type Session, type World } from '../harness.ts'
import { connect, deliver, delivery, EVENT, send, use, world } from './business.kit.ts'

const BATCH = { source: 'ledger', batch: 'b-1', method: 'asset:skill@1', currency: 'CNY', definition: 'accepted-cut@1', market: 'demo', cohort: 'same-length', window: { days: 14 }, values: { submitted: 20, accepted: 16, total_minor: 80000, rework_min: 240 } }
const summary = (s: Session, input: object = {}) => s.call('outcome_summary', input)
const flat = (r: any) => r.groups.flatMap((g: any) => g.methods.map((m: any) => ({ currency: g.currency, ...m })))

test('report_use: only versions usable now, own uses only, and reading creates none', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio')
  await rejects(use(zhou, { ref: 'asset:skill@2' }), 'NOT_FOUND')
  await rejects(use(zhou, { ref: 'capability:subtitle@99' }), 'NOT_FOUND')
  await rejects(use(zhou, { ref: 'skill' }), 'INVALID')
  await rejects(use(zhou, { purpose: 'advertising' }), 'PRECONDITION')
  await rejects(use(zhou, { task_alias: '见 /home/zhou/ep7.md' }), 'SENSITIVE_CONTENT')
  await rejects(use(zhou, { env_id: 'env_missing' }), 'NOT_FOUND')
  const [cap] = await w.sql('SELECT capability_id FROM capabilities')
  await use(zhou, { ref: `capability:${cap.capability_id}@1` })
  await rejects(use(zhou, { ref: `capability:${cap.capability_id}@2` }), 'NOT_FOUND')
  const u = await use(zhou)
  assert.deepEqual((await w.sql('SELECT user_id, client_kind FROM uses WHERE use_id=$1', [u.use_id]))[0], { user_id: 'user_zhou', client_kind: 'codex' })
  await rejects(lin.call('give_feedback', { use_id: u.use_id, note: '边界多了一毫秒' }), 'NOT_FOUND')
  await rejects(zhou.call('give_feedback', { use_id: u.use_id, note: 'password: hunter2hunter2' }), 'SENSITIVE_CONTENT')
  await zhou.call('give_feedback', { use_id: u.use_id, note: '边界多了一毫秒', counterexample: { input: [[0, 1000], [999, 2400]], expected: true, observed: false } })
  assert.equal((await w.sql('SELECT export_allowed FROM feedback'))[0].export_allowed, false)
  await w.sql(`UPDATE licenses SET status='revoked' WHERE org_id='studio'`)
  await rejects(use(zhou), 'NOT_FOUND')
  await rejects(use(zhou, { ref: `capability:${cap.capability_id}@1` }), 'NOT_FOUND')
})

test('unit costs are exact: 80000/16 is 50.00 and 81000/18 is 45.00', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.call('record_outcome', BATCH)
  await mei.call('record_outcome', { ...BATCH, batch: 'b-2', method: 'asset:skill@2', values: { submitted: 20, accepted: 18, total_minor: 81000, rework_min: 150 } })
  const r = await summary(mei)
  assert.deepEqual(flat(r).map((m: any) => [m.method, m.cost_per_accepted.amount, m.cost_per_accepted.exact]), [['asset:skill@1', '50.00', true], ['asset:skill@2', '45.00', true]])
  assert.equal(r.comparable, true)
  await mei.call('record_outcome', { ...BATCH, batch: 'b-3', currency: 'JPY', values: { submitted: 3, accepted: 3, total_minor: 1000 } })
  const yen = flat(await summary(mei, { currency: 'JPY' }))[0]
  assert.deepEqual(yen.cost_per_accepted, { amount: '333', currency: 'JPY', exact: false, numerator_minor: 1000, denominator: 3 })
  assert.equal(yen.rework_min, null, 'a value nobody reported stays unknown')
  await rejects((await w.session('zhou', 'codex', 'studio')).call('record_outcome', { ...BATCH, batch: 'b-4' }), 'FORBIDDEN')
  await rejects(mei.call('record_outcome', { ...BATCH, batch: 'b-5', values: { submitted: 1, accepted: 2, total_minor: 1 } }), 'INVALID')
  await rejects(mei.call('record_outcome', { ...BATCH, batch: 'b-6', values: { submitted: 1, accepted: 1, total_minor: 10.5 } }), 'INVALID')
  assert.deepEqual((await summary(await w.session('lin', 'claude_code', 'guild'))).groups, [])
})

test('[T03] reporting a batch twice adds no cost; different content under the same revision conflicts', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  assert.equal((await mei.call('record_outcome', BATCH)).status, 'recorded')
  const before = await summary(mei)
  assert.equal((await mei.call('record_outcome', BATCH)).status, 'already_recorded')
  await Promise.all([mei.call('record_outcome', BATCH), mei.call('record_outcome', BATCH)])
  assert.deepEqual(await summary(mei), before)
  assert.equal(flat(before)[0].total_minor, 80000)
  for (const change of [{ values: { ...BATCH.values, total_minor: 80001 } }, { currency: 'USD' }, { method: 'asset:skill@2' }, { window: { days: 7 } }]) await rejects(mei.call('record_outcome', { ...BATCH, ...change }), 'CONFLICT')
  assert.deepEqual(await summary(mei), before)
})

test('[T04] with no accepted piece the unit cost is null and total spending stays visible', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.call('record_outcome', { ...BATCH, values: { submitted: 5, accepted: 0, total_minor: 32100, rework_min: 60 } })
  const [m] = flat(await summary(mei))
  assert.deepEqual([m.cost_per_accepted, m.cost_unavailable_because, m.total_minor, m.accepted], [null, 'no_accepted_pieces', 32100, 0])
})

test('[T05] different currencies or windows are shown as not comparable and never merged', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.call('record_outcome', BATCH)
  await mei.call('record_outcome', { ...BATCH, batch: 'usd', currency: 'USD' })
  const money = await summary(mei)
  assert.deepEqual([money.comparable, money.differs_in, money.groups.length], [false, ['currency'], 2])
  assert.match(money.comparison_note, /币种不同，不可比，未合并/)
  await mei.call('record_outcome', { ...BATCH, batch: 'short', window: { days: 7 } })
  const all = await summary(mei)
  assert.deepEqual([all.comparable, all.differs_in, all.groups.length], [false, ['currency', 'window'], 3])
  assert.deepEqual(flat(all).map((m: any) => m.total_minor), [80000, 80000, 80000])
  const cny = await summary(mei, { currency: 'CNY' })
  assert.deepEqual([cny.comparable, cny.differs_in, flat(cny).map((m: any) => m.total_minor)], [false, ['window'], [80000, 80000]], 'a different window alone is enough')
  assert.match(cny.comparison_note, /不可比，未合并/)
  assert.equal(JSON.stringify(all).includes('160000') || JSON.stringify(all).includes('240000'), false)
  await mei.call('record_outcome', { ...BATCH, batch: 'b-2' })
  assert.equal(flat(await summary(mei, { currency: 'CNY' })).find((m: any) => m.total_minor === 160000)?.accepted, 32, 'like with like does add up')
})

test('[T11] a causal conclusion attached to a batch is dropped; the report shows observations and their limits', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), claim = '新技能让成本下降了百分之十'
  const r = await mei.call('record_outcome', { ...BATCH, claim })
  assert.equal(r.claim.stored, false)
  await mei.call('record_outcome', { ...BATCH, batch: 'b-2', method: 'asset:skill@2', values: { submitted: 20, accepted: 18, total_minor: 81000 }, claim })
  const s = await summary(mei)
  assert.equal(s.kind, 'observation')
  assert.match(s.limits, /观察结果.*不能证明/)
  assert.equal(JSON.stringify(s).includes(claim), false)
  assert.equal(JSON.stringify(await Promise.all(['batches', 'observations', 'audit_log', 'idempotency'].map((t) => w.sql(`SELECT * FROM ${t}`)))).includes(claim), false)
  assert.equal(flat(s).length, 2, 'the figures themselves are kept')
})

test('[D08] two currencies, one with nothing accepted: shown apart, null unit cost, failed spending kept', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.call('record_outcome', BATCH)
  await mei.call('record_outcome', { ...BATCH, batch: 'usd', currency: 'USD', values: { submitted: 4, accepted: 0, total_minor: 9900, rework_min: 30 } })
  const r = await summary(mei), by = Object.fromEntries(flat(r).map((m: any) => [m.currency, m]))
  assert.equal(r.groups.length, 2)
  assert.equal(by.CNY.cost_per_accepted.amount, '50.00')
  assert.deepEqual([by.USD.cost_per_accepted, by.USD.total_minor, by.USD.submitted], [null, 9900, 4])
  assert.equal(r.comparable, false)
})

test('[N21] a late correction replaces the figures, and the old report can be reproduced', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.call('record_outcome', BATCH)
  w.advance(60)
  const old = await summary(mei)
  w.advance(60)
  const fixed = { ...BATCH, values: { submitted: 20, accepted: 15, total_minor: 90000, rework_min: 300 } }
  await rejects(mei.call('record_outcome', fixed), 'CONFLICT')
  assert.deepEqual([(await mei.call('record_outcome', { ...fixed, revision: 2 }))].map((x: any) => [x.status, x.supersedes]), [['corrected', 1]])
  const now = flat(await summary(mei))[0]
  assert.deepEqual([now.total_minor, now.accepted, now.cost_per_accepted.amount], [90000, 15, '60.00'], 'only the latest revision counts')
  assert.deepEqual(await summary(mei, { as_of: old.as_of }), old)
  assert.equal((await mei.call('record_outcome', BATCH)).status, 'already_recorded', 'a late replay of revision 1 changes nothing')
  assert.equal(flat(await summary(mei))[0].total_minor, 90000)
  assert.deepEqual((await w.sql(`SELECT revision, value::int, supersedes FROM observations WHERE metric='total_minor' ORDER BY revision`)), [{ revision: 1, value: 80000, supersedes: null }, { revision: 2, value: 90000, supersedes: 1 }])
  await rejects(summary(mei, { as_of: '2030-01-01T00:00:00Z' }), 'INVALID')
})

test('a piece listed in several batches or revisions counts once, while every batch keeps its cost', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  await deliver(w, c, { event_id: 'o-1', delivery_id: 'd-1' })
  const batch = (id: string, deliveries: object[], extra: object = {}) => mei.call('record_outcome', { ...BATCH, batch: id, values: { submitted: deliveries.length, accepted: deliveries.length, total_minor: 5000 }, deliveries, ...extra })
  await batch('b1', [delivery('d-1')]); await batch('b2', [delivery('d-1')])
  const read = async () => { const [m] = flat(await summary(mei)); return [m.submitted, m.accepted, m.total_minor, m.cost_per_accepted?.amount ?? null, m.repeated_pieces] }
  assert.deepEqual(await read(), [1, 1, 10_000, '100.00', 1])
  assert.match(flat(await summary(mei))[0].notes.join(), /1 件成品在多个批次里重复出现/)
  // A reworked piece is the same piece; what was said about its latest listed revision decides.
  await batch('b3', [delivery('d-1', 2), delivery('d-2')])
  assert.deepEqual(await read(), [2, null, 15_000, null, 2], 'no receipt for revision 2 yet')
  await deliver(w, c, { event_id: 'o-2', delivery_id: 'd-1', revision: 2 }); await deliver(w, c, { event_id: 'o-3', delivery_id: 'd-2' })
  assert.deepEqual(await read(), [2, 2, 15_000, '75.00', 2])
  await deliver(w, c, { event_id: 'o-4', delivery_id: 'd-1', revision: 2, source_revision: 2, status: 'withdrawn' })
  assert.deepEqual(await read(), [2, 1, 15_000, '150.00', 2], 'an accepted older revision does not stand in for it')
  // The same piece id in another project is another piece. A batch without a list cannot be compared, and the answer says so.
  await batch('b4', [delivery('d-1', 1, 'elsewhere')])
  assert.equal((await read())[0], 3)
  await mei.call('record_outcome', { ...BATCH, batch: 'b5', values: { submitted: 4, accepted: 3, total_minor: 1000 } })
  assert.equal((await read())[0], 7)
  assert.match(flat(await summary(mei))[0].notes.join(), /1 个批次没有列出成品，无法核对是否重复/)
})

test('a counterexample or a named problem reaches the maintainers as an issue; a plain note is only readable', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const say = async (s: Session, extra: object) => s.call('give_feedback', { use_id: (await use(s)).use_id, note: '相接的两句被判成重叠', ...extra })
  const plain = await say(zhou, { note: '这次很顺利' })
  assert.equal(plain.issue_id, null)
  assert.deepEqual([(await mei.call('list_issues')).issues, (await zhou.call('my_feedback_receipts')).receipts], [[], []])

  const counterexample = { input: [[0, 1000], [1000, 1800]], expected: false, observed: true }
  const one = await say(zhou, { counterexample }), named = await say(zhou, { issue_type: 'boundary_false_positive' }), again = await say(await w.session('lin', 'claude_code', 'studio'), { issue_type: 'boundary_false_positive' })
  assert.equal(again.issue_id, named.issue_id); assert.notEqual(one.issue_id, named.issue_id)
  assert.notEqual((await say(zhou, { counterexample: { ...counterexample, input: '别的问题' } })).issue_id, one.issue_id, 'unrelated complaints stay apart')
  assert.deepEqual((await zhou.call('my_feedback_receipts')).receipts.map((r: any) => r.issue_id).includes(one.issue_id), true)
  const issue = (await mei.call('list_issues')).issues.find((i: any) => i.issue_id === one.issue_id)
  assert.deepEqual([issue.target, issue.severity, issue.attempts[0].evidence], ['asset:skill@1', 'normal', { reproducer_ref: `feedback:${one.feedback_id}` }])
  assert.equal(JSON.stringify(await w.sql('SELECT * FROM learning_events')).includes('相接'), false, 'the text stays in one place')
  assert.equal(JSON.stringify((await mei.call('list_issues')).issues).includes('use_'), false, 'a use_id would let a maintainer find out whose it is through record_result')
  await rejects(say(zhou, { issue_type: 'conflict' }), 'INVALID')

  const [read] = (await mei.call('list_feedback', { feedback_id: one.feedback_id })).feedback
  assert.deepEqual([read.note, read.counterexample, read.ref, read.issue_id, read.issue_status], ['相接的两句被判成重叠', counterexample, 'asset:skill@1', one.issue_id, 'open'])
  assert.equal(JSON.stringify(await mei.call('list_feedback')).includes('zhou'), false, 'nobody is named')
  await rejects(zhou.call('list_feedback'), 'FORBIDDEN')
  assert.deepEqual((await (await w.session('lin', 'claude_code', 'guild')).call('list_feedback')).feedback, [])
  const seen: string[] = []
  let cursor: string | undefined
  do { const r = await mei.raw('list_feedback', { limit: 2, ...(cursor ? { cursor } : {}) }); seen.push(...r.data.feedback.map((f: any) => f.feedback_id)); cursor = r.next_cursor } while (cursor)
  assert.deepEqual([seen.length, new Set(seen).size], [5, 5])
  await rejects(mei.call('list_feedback', { cursor: 'nonsense' }), 'INVALID')

  // Feedback about a capability goes only to maintainers who may see every part it requires.
  const cap = await zhou.call('report_use', { explicit: true, ref: 'capability:subtitle-check@1', purpose: 'internal_production', task_alias: '第八集' })
  await zhou.call('give_feedback', { use_id: cap.use_id, note: '提到了资料里的限定内容' })
  const about = async () => (await mei.call('list_feedback', { ref: 'capability:subtitle-check@1' })).feedback.length
  assert.equal(await about(), 1)
  await w.sql(`ALTER TABLE asset_versions DISABLE TRIGGER freeze_body; UPDATE asset_versions SET scope='restricted' WHERE org_id='studio' AND asset_id='knowledge' AND author_id<>'user_mei'; ALTER TABLE asset_versions ENABLE TRIGGER freeze_body`)
  assert.equal(await about(), 0)
})

test('a reviewer may register a trial of a version under review, and nobody else can use it', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), kim = (await w.join('kim', 'studio'), await w.session('kim', 'codex', 'studio'))
  const candidate = { ref: 'asset:skill@2', purpose: 'internal_review' }, whole = { ref: 'capability:subtitle-check@2', purpose: 'internal_review' }
  for (const ref of [candidate, whole]) { await rejects(use(zhou, ref), 'NOT_FOUND'); await rejects(use(kim, ref), 'NOT_FOUND') }
  const grant = (id: string, actions: string) => w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,created_by) VALUES ('studio',$1,'skill',2,'user_kim',$2,'review','user_mei')`, [id, actions])
  await grant('g1', '{read}')
  await rejects(use(kim, candidate), 'NOT_FOUND')
  await grant('g2', '{read,review}')
  for (const ref of [candidate, whole]) assert.equal((await kim.call('report_use', { explicit: true, task_alias: '试用', ...ref })).trial, true)
  await rejects(use(kim, { ...candidate, purpose: 'internal_production' }), 'NOT_FOUND')
  assert.equal((await kim.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_review', task_alias: '对照' })).trial, false)
  await w.sql(`UPDATE licenses SET purposes='{internal_production}' WHERE org_id='studio'`)
  await rejects(use(kim, candidate), 'PRECONDITION')
  await w.sql(`UPDATE licenses SET status='revoked' WHERE org_id='studio'`)
  await rejects(use(kim, candidate), 'NOT_FOUND')
})

test('closing detail export takes effect at once for existing exports', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  await mei.call('record_outcome', { ...BATCH, detail_export_allowed: true })
  const epoch = async () => (await w.sql(`SELECT rights_epoch::int AS e FROM orgs WHERE id='studio'`))[0].e, before = await epoch()
  await mei.call('record_outcome', { ...BATCH, revision: 2, detail_export_allowed: false })
  assert.equal(await epoch(), before + 1)
})

const CSV = 'event_id,project,delivery_id,revision,source_revision,status,review_ref\n'
test('import: preview reports rows and rules, never values', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  const preview = (content: string, format = 'csv') => mei.call('import_preview', { connector_id: c.id, format, content })
  for (const [row, rule] of [
    ['=HYPERLINK("http://x"),story,d,1,1,accepted,r', 'unreadable'], ['"=1+1",story,d,1,1,accepted,r', 'formula'], ['+1,story,d,1,1,accepted,r', 'formula'], ['-1,story,d,1,1,accepted,r', 'formula'], ['@SUM,story,d,1,1,accepted,r', 'formula'],
    ['e,story,https://x.test/a,1,1,accepted,r', 'url'], ['e,story,UEsDBBQAAAAI,1,1,accepted,r', 'nested'], ['e,story,"{""a"":1}",1,1,accepted,r', 'nested'],
    ['e,story,d,1,1,great,r', 'invalid'], ['e,story,d,0,1,accepted,r', 'invalid'], ['e,story,d,1,,accepted,r', 'missing'], ['e,story,d,1,1,accepted', 'uneven_rows'],
  ] as const) {
    const p = await preview(CSV + row + '\n')
    assert.equal(p.can_commit, false, row)
    assert.equal(p.errors[0].rule, rule, row)
  }
  assert.equal((await preview('event_id,secret_note\ne,private\n')).errors.some((e: any) => e.rule === 'unknown_field'), true)
  assert.equal(JSON.stringify(await preview('event_id,secret_note\ne,private\n')).match(/secret_note|private/), null)
  assert.equal((await preview(JSON.stringify([{ ...EVENT, extra: { deep: 1 } }]), 'json')).errors[0].rule, 'nested')
  assert.equal((await preview(CSV + 'e,story,d,1,1,accepted,r\n'.repeat(1001))).errors[0].rule, 'too_many_rows')
  await rejects(preview('x'.repeat(300_000)), 'INVALID')

  assert.deepEqual(await w.sql('SELECT * FROM receipt_events'), [])
})

test('import commit: a person confirms, then all rows or none, under the same rules as live events', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  const preview = (rows: string[]) => mei.call('import_preview', { connector_id: c.id, format: 'csv', content: CSV + rows.join('\n') })
  const receipts = async () => (await w.sql('SELECT count(*)::int AS n FROM receipt_events'))[0].n
  await deliver(w, c)
  const p = await preview(['e-17,story,d-07,1,1,accepted,r-2', 'i-1,story,d-10,1,1,accepted,r-3', 'i-1,story,d-10,1,1,accepted,r-3', 'i-2,story,d-11,1,1,rejected,', 'i-3,elsewhere,d-12,1,1,accepted,r-4'])
  assert.deepEqual([p.can_commit, p.counts], [true, { rows: 5, ready: 2, duplicate: 2, unmapped_project: 1, errors: 0 }])
  assert.equal(await receipts(), 1, 'a preview writes no receipt')
  assert.deepEqual(await mei.confirmed('import_commit', { import_id: p.import_id }), { import_id: p.import_id, status: 'committed', stored: 2, duplicate: 0 })
  await drainOutbox(w.env)
  assert.deepEqual((await mei.call('get_deliveries')).deliveries.map((d: any) => [d.delivery_id, d.status]), [['d-07', 'accepted'], ['d-10', 'accepted'], ['d-11', 'rejected']])
  await rejects(mei.call('import_commit', { import_id: p.import_id }), 'CONFLICT')

  const clash = await preview(['j-1,story,d-20,1,1,accepted,r', 'j-2,story,d-21,1,1,accepted,r'])
  const pending = await mei.call('import_commit', { import_id: clash.import_id })
  assert.equal((await send(w, c, { event_id: 'j-2', delivery_id: 'd-21', status: 'rejected', review_ref: 'r' })).status, 202)
  await mei.approve(pending.intent_id)
  const before = await receipts()
  await rejects(mei.call('import_commit', {}, { intentId: pending.intent_id }), 'CONFLICT')
  assert.equal(await receipts(), before, 'one conflicting row stops all of them')
  const late = await preview(['k-1,story,d-30,1,1,accepted,r'])
  await mei.call('set_connector_state', { connector_id: c.id, action: 'revoke' })
  await rejects(mei.call('import_commit', { import_id: late.import_id }), 'PRECONDITION')
  await rejects((await w.session('lin', 'claude_code', 'studio')).call('import_preview', { connector_id: c.id, format: 'csv', content: CSV }), 'FORBIDDEN')
})

test('committing an import waits for a revocation without holding the import, so revoking never deadlocks', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  const p = await mei.call('import_preview', { connector_id: c.id, format: 'csv', content: CSV + 'z-1,story,d-40,1,1,accepted,r' })
  const asked = await mei.call('import_commit', { import_id: p.import_id })
  await mei.approve(asked.intent_id)
  // The order set_connector_state takes its locks in: first the connector, then its imports.
  const revoking = new pg.Client({ connectionString: w.url }); await revoking.connect()
  await revoking.query('BEGIN'); await revoking.query('SELECT 1 FROM connector_grants WHERE connector_id=$1 FOR UPDATE', [c.id])
  const commit = mei.call('import_commit', {}, { intentId: asked.intent_id }).then(() => 'committed', (e) => e.code)
  try {
    for (let i = 0; i < 100 && !(await revoking.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`)).rowCount; i++) await sleep(20)
    await revoking.query('SELECT 1 FROM imports WHERE import_id=$1 FOR UPDATE NOWAIT', [p.import_id])
    await revoking.query(`UPDATE connector_grants SET status='revoked', epoch=epoch+1 WHERE connector_id=$1`, [c.id])
    await revoking.query(`UPDATE imports SET status='discarded', rows=NULL WHERE import_id=$1`, [p.import_id])
    await revoking.query('COMMIT')
  } finally { await revoking.end() }
  assert.equal(await commit, 'PRECONDITION')
  assert.deepEqual(await w.sql('SELECT * FROM receipt_events'), [])
})
