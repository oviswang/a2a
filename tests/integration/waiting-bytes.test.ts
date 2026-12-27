/** The hourly measuring also counts what waits for a yes and what is kept to answer a repeated call. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { measureStorage } from '#core/usage.ts'
import { world } from '../harness.ts'

test('rows of single people count for their organization, and no other one learns of them', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'codex', 'guild')
  const n = async (s: typeof mei, org: string) => { await measureStorage(w.env, org); return (await s.call('get_org_usage')).stored_bytes as number }
  const own = await n(mei, 'studio'), other = await n(lin, 'guild')
  await mei.call('report_use', { explicit: true, ref: 'asset:skill@1', task_alias: 't', purpose: 'internal_production' }) // leaves one kept answer
  await w.sql(`INSERT INTO idempotency SELECT (jsonb_populate_record(i, jsonb_build_object('key', 'long-1', 'response', jsonb_build_object('x', (SELECT string_agg(md5(g::text), '') FROM generate_series(1, 5000) g))))).* FROM idempotency i WHERE i.org_id='studio' LIMIT 1`)
  const rows = await w.sql(`SELECT count(*)::int AS n FROM idempotency WHERE key='long-1'`); assert.equal(rows[0].n, 1)
  assert.ok(await n(mei, 'studio') - own > 50_000); assert.ok(await n(lin, 'guild') - other < 5_000)
})
