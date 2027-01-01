/** The operator's emergency stop for the whole service: what waits, what goes on, and who can switch it. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execute } from '#core/execute.ts'
import { goesOn, writesStopped } from '#core/stop.ts'
import { defineOp } from '#core/types.ts'
import { newId } from '#core/util.ts'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { allOps } from '#domain/registry.ts'
import { drainOutbox } from '#domain/worker.ts'
import { refused } from '#service/answers.ts'
import { startTestService } from '#service/testing.ts'
import { control } from '../../scripts/service-control.ts'
import { rejects } from '../harness.ts'
import { share } from './assets-fixtures.ts'
import { connect, send, world } from './business.kit.ts'

/** Everything that writes and still runs during a stop: a person's own sign-in and connections, and what takes something away or ends it. */
const GOES_ON = ['cancel_export', 'cancel_org_closure', 'cancel_share', 'close_context', 'decline_invite', 'end_left_context', 'erase_document', 'leave_org', 'manage_license', 'prepare_step', 'quarantine_default', 'record_adaptation_decision', 'redeem_context',
  'remove_member', 'request_org_closure', 'retest_platform_feedback', 'revoke_access', 'revoke_connection', 'revoke_invite', 'select_org', 'set_connector_state', 'set_member_permissions', 'set_org_controls', 'stop_automatic_lookup', 'suspend_version', 'withdraw_platform_feedback', 'withdraw_question', 'withdraw_submission']
const stop = (url: string, seconds?: number) => control(url, 'stop-writes', seconds), resume = (url: string) => control(url, 'resume-writes')
/** The reason an agent reads. */
const stopped = async (p: Promise<unknown>) => { const e = await rejects(p, 'UNAVAILABLE'); assert.equal((e.details as any)?.reason, 'service_writes_stopped', e.message); return e }

test('which operations go on during a stop is this list and nothing else', () => {
  assert.deepEqual(allOps.filter((o) => o.write && goesOn(o)).map((o) => o.name).sort(), GOES_ON)
  assert.ok(allOps.filter((o) => !o.write).every(goesOn))
  assert.equal(allOps.some((o) => /stop.*writ|writ.*stop/.test(o.name)), false, 'no operation switches it')
})

