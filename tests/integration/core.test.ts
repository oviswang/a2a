/** The pipeline itself: approvals, replays, callers whose access ends midway, refusals in the log, and accounting. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { execute } from '#core/execute.ts'
import { viewConfirmation } from '#core/trusted.ts'
import { defineOp } from '#core/types.ts'
import { newId } from '#core/util.ts'
import { measureStorage, recordRequests } from '#core/usage.ts'
import { ALERT_AFTER, watchRefusals } from '#service/limits.ts'
import { UsageMeter } from '#service/usage.ts'
import { rejects, world } from '../harness.ts'

const w = await world()
const confirmation = async (id: string) => (await w.sql('SELECT status, preview FROM confirmations WHERE id=$1', [id]))[0]

test('an approval works only on the connection that asked, and only until it expires', async () => {
  const one = await w.session('mei', 'claude_code', 'studio'), two = await w.session('mei', 'codex', 'studio')
  const asked = await one.call('invite_member', { email: 'someone@demo.invalid' }); await one.approve(asked.intent_id)
  const invitations = async () => (await w.sql('SELECT count(*)::int AS n FROM invitations'))[0].n
  await rejects(two.call('invite_member', {}, { intentId: asked.intent_id }), 'PRECONDITION')      // told where it can go on, and nothing is created
  const now = w.clock; w.advance(50)
  await rejects(one.call('invite_member', {}, { intentId: asked.intent_id }), 'CONFIRMATION_REQUIRED')
  assert.deepEqual([await invitations(), (await confirmation(asked.intent_id)).status], [0, 'confirmed'], 'nothing was created and the approval was not used up')
  w.clock = now
  assert.equal((await one.call('invite_member', {}, { intentId: asked.intent_id })).status, 'pending')
  assert.equal(await invitations(), 1)
})

test('an operation that always asks can never run unasked', async () => {
  const mei = await w.session('mei', 'claude_code', 'studio'); let ran = 0
  const run = (more: object) => execute(w.env, mei.principal, defineOp<unknown, unknown>({ name: 'asks', title: 't', description: 'd', input: {}, scope: 'org', write: true, confirm: async () => null, handler: async () => ++ran, ...more }), {}, { idempotencyKey: newId('key') })
  await rejects(run({}), 'INTERNAL'); assert.equal(ran, 0)
  assert.equal((await run({ confirmSometimes: true })).data, 1)
})

test('once rights narrow, neither a replay nor the trusted page shows an earlier preview again', async () => {
  const zhou = await w.session('zhou', 'codex', 'studio'), mei = await w.session('mei', 'claude_code', 'studio')
  await w.sql(`INSERT INTO grants(org_id,grant_id,asset_id,user_id,actions,purpose,created_by) VALUES ('studio','g-1','skill','user_zhou','{read}','internal_production','user_mei')`)
  // Stands for any operation whose preview quotes what the person may read at that moment.
  const op = defineOp<unknown, unknown>({ name: 'quote', title: 't', description: 'd', input: {}, scope: 'org', write: true, confirm: async () => ({ preview: { before: 'SECRET-BODY-TEXT' } }), handler: async () => null })
  const ask = async (idempotencyKey: string) => (await execute(w.env, zhou.principal, op, {}, { idempotencyKey })).data
  const first = await ask('K'); assert.match(JSON.stringify(first.preview), /SECRET-BODY-TEXT/)
  assert.deepEqual(await ask('K'), first, 'an ordinary retry gets the same answer')
  assert.match(JSON.stringify(await viewConfirmation(w.env, 'user_zhou', first.intent_id)), /SECRET-BODY-TEXT/)

  await mei.call('revoke_access', { grant_id: 'g-1' })
  const again = await ask('K')
  assert.deepEqual([again.intent_id, again.preview], [first.intent_id, null])
  const page = await viewConfirmation(w.env, 'user_zhou', first.intent_id)
  assert.deepEqual([page.stale, page.preview], [true, null])
})

/** Runs `op` as `who`, holds it at `lock` until `meanwhile` has committed, and returns what it came to. */
async function heldAt(lock: string, start: () => Promise<unknown>, meanwhile: () => Promise<unknown>): Promise<unknown> {
  const c = new pg.Client({ connectionString: w.url }); await c.connect()
  try {
    await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lock])
    const running = start().then((v) => v, (e) => e)
    for (let i = 0; i < 200 && !(await w.sql(`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted`)).length; i++) await new Promise((r) => setTimeout(r, 10))
    await meanwhile(); await c.query('COMMIT')
    return await running
  } finally { await c.end() }
}

