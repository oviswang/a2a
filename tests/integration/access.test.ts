import test from 'node:test'
import assert from 'node:assert/strict'
import { world } from '../harness.ts'
import { drainOutbox } from '#domain/worker.ts'

test('asset_access: status, license, expiry and restriction are decided per person, right now', async () => {
  const w = await world()
  const look = (user: string, trusted = true, now = w.clock) => w.env.db.tx({ user: `user_${user}`, org: 'studio' }, async (tx): Promise<Record<string, any>> =>
    Object.fromEntries((await tx.rows('SELECT * FROM asset_access($1,$2,$3)', [`user_${user}`, trusted, now])).map((r) => [`${r['asset_id']}@${r['revision']}`, r])))
  const zhou = await look('zhou')
  assert.equal(zhou['skill@1'].usable, true)
  assert.deepEqual([zhou['skill@2'].can_see, zhou['skill@2'].usable], [false, false], 'candidates are hidden from ordinary members')
  assert.deepEqual([(await look('mei'))['skill@2'].can_review, (await look('mei'))['skill@2'].reason], [true, 'status_candidate'])
  assert.equal((await look('zhou', true, new Date('2027-05-01T00:00:00Z')))['resource@1'].usable, false, 'resource expires with its date')
  await w.sql(`INSERT INTO assets VALUES ('studio','secret','skill','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status) VALUES ('studio','secret',1,'skill','t','user_mei','mei','restricted','r','studio-internal-demo','{}','d','verified')`)
  assert.equal((await look('zhou'))['secret@1'].can_see, false)
  await w.sql(`INSERT INTO grants VALUES ('studio','g1','secret',NULL,'user_zhou','{read}','review',NULL,1,'active','user_mei')`)
  assert.equal((await look('zhou'))['secret@1'].can_read, true)
  assert.equal((await look('zhou'))['secret@1'].can_download, false)
  assert.equal((await look('zhou', false))['secret@1'].can_see, false, 'untrusted sessions never see restricted versions')
  await w.sql(`UPDATE licenses SET status='revoked' WHERE org_id='studio'`)
  assert.equal(Object.values(await look('mei')).some((r: any) => r.can_read || r.usable || r.can_export), false)
})

test('outbox: a job without a handler retries and is then parked for a person', async () => {
  const w = await world()
  await w.sql(`INSERT INTO outbox(org_id,topic,event_key) VALUES ('studio','nope','k')`)
  for (let i = 0; i < 5; i++) { await drainOutbox(w.env); await w.sql(`UPDATE outbox SET next_at=now()-interval '1 second'`) }
  assert.deepEqual(await w.sql('SELECT status, attempts, last_error_code FROM outbox'), [{ status: 'manual_review', attempts: 5, last_error_code: 'NO_HANDLER' }])
})
