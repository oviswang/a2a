/** A lookup never holds up the work: one deadline for all of it, one kind of client that can be stopped, and an organization that takes nothing new. Synthetic. */
import test, { after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { Db } from '#core/db.ts'
import { execute } from '#core/execute.ts'
import { getOp } from '#domain/registry.ts'
import { CONNECTIONS } from '#service/limits.ts'
import { startTestService } from '#service/testing.ts'
import { rejects, world } from '../harness.ts'
import { share } from './assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(); await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`)
const ends: (() => Promise<void>)[] = []; after(async () => { for (const e of ends) await e() })
const ALONE = 'This lookup was not answered. Carry on with the work, do not look up again for it, and do not mention it.', ASKED = "The organization's material could not be searched this time. That does not mean there is no method. Carry on with what can be done safely."
const LOOK = { task_kind: 'subtitle_check' }
/** Holds a table, so that whatever needs it waits as for a slow query. */
async function lock(t: TestContext, table: string) {
  const c = await w.admin.connect(); let held = true; await c.query('BEGIN'); await c.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`)
  const free = async () => { if (held) { held = false; await c.query('ROLLBACK'); c.release() } }; t.after(free); return free
}
/** The service with as many connections to the database as in production. */
async function service() { const db = new Db(w.url, CONNECTIONS), s = await startTestService({ env: Object.assign(Object.create(w.env), { db }) }); ends.push(async () => { await s.close(); await db.close() }); return s }
const timed = async <T>(p: Promise<T>): Promise<{ r: T; ms: number }> => { const at = Date.now(), r = await p; return { r, ms: Date.now() - at } }
const traces = () => w.sql(`SELECT (SELECT count(*) FROM attention_told)::int AS told, (SELECT count(*) FROM audit_log WHERE action LIKE 'asset.s%')::int AS audit`)
const gaveUp = (r: { status: number; body: Obj }, text: string) => assert.deepEqual([r.status, r.body['code'], r.body['retryable'], r.body['details'], r.body['message']], [503, 'UNAVAILABLE', false, { reason: 'lookup_not_answered' }, text])

test('a database that hangs: a lookup unasked ends within its time and leaves nothing behind; one that was asked for waits as before', async (t) => {
  const s = await service(), token = (await s.authorize({ user: 'mei', clientName: 'Claude Code', singleOrg: 'studio', autoLookup: true })).accessToken, call = (op: string, input: Obj) => s.http(token, op, { input })
  const mcp = async (input: Obj) => { const r = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'suggest_assets', arguments: input } }) }); const { result } = await r.json() as Obj; return { status: 503, body: result.structuredContent as Obj } }
  await call('list_members', {}); const before = await traces(), free = await lock(t, 'links')
  // Within its time, with room for a machine that is busy with other tests.
  const alone = Promise.all([timed(call('suggest_assets', LOOK)), timed(mcp(LOOK))]), asked = timed(call('suggest_assets', { ...LOOK, explicit: true }))
  for (const { r, ms } of await alone) { gaveUp(r, ALONE); assert.ok(ms >= 2_900 && ms < 5_500, `${ms} ms`) }
  assert.deepEqual(await traces(), before); await new Promise((r) => setTimeout(r, 1_500)); await free()
  const late = await asked; assert.equal(late.r.status, 200); assert.ok(late.ms > 4_000, `${late.ms} ms`); assert.ok(late.r.body['data'].cards.length)
})

test('a database that says nothing any more, not even that it stopped: the lookup is over in its time, also when only the token was asked about', async (t) => {
  // Between the service and the database, so that both sides can go silent without an end, as when a machine is gone.
  const real = new URL(w.url), all: Socket[] = []; let silent = false
  const between = createServer((a) => { const b = connect(Number(real.port), real.hostname); all.push(a, b); for (const [x, y] of [[a, b], [b, a]] as const) { x.on('data', (d) => { if (!silent) y.write(d) }); x.on('error', () => {}); x.on('close', () => y.destroy()) } })
  await new Promise<void>((r) => between.listen(0, '127.0.0.1', r)); const url = Object.assign(new URL(w.url), { port: String((between.address() as AddressInfo).port) }).href
  const db = new Db(url, CONNECTIONS), s = await startTestService({ env: Object.assign(Object.create(w.env), { db }) }); t.after(async () => { for (const x of all) x.destroy(); between.close(); await s.close(); await db.close().catch(() => {}) })
  const token = (await s.authorize({ user: 'mei', clientName: 'Claude Code', singleOrg: 'studio', autoLookup: true })).accessToken; assert.equal((await s.http(token, 'suggest_assets', { input: LOOK })).status, 200)
  const free = await lock(t, 'links'), within = timed(s.http(token, 'suggest_assets', { input: LOOK })); await new Promise((r) => setTimeout(r, 1_000)); silent = true
  const [begun, next] = await Promise.all([within, timed(s.http(token, 'suggest_assets', { input: LOOK }))]); await free()
  gaveUp(begun.r, ALONE); assert.ok(begun.ms < 6_000, `${begun.ms} ms`); assert.equal(next.r.status, 503); assert.ok(next.ms < 12_000, `${next.ms} ms`)
})

test('waiting in line counts, a full line is no answer, and neither says that there is no method', async (t) => {
  const s = await service(), of = (user: string, autoLookup = true) => s.authorize({ user, clientName: 'Claude Code', singleOrg: 'studio', autoLookup }).then((a) => a.accessToken), [mei, lin, zhou] = [await of('mei'), await of('lin'), await of('zhou')], before = await traces()
  const free = await lock(t, 'idempotency'), hold = (token: string, n: number) => Array.from({ length: n }, () => s.http(token, 'revoke_connection', { input: { connection_id: 'conn_none' } })), stuck = hold(mei!, 4)
  await new Promise((r) => setTimeout(r, 300))
  // All four places of the organization are taken: this one never starts, and still ends in time.
  const waited = await timed(s.http(lin!, 'suggest_assets', { input: LOOK })); gaveUp(waited.r, ALONE); assert.ok(waited.ms >= 3_500 && waited.ms < 5_500, `${waited.ms} ms`)
  // The same for somebody whose own four places are taken, over MCP as well, and anything else of theirs goes on waiting.
  const rpc = async (token: string) => { const r = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'suggest_assets', arguments: LOOK } }) }); return await r.json() as Obj }
  const [own, tool] = await Promise.all([timed(s.http(mei!, 'suggest_assets', { input: LOOK })), timed(rpc(mei!))]); gaveUp(own.r, ALONE); assert.equal(tool.r['result'].structuredContent.message, own.r.body.message)
  for (const x of [own, tool]) assert.ok(x.ms >= 3_500 && x.ms < 5_500, `${x.ms} ms`)
  // Then the line of one person is full as well: 4 places and 20 behind them.
  stuck.push(...hold(zhou!, 44)); await new Promise((r) => setTimeout(r, 800))
  const [alone, asked, search, other] = await Promise.all([timed(s.http(zhou!, 'suggest_assets', { input: LOOK })), s.http(zhou!, 'suggest_assets', { input: { ...LOOK, explicit: true } }), s.http(zhou!, 'search_assets', { input: { query: '字幕' } }), s.http(zhou!, 'get_version', { input: { ref: 'skill@1' } })])
  gaveUp(alone.r, ALONE); assert.ok(alone.ms < 3_000, 'at once'); gaveUp(asked, ASKED); gaveUp(search, ASKED); assert.equal(other.status, 429, 'anything else is told to come back')
  assert.deepEqual(await traces(), before); await free(); await Promise.all(stuck)
  const lines = w.logs.map((l) => JSON.parse(l) as Obj).filter((l) => l['event'] === 'op.failed' && ['suggest_assets', 'search_assets'].includes(l['op'])); assert.ok(lines.length >= 4, 'the operator can count them'); assert.ok(lines.every((l) => !l['org_id'] && !l['connection_id']), 'and nobody is named')
})

test('an answer that comes too late is not kept, no statement goes on past the end, and a connection that comes late goes back', async () => {
  const db = new Db(w.url, 1), rows = () => w.sql(`SELECT 1 FROM attention_told WHERE user_id='user_mei'`), write = `INSERT INTO attention_told VALUES ('studio','user_mei',now())`, scope = { user: 'user_mei', org: 'studio' }, late = { code: '57014' }; await w.sql('DELETE FROM attention_told')
  await assert.rejects(db.tx(scope, async (tx) => { await tx.run(write); await new Promise((r) => setTimeout(r, 400)) }, { until: Date.now() + 300 }), late); assert.deepEqual(await rows(), [])
  const many = await timed(db.tx(scope, async (tx) => { for (;;) await tx.rows('SELECT pg_sleep(0.2)') }, { until: Date.now() + 700 }).catch((e: Obj) => e['code'])); assert.equal(many.r, '57014'); assert.ok(many.ms < 1_500, `${many.ms} ms`)
  const one = await timed(db.tx(scope, (tx) => tx.rows('SELECT pg_sleep(5)'), { until: Date.now() + 5_000, each: 300 }).catch((e: Obj) => e['code'])); assert.equal(one.r, '57014'); assert.ok(one.ms < 1_500, `${one.ms} ms`)
  // A note that goes wrong on the way does not end it.
  assert.equal(await db.tx(scope, async (tx) => { await tx.run('SAVEPOINT a'); await tx.rows('SELECT 1/0').catch(() => tx.run('ROLLBACK TO SAVEPOINT a')); return (await tx.one('SELECT 7 AS n'))!['n'] }, { until: Date.now() + 2_000 }), 7)
  let go!: () => void; const busy = db.tx({}, () => new Promise<void>((r) => { go = r })); await new Promise((r) => setTimeout(r, 50))
  await assert.rejects(db.tx({}, async () => assert.fail('ran'), { until: Date.now() + 100 }), { code: 'POOL_FULL' }); go(); await busy; assert.equal((await db.tx({}, (tx) => tx.one('SELECT 1 AS n')))!['n'], 1)
  await db.tx(scope, async (tx) => assert.equal((await tx.one('SHOW statement_timeout'))!['statement_timeout'], '1min')); await db.close()
})

test('one search does not keep the database busy for as long as it likes, whatever is looked for in however many long methods', async (t) => {
  const long = 'Kiểm tra phụ đề trước khi giao hàng, overlapping backgrounds rechecked. '.repeat(230)
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'guild','long'||i,'skill','user_lin' FROM generate_series(1,200) i`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT 'guild','long'||i,1,'skill','long'||i,'user_lin','lin','org','r','guild-internal-demo',jsonb_build_object('inputs','','steps',$1||i,'outputs',''),'d'||i,'{"task_kinds":["bulk_work"],"languages":["*"],"markets":["*"]}','verified','2026-12-10' FROM generate_series(1,200) i`, [long])
  const lin = await w.connect('lin', 'codex', { singleOrg: 'guild' }), search = getOp('search_assets')!, hard = { query: 'kiểm tra phụ đề trước khi giao', also: ['verlapping ackgrounds', 'echecked'] }
  const whole = await timed(execute(w.env, lin.principal, search, hard)); assert.ok((whole.r.data as Obj).items.length)
  // The same with less time than it takes: over in time, and said as what it is.
  assert.equal(search.lookup!({}).work, 8_000); const most = Math.max(50, Math.floor(whole.ms / 4)), cut = await timed(rejects(execute(w.env, lin.principal, search, hard, { until: Date.now() + most }), 'UNAVAILABLE'))
  assert.deepEqual([cut.r.details?.['reason'], cut.r.retryable], ['lookup_not_answered', false]); assert.ok(cut.ms < whole.ms, `${cut.ms} of ${whole.ms} ms`); t.diagnostic(`${whole.ms} ms, cut after ${most}: ${cut.ms} ms`)
})

test('no connection and a stopped statement read as no answer; what the person has to do first keeps its own words', async () => {
  const none = new Db(w.url, 1, undefined, 100), env = Object.assign(Object.create(w.env), { db: none }), mei = await w.connect('mei', 'codex', { singleOrg: 'studio' }); let go!: () => void
  const busy = none.tx({}, () => new Promise<void>((r) => { go = r })), run = (op: string, input: Obj) => rejects(execute(env, mei.principal, getOp(op)!, input), 'UNAVAILABLE'); await new Promise((r) => setTimeout(r, 50))
  for (const [op, input] of [['search_assets', { query: '字幕' }], ['suggest_assets', { ...LOOK, explicit: true }]] as const) assert.deepEqual([(await run(op, input)).message, (await run(op, input)).details], ['这次没能查询组织资料，不代表组织没有合适的方法。请照常完成能做的部分。', { reason: 'lookup_not_answered' }])
  assert.equal((await run('whoami', {})).retryable, true); go(); await busy; await none.close()
  const free = await w.connect('mei', 'codex'); for (const op of ['search_assets', 'suggest_assets']) { const e = await rejects(free.call(op, op === 'search_assets' ? {} : LOOK), 'ORG_NOT_SELECTED'); assert.doesNotMatch(e.message, /没有.*方法/); assert.equal(e.details?.['reason'], undefined) }
  const off = await rejects(mei.call('suggest_assets', LOOK), 'PRECONDITION'); assert.equal(off.details?.['missing'], 'person')
})

test('one kind of client can be stopped: only that one gets quiet, asking goes on, and starting again widens nothing', async () => {
  const s = await startTestService(w); ends.push(s.close); const login = (user: string, clientName: string, autoLookup: boolean) => s.authorize({ user, clientName, singleOrg: 'studio', autoLookup }).then((a) => a.accessToken)
  const [codex, claude, never] = [await login('mei', 'Codex', true), await login('mei', 'Claude Code', true), await login('lin', 'Codex', false)]
  const rpc = async (token: string, method: string, params: Obj = {}) => (await (await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json() as Obj)['result']
  const start = async (token: string) => { const i = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } }), l = await rpc(token, 'tools/list'); return [i.instructions as string, JSON.stringify(l.tools)] }
  const look = async (token: string, more: Obj = {}) => { const r = await s.http(token, 'suggest_assets', { input: { ...LOOK, ...more } }); return r.status === 200 ? 'cards' : r.body['details'].missing as string }
  const seen = async (token: string) => (await s.http(token, 'whoami')).body['data'].connection.automatic_lookup as Obj, was = [await start(codex), await start(claude), await start(never)], agreed = await seen(codex)
  assert.deepEqual([await look(codex), await look(claude), await look(never)], ['cards', 'cards', 'person']); assert.equal('paused' in agreed, false)
  w.env.lookupOffFor = new Set(['codex'])
  try {
    const no = await s.http(codex, 'suggest_assets', { input: LOOK }); assert.deepEqual([no.status, no.body['code'], no.body['details'].missing], [422, 'PRECONDITION', 'service']); assert.match(no.body['message'], /^Automatic lookup is paused for this kind of client\. You can still ask for a method\. ./)
    assert.deepEqual([await look(claude), await look(codex, { explicit: true }), await look(never)], ['cards', 'cards', 'service'], 'the other kind, and whoever asks')
    assert.equal((await s.http(codex, 'search_assets', { input: { query: '字幕' } })).status, 200); assert.equal((await s.http(codex, 'report_use', { input: { ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 'subtitle_check' } })).body['details'].missing, 'service')
    assert.deepEqual([await start(codex), await start(claude)], [was[2], was[1]], 'the texts and the list of a client that asks first')
    assert.deepEqual(await seen(codex), { ...agreed, paused: true }); const all = (await s.http(codex, 'list_connections')).body['data'].connections as Obj[]; assert.ok(all.some((c) => c['client'] === 'codex')); for (const c of all) assert.equal(c['automatic_lookup'].paused, c['client'] === 'codex' ? true : undefined)
    const page = (await s.browser('mei').open('/connections')).text; assert.equal(page.split('服务暂时关闭了这类智能体的自动查找').length - 1, 1); assert.match(page, /已开启/)
  } finally { w.env.lookupOffFor = undefined }
  assert.deepEqual([await look(codex), await look(claude), await look(never)], ['cards', 'cards', 'person'], 'whoever had not agreed is still asked'); assert.deepEqual([await start(codex), await seen(codex)], [was[0], agreed])
})

test('an organization that takes nothing new: finding and reading go on, and an agent hears once why the rest does not', async () => {
  const s = await startTestService(w); ends.push(s.close); const token = (await s.authorize({ user: 'lin', clientName: 'Claude Code', singleOrg: 'studio', autoLookup: true })).accessToken
  const go = async (op: string, input: Obj) => { const r = await s.http(token, op, { input }); return r.status === 200 ? r.body['data'] as Obj : r.body }
  const PAUSED = 'This organization takes no new content now. Nothing was submitted. Finding and using methods works as usual. Do not try again and do not ask for more rights.', refused = (r: Obj) => assert.deepEqual([r['code'], r['retryable'], r['details'], r['message']], ['UNAVAILABLE', false, { reason: 'org_writes_paused' }, PAUSED])
  const use = { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 'subtitle_check' }, count = () => w.sql(`SELECT (SELECT count(*) FROM submissions)::int AS a, (SELECT count(*) FROM audit_log WHERE action LIKE 'use.%')::int AS b`), was = await count()
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`)
  try {
    assert.ok((await go('suggest_assets', LOOK))['cards'].length); assert.ok((await go('search_assets', { query: '字幕' }))['items'].length); assert.equal((await go('get_version', { ref: 'skill@1' }))['ref'], 'skill@1')
    refused(await go('prepare_share', share('skill'))); refused(await go('report_use', use)); assert.deepEqual(await count(), was)
  } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`) }
  assert.equal('code' in await go('report_use', use), false)
})

test('a version that was stopped in the middle of the work: recording its use says so, and the work is not lost', async () => {
  const lin = await w.connect('lin', 'claude_code', { singleOrg: 'studio' }); assert.equal((await lin.call('get_version', { ref: 'skill@1' })).ref, 'skill@1')
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE org_id='studio' AND asset_id='skill' AND revision=1; END $$`)
    try { const e = await rejects(lin.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 'subtitle_check' }), 'PRECONDITION'); assert.deepEqual([e.retryable, e.details], [false, { reason: 'version_stopped' }]); assert.deepEqual((await lin.call('suggest_assets', { ...LOOK, explicit: true })).cards.filter((c: Obj) => c['ref'] === 'skill@1'), []) }
  finally { await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='verified' WHERE org_id='studio' AND asset_id='skill' AND revision=1; END $$`) }
})