test('a write that was already under way does not apply after its caller was removed or disconnected', async () => {
  await w.join('ann', 'studio', ['member', 'maintainer', 'owner'])
  const mei = await w.session('mei', 'claude_code', 'studio')
  for (const [license, end] of [['late-1', async (id: string) => { await (await w.connect('ann')).call('revoke_connection', { connection_id: id }) }], ['late-2', async () => { await mei.confirmed('remove_member', { user_id: 'user_ann' }) }]] as const) {
    const ann = await w.session('ann', 'codex', 'studio')
    const make = () => execute(w.env, ann.principal, defineOp<unknown, unknown>({ name: 'slow_write', title: 't', description: 'd', input: {}, scope: 'org', allow: ['owner'], write: true, handler: async (ctx) => {
      await ctx.tx.lock(`slow:${license}`)
      return ctx.tx.run(`INSERT INTO licenses(org_id,license_id,label,can_export,created_by) VALUES (app_org(),$1,$1,true,$2)`, [license, ctx.user.id])
    } }), {}, { idempotencyKey: newId('key') })
    const e = await heldAt(`slow:${license}`, make, () => end(ann.principal.connectionId)) as { code?: string }
    assert.equal(e.code, license === 'late-1' ? 'UNAUTHENTICATED' : 'ORG_NOT_SELECTED')
    assert.equal((await w.sql('SELECT count(*)::int AS n FROM licenses WHERE license_id=$1', [license]))[0].n, 0)
  }
})

