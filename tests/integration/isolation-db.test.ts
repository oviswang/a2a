import test from 'node:test'
import assert from 'node:assert/strict'
import { world } from '../harness.ts'

test('row level security: a scope sees only its own org, and no scope sees nothing', async () => {
  const w = await world()
  const count = (org: string | null) => w.env.db.tx({ user: 'user_lin', org }, async (tx) => (await tx.rows('SELECT DISTINCT org_id FROM asset_versions')).map((r) => r['org_id']))
  assert.deepEqual(await count('studio'), ['studio'])
  assert.deepEqual(await count('guild'), ['guild'])
  assert.deepEqual(await count(null), [])
  await assert.rejects(w.env.db.tx({ user: 'user_lin', org: 'guild' }, (tx) => tx.run(`INSERT INTO nodes VALUES ('studio','asset','x',1)`)), /row-level security/)
  await assert.rejects(w.env.db.tx({ user: 'user_lin', org: 'studio' }, (tx) => tx.run(`UPDATE asset_versions SET payload='{}'`)), /immutable/)
})

test('every table that has org_id forces row level security', async () => {
  const w = await world()
  assert.deepEqual(await w.sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='org_id' WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace AND NOT c.relforcerowsecurity`), [])
})
