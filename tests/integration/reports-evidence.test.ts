/** Produces what reports/decision.md and reports/receipts.csv say. Synthetic organizations and content only: nothing here is evidence from real people. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { KINDS } from '#contracts/kinds.ts'
import { drainOutbox } from '#domain/worker.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { rejects } from '../harness.ts'
import { accept, arrangeRecords, LICENSE, markVerified, share, submit, world } from './assets-fixtures.ts'
import { connect, send } from './business.kit.ts'

test('every kind can be written, found, reused, exported and withdrawn, one by one', async () => {
  const w = await world(); await arrangeRecords(w)
  await w.sql('UPDATE batches SET detail_export_allowed=true')                               // without it the outcome stays behind, together with its figures
  const lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'claude_code', 'studio'), zhou = await w.session('zhou', 'codex', 'studio')
  const refs = new Map<string, string>(), found = async (kind: string) => (await zhou.call('search_assets', { query: '示例', kinds: [kind], limit: 50 })).items.map((x: any) => x.ref).includes(refs.get(kind))
  for (const kind of KINDS) {
    const { ref } = await accept(mei, (await submit(lin, share(kind))).submission_id)
    await markVerified(w, ref)                                                              // stands in for the review other tests walk through
    refs.set(kind, ref)
    assert.equal((await zhou.call('get_version', { ref })).kind, kind)
    assert.match((await zhou.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_review', task_alias: `试用 ${kind}` })).use_id, /./, kind)
  }
  for (const kind of refs.keys()) assert.ok(await found(kind), `${kind} is found`)
  const { export_id } = await mei.confirmed('request_export', { scope: 'all' }); await drainOutbox(w.env)
  const { body } = await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', export_id)).ticket)
  const inside = verifyExport(body, 'studio').manifest.versions.map((v: any) => `${v.asset_id}@${v.revision}`)
  for (const [kind, ref] of refs) assert.ok(inside.includes(ref), `${kind} is exported`)
  await mei.call('manage_license', { action: 'revoke', license_id: LICENSE })
  for (const [kind, ref] of refs) {
    await rejects(zhou.call('get_version', { ref }), 'NOT_FOUND'); assert.equal(await found(kind), false, `${kind} is withdrawn`)
    await rejects(zhou.call('report_use', { explicit: true, ref: `asset:${ref}`, purpose: 'internal_review', task_alias: '再次使用' }), 'NOT_FOUND')
  }
  await rejects(issueTicket(w.env, 'user_mei', export_id), 'CONFLICT')                    // the older package is void
})

const COLUMNS = ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status', 'review_ref'] as const
test('reports/receipts.csv holds exactly what the service answered to these synthetic events', async () => {
  const [head = '', ...lines] = readFileSync(new URL('../../reports/receipts.csv', import.meta.url), 'utf8').trim().split('\n')
  const rows = lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [head.split(',')[i]!, v])) as Record<string, string>)
  assert.ok(rows.length >= 6)
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  for (const r of rows) {
    const e = Object.fromEntries(COLUMNS.map((k) => [k, k.endsWith('revision') ? Number(r[k]) : r[k]]))
    const a = await send(w, r['signature'] === 'valid' ? c : { id: c.id, secret: 'not-the-key' }, e); await drainOutbox(w.env)
    const stored = await w.sql('SELECT state FROM receipt_events WHERE event_id=$1', [r['event_id']]), now = (await mei.call('get_deliveries')).deliveries.find((d: any) => d.delivery_id === r['delivery_id'] && d.revision === Number(r['revision']))
    assert.deepEqual([r['http_status'], r['stored_event_state'], r['delivery_state_after']], [String(a.status), stored[0]?.state ?? 'none', now?.status ?? 'none'], `row ${r['seq']}`)
  }
})