test('changing one\'s own access is not taken for losing it, and two owners changing each other never deadlock', async () => {
  await w.join('bo', 'studio', ['member', 'maintainer', 'owner'])
  for (let i = 0; i < 8; i++) {
    const mei = await w.session('mei', 'claude_code', 'studio'), bo = await w.session('bo', 'codex', 'studio')
    const [a, b] = [await mei.call('set_member_permissions', { user_id: 'user_bo', permissions: ['maintainer'] }), await bo.call('set_member_permissions', { user_id: 'user_mei', permissions: ['maintainer'] })]
    await mei.approve(a.intent_id); await bo.approve(b.intent_id)
    const run = (s: typeof mei, id: string) => s.call('set_member_permissions', {}, { intentId: id }).then(() => 'ok', (e) => e.code as string)
    assert.deepEqual((await Promise.all([run(mei, a.intent_id), run(bo, b.intent_id)])).filter((x) => x === 'ok').length, 1)
    await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE org_id='studio' AND user_id IN ('user_mei','user_bo')`)
  }
  const bo = await w.session('bo', 'codex', 'studio')
  assert.equal((await bo.confirmed('set_member_permissions', { user_id: 'user_bo', permissions: ['member'] })).changed, true)
  const own = await w.connect('bo')
  assert.equal((await own.call('revoke_connection', { connection_id: own.principal.connectionId })).status, 'revoked')
})

test('characters the database cannot hold, and a paused database, get the right error', async (t) => {
  const mei = await w.session('mei', 'claude_code', 'studio')
  await rejects(mei.call('invite_member', { user_id: 'u\0' }), 'INVALID')
  await rejects(mei.call('list_exports', { cursor: '\0' }), 'INVALID')
  // What docs/deploy.md calls the emergency write stop.
  const stopped = Object.assign(Object.create(w.env), { db: { tx: (scope: object, fn: (tx: any) => Promise<unknown>) => w.env.db.tx(scope, async (tx) => { await tx.run('SET TRANSACTION READ ONLY'); return fn(tx) }) } })
  await rejects(execute(stopped, mei.principal, (await import('#domain/registry.ts')).getOp('close_context')!, {}, { idempotencyKey: 'k' }), 'UNAVAILABLE')
  t.diagnostic('reads still work'); await execute(stopped, mei.principal, (await import('#domain/registry.ts')).getOp('list_members')!, {})
})

test('refused access is logged with connection and organization only, and raises one alert when it keeps happening', async () => {
  const zhou = await w.session('zhou', 'codex', 'studio'), env = watchRefusals(w.env), op = (await import('#domain/registry.ts')).getOp('manage_license')!
  w.logs.length = 0
  const attempt = () => execute(env, zhou.principal, op, { license_id: 'guess-me', action: 'revoke' }, { idempotencyKey: newId('key') })
  for (let i = 0; i < ALERT_AFTER; i++) await rejects(attempt(), 'FORBIDDEN')
  const lines = () => w.logs.map((l) => JSON.parse(l))
  assert.deepEqual([lines()[0].connection_id, lines()[0].org_id, lines()[0].code], [zhou.principal.connectionId, 'studio', 'FORBIDDEN'])
  assert.equal(lines().some((l) => l.event === 'access.alert'), false)
  for (let i = 0; i < 5; i++) await rejects(attempt(), 'FORBIDDEN')
  assert.deepEqual(lines().filter((l) => l.event === 'access.alert'), [{ event: 'access.alert', connection_id: zhou.principal.connectionId, org_id: 'studio', refused_in_a_minute: ALERT_AFTER + 1 }])
  assert.doesNotMatch(w.logs.join('\n'), /guess-me|zhou/)
})

test('requests and stored bytes are counted per organization; a full organization stops only its own ordinary writes', async () => {
  const mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'codex', 'guild'), usage = new UsageMeter(w.env)
  usage.add('studio', 3); usage.add('guild', 1); await usage.flush(); usage.add('studio', 100); await usage.flush()
  const before = await mei.call('get_org_usage')
  assert.deepEqual([before.requests, before.storage_limit_bytes, before.measured_on], [[{ day: '2026-12-24', count: 103 }], null, '2026-12-24'])
  assert.deepEqual((await lin.call('get_org_usage')).requests, [{ day: '2026-12-24', count: 1 }])
  await rejects((await w.session('zhou', 'codex', 'studio')).call('get_org_usage'), 'FORBIDDEN')
  // Large values are stored out of line and compressed, and still count.
  await w.sql(`INSERT INTO legacy_items(org_id,package_digest,item,original_kind,reason,body,body_digest) SELECT 'studio','d','big','x','x',jsonb_build_object('t',string_agg(md5(i::text),'')),'d' FROM generate_series(1,10000) i`)
  await measureStorage(w.env, 'studio')
  const grown = (await mei.call('get_org_usage')).stored_bytes - before.stored_bytes
  assert.ok(grown > 150_000, `grew by ${grown}`)

  w.env.storageLimit = before.stored_bytes; after(() => { delete w.env.storageLimit })
  const e = await rejects(mei.call('report_use', { explicit: true, ref: 'asset:skill@1', task_alias: 't', purpose: 'internal_production' }), 'QUOTA'); assert.equal(e.retryable, false)
  await mei.call('list_members'); await mei.call('close_context')                               // reading and stopping still work
  assert.ok(await lin.call('report_use', { explicit: true, ref: 'asset:skill@1', task_alias: 't', purpose: 'internal_production' }))
  await recordRequests(w.env, 'guild', 1)
  assert.deepEqual((await lin.call('get_org_usage')).requests, [{ day: '2026-12-24', count: 2 }])
})