test('content waits; signing in, reading, leaving and taking away go on; afterwards everything is as before', async (t) => {
  const w = await world(), s = await startTestService(w); t.after(s.close)
  const mei = await w.session('mei', 'claude_code', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'), c = await connect(w, mei)
  const before = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' })
  // Prepared, and approved, before the stop.
  const waiting = await lin.call('prepare_share', share('skill')), approved = await lin.call('prepare_share', share('knowledge')); await lin.approve(approved.intent_id)
  const guest = await mei.call('invite_member', { email: 'guest@demo.invalid' }); await w.join('ana', 'studio'); await w.join('ben', 'studio', ['member', 'maintainer'])
  const ready = (await mei.confirmed('request_export', { scope: 'all' })).export_id; await drainOutbox(w.env)
  const ticket = (await issueTicket(w.env, 'user_mei', ready)).ticket, queued = (await mei.confirmed('request_export', { scope: 'all' })).export_id
  const count = () => w.sql(`SELECT (SELECT count(*) FROM submissions)::int AS a, (SELECT count(*) FROM receipt_events)::int AS b, (SELECT count(*) FROM invitations)::int AS c, (SELECT count(*) FROM orgs)::int AS d, (SELECT count(*) FROM feedback)::int AS e`)
  const was = await count()

  assert.match((await stop(w.url)).join('\n'), /写入已停止/); assert.match((await stop(w.url)).join('\n'), /写入已停止/)      // twice does no harm
  assert.match((await control(w.url, 'status'))[0]!, /已停止/)

  const why = await stopped(lin.call('prepare_share', share('decision')))
  assert.equal(why.retryable, false); assert.match(why.message, /撤销授权/); assert.match(refused(why.code, why.message).message, /paused writing for the whole service/)
  await stopped(lin.call('commit_share', { intent_id: approved.intent_id })); await stopped(lin.call('commit_share', { intent_id: waiting.intent_id }))
  await stopped(mei.call('request_export', { scope: 'all' })); await stopped(mei.call('invite_member', { email: 'x@demo.invalid' })); await stopped(lin.call('create_org', { name: '新组织' }))
  await stopped(mei.call('set_member_permissions', { user_id: 'user_ana', permissions: ['member', 'maintainer'] }))
  await stopped(redeemDownload(w.env, 'user_mei', ticket))
  const receipt = await send(w, c); assert.deepEqual([receipt.status, receipt.body['code']], [503, 'UNAVAILABLE'])
  const http = await s.http(before.accessToken, 'report_use', { input: { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: '第七集检查' } })
  assert.deepEqual([http.status, http.body['code'], http.body['details']?.reason], [503, 'UNAVAILABLE', 'service_writes_stopped'], JSON.stringify(http.body))
  await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: queued })).status, 'queued'); assert.deepEqual(await w.sql(`SELECT attempts FROM outbox WHERE topic='export.build' AND status='queued'`), [{ attempts: 0 }])
  assert.deepEqual(await count(), was)

  // Signing in from the start, renewing, reading.
  const fresh = await s.authorize({ user: 'lin', clientName: 'Claude Code', singleOrg: 'studio' })
  assert.equal((await s.token({ grant_type: 'refresh_token', client_id: before.clientId, refresh_token: before.refreshToken })).status, 200)
  assert.equal((await s.http(fresh.accessToken, 'whoami')).status, 200)
  assert.ok((await lin.call('search_assets', { query: '字幕' })).items); assert.equal((await lin.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')

  // The page of something prepared before: why, in both languages, and no button.
  const b = s.browser('mei')
  for (const [lang, text] of [['zh-CN', /暂停整个服务的写入/], ['en', /The operator has paused writing for the whole service/]] as const) {
    const headers = { 'accept-language': lang }, page = await b.signedIn(await b.open(`/confirm/${guest.intent_id}`, { headers }), 'mei'), again = await b.open(`/confirm/${guest.intent_id}`, { headers })
    assert.equal(page.status, 503); assert.match(again.text, text); assert.doesNotMatch(again.text, /value="approve"/)
    const file = await b.open(`/exports/${ready}`, { headers }); assert.equal(file.status, 503); assert.match(file.text, text)
  }

  // Taking away, also what a person has to confirm.
  await mei.call('set_member_permissions', { user_id: 'user_ben', permissions: ['member'] })
  await s.approvePage('mei', `${s.origin}/confirm/${(await mei.call('remove_member', { user_id: 'user_ana' })).intent_id}`)
  await mei.call('set_connector_state', { connector_id: c.id, action: 'pause' }); await mei.confirmed('suspend_version', { ref: 'skill@1', reason: 'critical_failure' })
  const mine = (await lin.call('list_connections')).connections.find((x: any) => !x.current) ?? assert.fail('no other connection')
  await lin.call('revoke_connection', { connection_id: mine.connection_id })

  assert.match((await resume(w.url)).join(), /已恢复/); assert.match((await resume(w.url)).join(), /没有停止/)
  await drainOutbox(w.env)
  assert.equal((await mei.call('export_status', { export_id: queued })).status !== 'queued', true, 'work that waited goes on by itself')
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM write_stops WHERE resumed_at IS NOT NULL'))[0].n, 1, 'the record of the stop stays')
})

test('an owner cannot switch anything back on during a stop, only off', async (t) => {
  const w = await world(), s = await startTestService(w); t.after(s.close); const mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei)
  await mei.call('set_org_controls', { exports_paused: true, auto_suggest: false }); await mei.call('set_connector_state', { connector_id: c.id, action: 'pause' })
  const asked = await mei.call('set_org_controls', { exports_paused: false }), approved = await mei.call('set_org_controls', { auto_suggest: true }); await mei.approve(approved.intent_id)
  await stop(w.url)
  const was = await w.sql(`SELECT exports_paused, auto_suggest, (SELECT status || key_version FROM connector_grants) AS connector FROM orgs WHERE id='studio'`)
  for (const action of ['resume', 'rotate']) await stopped(mei.call('set_connector_state', { connector_id: c.id, action }))
  await stopped(mei.call('set_org_controls', { exports_paused: false, auto_suggest: true })); await stopped(mei.call('set_org_controls', {}, { intentId: approved.intent_id }))
  // On pages: the confirmation has no button, and the switch on /connections says why.
  const b = s.browser('mei'); await b.signedIn(await b.open('/connections'), 'mei')
  const page = await b.open(`/confirm/${asked.intent_id}`); assert.equal(page.status, 503); assert.doesNotMatch(page.text, /value="approve"/)
  const list = await b.open('/connections'), csrf = /name="csrf" value="([^"]+)"/.exec(list.text)![1]!
  const on = await b.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf, org: 'studio', change: 'org_on' }), headers: { 'accept-language': 'en' } })
  assert.equal(on.status, 503); assert.match(on.text, /The operator has paused writing for the whole service/)
  assert.deepEqual(await w.sql(`SELECT exports_paused, auto_suggest, (SELECT status || key_version FROM connector_grants) AS connector FROM orgs WHERE id='studio'`), was)
  assert.equal((await mei.call('set_org_controls', { connectors_paused: true })).connectors_paused, true, 'pausing goes on')
  assert.equal((await mei.confirmed('set_connector_state', { connector_id: c.id, action: 'revoke' })).status, 'revoked')
  await resume(w.url); assert.equal((await mei.call('set_org_controls', {}, { intentId: approved.intent_id })).auto_suggest, true)
})

