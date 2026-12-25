/** One organization, person or address must not use up the one instance for the others. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { drainOutbox } from '#domain/worker.ts'
import { DEFAULT_LIMITS } from '#service/config.ts'
import { cleanUp, startJobs, sweepExpired } from '#service/jobs.ts'
import { Limiter, network, Turns } from '#service/limits.ts'
import { startTestService } from '#service/testing.ts'
import { UsageMeter } from '#service/usage.ts'
import { control } from '../../scripts/service-control.ts'
import { world } from '../harness.ts'

const settle = () => new Promise((r) => setTimeout(r, 20))
const w = await world()
const started: { close(): Promise<void> }[] = []; after(async () => { for (const s of started) await s.close() })
const service = async (o: Parameters<typeof startTestService>[1]) => { const s = await startTestService(w, o); started.push(s); return s }

test('an organization gets four turns at a time, waits in line for more, and never holds up another one', async () => {
  const t = new Turns(4, 3), done: string[] = [], open: (() => void)[] = []
  const work = (org: string, name: string) => t.run(org, async () => { await new Promise<void>((r) => open.push(r)); done.push(name) })
  const a = Array.from({ length: 7 }, (_, i) => work('a', `a${i}`)); await settle(); assert.equal(open.length, 4)
  await assert.rejects(work('a', 'a7'), { code: 'QUOTA' })                      // the line is full
  const b = work('b', 'b0'); await settle(); assert.equal(open.length, 5, 'b starts at once')
  open[4]!(); await b; assert.deepEqual(done, ['b0'])
  for (let i = 0; i < 8; i++) { open[i]?.(); await settle() }
  await Promise.all(a); assert.deepEqual(done.slice(1), ['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6']); assert.equal(t.size, 0, 'nothing is left behind')
  await assert.rejects(t.run('a', async () => { throw new Error('x') })); assert.equal(t.size, 0, 'a failure gives the place back')
})

test('while one organization waits for the database with all it may use, another is served', async () => {
  const s = await service({}), [mei, lin] = [await s.authorize({ user: 'mei', clientName: 'A', singleOrg: 'studio' }), await s.authorize({ user: 'lin', clientName: 'B', singleOrg: 'guild' })]
  const blocker = await w.admin.connect()
  try {
    // Every call of studio stops here, as it would behind one heavy query of its own.
    await blocker.query('BEGIN'); await blocker.query(`SELECT 1 FROM orgs WHERE id='studio' FOR UPDATE`)
    const stuck = Array.from({ length: 20 }, () => s.http(mei.accessToken, 'invite_member', { input: { email: 'x@demo.invalid' } })); await new Promise((r) => setTimeout(r, 300))
    const began = Date.now(); assert.equal((await s.http(lin.accessToken, 'list_members')).status, 200); assert.ok(Date.now() - began < 5_000)
    await blocker.query('COMMIT'); assert.ok((await Promise.all(stuck)).every((r) => r.status < 500))
  } finally { blocker.release() }
})

test('a person has twice the budget of one connection, however many connections they open', async () => {
  const s = await service({ limits: { connection: 3, org: 1000, ip: 100_000 } }), c = []
  for (const n of ['A', 'B', 'C']) c.push(await s.authorize({ user: 'mei', clientName: n, singleOrg: 'studio' }))
  const zhou = await s.authorize({ user: 'zhou', clientName: 'Z', singleOrg: 'studio' })
  for (const x of c.slice(0, 2)) for (let i = 0; i < 3; i++) assert.equal((await s.http(x.accessToken, 'whoami')).status, 200)
  assert.equal((await s.http(c[2]!.accessToken, 'whoami')).status, 429); assert.equal((await s.http(zhou.accessToken, 'whoami')).status, 200)
  const told = w.logs.map((l) => JSON.parse(l)).filter((l) => l.event === 'limit.reached')
  assert.deepEqual(told, [{ event: 'limit.reached', limit: 'person', org_id: 'studio' }])
  await s.http(c[2]!.accessToken, 'whoami'); assert.equal(w.logs.filter((l) => l.includes('limit.reached')).length, 1, 'one line a minute, not one for each refusal')
})

test('a hosted client with many people behind one address: renewing has room, guessing does not, and registering is its own budget', async () => {
  const s = await service({ limits: { connection: 1000, org: 1000, ip: 12 } }), c = await s.authorize({ user: 'mei', clientName: 'Hosted', singleOrg: 'studio' })
  let refresh = c.refreshToken
  for (let i = 0; i < 20; i++) {
    const r = await s.token({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: refresh }); assert.equal(r.status, 200, `renewal ${i}`)
    refresh = r.body['refresh_token'] ?? refresh
  }
  const guess = () => s.token({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: 'guess' }).then((r) => r.status), seen = []
  for (let i = 0; i < 14; i++) seen.push(await guess())
  assert.deepEqual([...new Set(seen.slice(0, 12))], [400]); assert.deepEqual(seen.slice(12), [429, 429])
  // Three registrations a minute here (a quarter of 12); one is used up by authorize().
  const reg = () => fetch(`${s.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'X', redirect_uris: ['https://c.test/cb'] }) }).then((r) => r.status)
  assert.deepEqual([await reg(), await reg(), await reg()], [201, 201, 429])
  const bad = (token: string) => fetch(`${s.origin}/v1/ops/whoami`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status)
  const tries = []; for (let i = 0; i < 38; i++) tries.push(await bad(`guess-${i}`))
  assert.deepEqual([tries.filter((x) => x === 401).length, tries.at(-1)], [36, 429])
  assert.equal((await fetch(`${s.origin}/healthz`)).status, 200); assert.equal((await fetch(`${s.origin}/readyz`)).status, 200)
})

test('pages are limited by address, health checks are not', async () => {
  const s = await service({ limits: { connection: 10, org: 10, ip: 2 } }), get = (p: string) => fetch(s.origin + p, { redirect: 'manual' }).then((r) => r.status)
  const pages = []; for (let i = 0; i < 7; i++) pages.push(await get('/connections'))
  assert.deepEqual([pages.slice(0, 6).includes(429), pages[6]], [false, 429]); for (let i = 0; i < 10; i++) assert.equal(await get('/healthz'), 200)
})

test('an IPv6 network counts as one address, IPv4 in either notation as itself', () => {
  assert.equal(network('2001:db8:1:2:3:4:5:6'), network('2001:db8:1:2::9')); assert.notEqual(network('2001:db8:1:2::9'), network('2001:db8:1:3::9')); assert.notEqual(network('2001:db8::1'), network('2001:db9::1'))
  assert.equal(network('::ffff:203.0.113.7'), '203.0.113.7'); assert.equal(network('203.0.113.7'), '203.0.113.7'); assert.equal(network(undefined), ''); assert.equal(typeof network('::1'), 'string')
})

test('what is allowed in production: no single organization or address may take the whole instance', () => {
  assert.deepEqual(DEFAULT_LIMITS, { connection: 300, org: 1500, ip: 120 }); const l = new Limiter()
  for (let i = 0; i < 60_000; i++) l.hit(`k${i}`, 1, 0); assert.ok(l.size <= 50_000, 'counters cannot fill the memory')
})

test('the queue: one job for each organization in turn, a job that ends the process counts, and is given up after five', async () => {
  const add = (org: string, topic: string, n: number) => w.sql(`INSERT INTO outbox(org_id,topic,event_key,payload) SELECT $1,$2,$2||g,'{}' FROM generate_series(1,$3) g`, [org, topic, n])
  await w.sql('DELETE FROM outbox'); await add('studio', 'no.such', 5); await add('guild', 'no.such', 1)
  await drainOutbox(w.env, 2)
  assert.deepEqual(await w.sql(`SELECT org_id, count(*)::int AS n FROM outbox WHERE attempts>0 GROUP BY 1 ORDER BY 1`), [{ org_id: 'guild', n: 1 }, { org_id: 'studio', n: 1 }], 'a long queue of one does not come first')
  // As if five processes had died in the middle of it: the attempt was written down before the work.
  await w.sql('DELETE FROM outbox'); await add('studio', 'export.build', 1); await w.sql('UPDATE outbox SET attempts=5')
  await drainOutbox(w.env)
  assert.deepEqual(await w.sql('SELECT status, last_error_code FROM outbox'), [{ status: 'manual_review', last_error_code: 'NOT_FINISHED' }])
  assert.equal(await drainOutbox(w.env), 0, 'and is not tried again')
  const seen = (await control(w.url, 'status')).join('\n'); assert.match(seen, /studio · export\.build · NOT_FINISHED × 1/)
  assert.match((await control(w.url, 'retry-jobs')).join(), /1 项/); assert.deepEqual(await w.sql('SELECT status, attempts FROM outbox'), [{ status: 'queued', attempts: 0 }]); await w.sql('DELETE FROM outbox')
})

test('one export file that cannot be deleted does not keep the others, and is tried again', async () => {
  const conn = (await w.connect('mei')).principal.connectionId, add = (id: string) => w.sql(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,rights_epoch,membership_epoch,scope,status,object_key,expires_at) VALUES ('studio',$1,'user_mei',$4,1,1,'{}','ready',$2,$3)`, [id, `exports/${id}.zip`, new Date(w.clock.getTime() - 60_000), conn])
  await add('ex-a'); await add('ex-b'); for (const id of ['ex-a', 'ex-b']) await w.objects.put('studio', `exports/${id}.zip`, Buffer.from('x'))
  let broken = true; const env = Object.assign(Object.create(w.env), { objects: { put: () => {}, get: () => null, delete: async (o: string, k: string) => { if (broken && k.includes('ex-a')) throw Object.assign(new Error('down'), { code: 'STORE' }); await w.objects.delete(o, k) } } })
  await assert.rejects(sweepExpired(env), { code: 'STORE' })
  assert.deepEqual([...w.objects.map.keys()], ['studio/exports/ex-a.zip']); broken = false; await sweepExpired(env); assert.equal(w.objects.map.size, 0)
})

test('a month after it is over, what only served a moment is gone; the record of what was approved stays', async () => {
  const mei = await w.session('mei', 'codex', 'studio'), later = new Date(w.clock.getTime() + 60 * 86_400_000)
  const asked = await mei.call('invite_member', { email: 'a@demo.invalid' }); await mei.approve(asked.intent_id); await mei.call('invite_member', {}, { intentId: asked.intent_id })
  const count = async () => (await w.sql(`SELECT (SELECT count(*) FROM contexts)::int AS contexts, (SELECT count(*) FROM idempotency)::int AS keys, (SELECT count(*) FROM confirmations WHERE status='consumed')::int AS used, (SELECT count(*) FROM audit_log)::int AS audit`))[0]
  await w.sql(`UPDATE idempotency SET created_at=$1`, [w.clock]); const was = await count(); assert.ok(was.contexts > 0 && was.keys > 0 && was.used > 0)
  await cleanUp(w.env); assert.deepEqual(await count(), was, 'nothing recent')
  await cleanUp(Object.assign(Object.create(w.env), { now: () => later })); const is = await count()
  assert.deepEqual([is.contexts, is.keys, is.used, is.audit], [0, 0, was.used, was.audit])
})

test('registrations nobody approved are bounded, and used ones are never the ones to go', async () => {
  const s = await service({}), used = await s.authorize({ user: 'mei', clientName: 'Used', singleOrg: 'studio' }), ids = []
  for (let i = 0; i < 4; i++) { ids.push(await s.register(`N${i}`)); await w.sql(`UPDATE oauth_store SET payload=jsonb_set(payload,'{client_id_issued_at}',to_jsonb($2::bigint)) WHERE model='Client' AND id=$1`, [ids[i], Math.floor(Date.now() / 1000) + 60 + i]) }
  await sweepExpired(w.env, 2)
  const left = (await w.sql(`SELECT id FROM oauth_store WHERE model='Client'`)).map((r) => r.id)
  assert.deepEqual([ids.map((i) => left.includes(i)), left.includes(used.clientId)], [[false, false, true, true], true])
})

test('a loop that keeps failing waits longer each time instead of hammering a database that is down', async () => {
  const failed: number[] = [], db = Object.create(w.env.db) as typeof w.env.db; db.tx = async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }
  const env = Object.assign(Object.create(w.env), { db, log: (e: string, f: any) => { if (e === 'job.loop_failed' && f.loop === 'outbox') failed.push(Date.now()) } })
  const jobs = startJobs(env, new UsageMeter(env), 50, 60_000); await new Promise((r) => setTimeout(r, 1500)); await jobs.stop()
  assert.ok(failed.length >= 3 && failed.length <= 6, `${failed.length} tries in 1.5 s; without waiting longer it would be 30`)
})
