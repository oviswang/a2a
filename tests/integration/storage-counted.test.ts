/** The storage limit holds between two measurings: what is written counts at once, and the measuring puts it right. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { measureStorage } from '#core/usage.ts'
import { ingestReceipt } from '#domain/receipts.ts'
import { previewStep, takeStep } from '#domain/act.ts'
import { UsageMeter } from '#service/usage.ts'
import { rejects } from '../harness.ts'
import { connect, send, world } from './business.kit.ts'

const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'codex', 'guild'), MB = 1024 * 1024
after(() => { delete w.env.storageLimit })
const held = async () => (await mei.call('get_org_usage')).stored_bytes as number
/** A made-up batch whose list of pieces nothing can compress. */
const batch = (n: number, pieces = 1000) => ({ source: 'ledger', batch: `b-${n}`, method: 'asset:skill@1', currency: 'CNY', definition: 'accepted-cut@1', market: 'demo', cohort: 'c', window: { days: 7 }, values: { submitted: pieces, accepted: pieces, total_minor: 1, rework_min: 1 },
  deliveries: Array.from({ length: pieces }, () => ({ project: 'story', delivery_id: randomBytes(30).toString('hex'), revision: 1 })) })

test('an organization that writes on without a pause is stopped near its limit, and others are not', async () => {
  await measureStorage(w.env, 'studio'); const before = (await held()); w.env.storageLimit = before + MB
  let done = 0; for (; done < 60; done++) { const e = await mei.call('record_outcome', batch(done)).then(() => undefined, (e) => e); if (e) { assert.equal(e.code, 'QUOTA'); break } }
  assert.ok(done > 2 && done < 60, `${done} batches`)
  const real = (await w.sql(`SELECT sum(pg_column_size(t.*))::int AS n FROM batch_deliveries t`))[0].n; assert.ok(real < 1.3 * MB, `${real} bytes`); assert.ok(real > 0.3 * MB, `${real} bytes: counted far too much`)
  assert.ok(await lin.call('report_use', { explicit: true, ref: 'asset:skill@1', task_alias: 't', purpose: 'internal_production' }))
  await mei.call('list_members')
  // What is refused adds nothing, and the measuring says what is really there.
  const full = await held(); await rejects(mei.call('record_outcome', batch(99)), 'QUOTA'); assert.equal(await held(), full)
  await measureStorage(w.env, 'studio'); assert.ok(await held() <= full, 'counted at least what is stored')
})

test('what is counted is about what is stored, also where a call says little and much is kept', async () => {
  w.env.storageLimit = 1000 * MB; const measured = async () => { await measureStorage(w.env, 'studio'); return held() }, before = await measured(), short = batch(150)
  await mei.call('record_outcome', { ...short, source: 's'.repeat(70), batch: 'b'.repeat(70), deliveries: short.deliveries.map((d, i) => ({ ...d, delivery_id: `d${i}` })) })
  const counted = await held() - before, real = await measured() - before; assert.ok(counted >= real && counted < 1.6 * real, `${counted} counted, ${real} stored`)
})

test('a day later the count goes on from what was there', async () => {
  w.env.storageLimit = 1000 * MB; const before = await held(); w.advance(24 * 60)
  const zoe = await w.session('mei', 'claude_code', 'studio'); await zoe.call('record_outcome', batch(200, 100))
  assert.ok((await zoe.call('get_org_usage')).stored_bytes > before)
})

test('writes at the same moment are all counted', async () => {
  const s = await w.session('mei', 'claude_code', 'studio'), n = async () => (await s.call('get_org_usage')).stored_bytes as number, before = await n()
  await Promise.all(Array.from({ length: 8 }, (_, i) => s.call('record_outcome', batch(300 + i, 200)))); assert.ok(await n() - before > 8 * 200 * 60, `${await n() - before}`)
})

test('a step on a page and an event of a business system count too, and stop at the limit', async () => {
  const s = await w.session('mei', 'claude_code', 'studio'), n = async () => (await s.call('get_org_usage')).stored_bytes as number, c = await connect(w, s)
  const invite = async (email: string) => { const input = { email, permissions: ['member'] }, { digest } = await previewStep(w.env, 'user_mei', 'studio', 'invite_member', input); return takeStep(w.env, 'user_mei', 'studio', 'invite_member', input, { seen: digest, once: `once-${email.slice(0, 1)}-0123456789` }) }
  let before = await n(); await invite('a@demo.invalid'); assert.ok(await n() > before)
  before = await n(); assert.equal((await send(w, c)).status, 202); assert.ok(await n() > before)
  w.env.storageLimit = 1; await rejects(invite('b@demo.invalid'), 'QUOTA')
  const r = await send(w, c, { event_id: 'e-late' }); assert.deepEqual([r.status, r.body['code'], r.body['retryable']], [503, 'UNAVAILABLE', true], 'the sender keeps it and tries again')
  assert.equal((await ingestReceipt(w.env, { connectorId: c.id, headers: {}, rawBody: Buffer.from('{}') })).status, 401, 'nobody else is told')
  w.env.storageLimit = 1000 * MB; assert.equal((await send(w, c, { event_id: 'e-late' })).status, 202)
})

test('one that is counted as full is measured again after minutes, not after an hour', async () => {
  const s = await w.session('mei', 'claude_code', 'studio'), usage = new UsageMeter(w.env), n = async () => (await s.call('get_org_usage')).stored_bytes as number
  usage.add('studio', 1); await usage.flush(); const real = await n()
  const wrong = () => w.sql(`UPDATE org_usage SET used=used+$1 WHERE org_id='studio' AND bucket='stored_bytes'`, [2000 * MB]); await wrong()
  usage.add('studio', 1); await usage.flush(3600_000, 5 * 60_000); assert.ok(await n() > 1000 * MB, 'not at once')
  usage.add('studio', 1); await usage.flush(3600_000, 0); assert.ok(await n() < real + MB)
  usage.add('studio', 0); await usage.flush(3600_000, 0); assert.equal((await w.sql(`SELECT sum(used)::int AS n FROM org_usage WHERE org_id='studio' AND bucket='requests'`))[0].n, 3)
})