test('an approval given before the stop is not used up by it', async () => {
  const w = await world(), lin = await w.session('lin', 'claude_code', 'studio')
  const p = await lin.call('prepare_share', share('skill')); await lin.approve(p.intent_id)
  await stop(w.url); await stopped(lin.call('commit_share', { intent_id: p.intent_id })); await resume(w.url)
  assert.ok((await lin.call('commit_share', { intent_id: p.intent_id })).submission_id)
})

test('a button pressed on a page that was opened before the stop does not approve anything', async (t) => {
  const w = await world(), s = await startTestService(w); t.after(s.close)
  const mei = await w.session('mei', 'claude_code', 'studio'), p = await mei.call('invite_member', { email: 'guest@demo.invalid' }), b = s.browser('mei')
  const page = await b.signedIn(await b.open(`/confirm/${p.intent_id}`), 'mei'); assert.match(page.text, /value="approve"/)
  await stop(w.url); const said = await b.submit(page, { decision: 'approve' })
  assert.equal(said.status, 503); assert.match(said.text, /暂停整个服务的写入/); assert.deepEqual(await w.sql(`SELECT status FROM confirmations`), [{ status: 'pending' }])
  assert.equal((await b.submit(page, { decision: 'deny' })).status, 200, 'refusing is always possible')
})

test('the command waits for what is already running, refuses what comes later, and says so if something does not end', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  let inside!: () => void, go!: () => void
  const running = new Promise<void>((r) => { inside = r }), gate = new Promise<void>((r) => { go = r })
  const slow = defineOp<Record<string, never>, unknown>({ name: 'slow_write', title: 'x', description: 'x', scope: 'org', write: true, input: { type: 'object' },
    handler: async (ctx: any) => { inside(); await gate; await ctx.tx.run(`UPDATE orgs SET name='written' WHERE id='studio'`); return { ok: true } } } as never)
  const call = execute(w.env, mei.principal, slow, {}, { idempotencyKey: newId('k') }); await running
  assert.match((await stop(w.url, 1)).join(), /没有结束/)
  await stopped(mei.call('invite_member', { email: 'x@demo.invalid' }))          // refused at once, although the command could not finish
  let over = false; const again = stop(w.url, 60).then((r) => { over = true; return r })
  await new Promise((r) => setTimeout(r, 200)); assert.equal(over, false, 'not reported as stopped while a write is open')
  go(); await call; assert.match((await again).join(), /都已结束/)
  assert.equal((await w.sql(`SELECT name FROM orgs WHERE id='studio'`))[0].name, 'written', 'what had begun ended as a whole')
})

test('writes that race with the switch either finish before the command returns or do not happen', async () => {
  const w = await world(), mei = await w.session('mei', 'claude_code', 'studio')
  const n = async () => (await w.sql('SELECT count(*)::int AS n FROM confirmations'))[0].n
  let ended = false, written = 0
  const load = ['a', 'b', 'c'].map(async (x) => {
    for (let k = 0; !ended; k++) try { await mei.call('invite_member', { email: `g${x}-${k}@demo.invalid` }); written++ } catch (e) { if ((e as { code?: string }).code !== 'UNAVAILABLE') throw e }
  })
  await new Promise((r) => setTimeout(r, 300)); await stop(w.url); const at = await n()
  await new Promise((r) => setTimeout(r, 300)); ended = true; await Promise.all(load)
  assert.ok(written > 0); assert.equal(await n(), at)
})

test('neither the service nor anybody using it can switch it', async () => {
  const w = await world()
  for (const q of ['INSERT INTO write_stops DEFAULT VALUES', 'UPDATE write_stops SET resumed_at=now()', 'DELETE FROM write_stops', 'TRUNCATE write_stops']) await assert.rejects(w.env.db.tx({ org: 'studio', user: 'user_mei' }, (tx) => tx.run(q)), { code: '42501' }, q)
  assert.equal(await w.env.db.tx({}, writesStopped), false)
  // The owner of the tables is bound by row security as well. What `status` and `retry-jobs` read and change is open to it, and the stop has none.
  assert.deepEqual(await w.sql(`SELECT cmd FROM pg_policies WHERE tablename='outbox' AND policyname='owner_lookup'`), [{ cmd: 'ALL' }])
  assert.deepEqual(await w.sql(`SELECT relrowsecurity FROM pg_class WHERE relname='write_stops'`), [{ relrowsecurity: false }])
})
