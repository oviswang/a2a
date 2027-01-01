/** What a stranger, a careless client or a former member can send at the running service. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { Socket } from 'node:net'
import { gzipSync } from 'node:zlib'
import { newId, newSecret, sha256 } from '#core/util.ts'
import { allOps } from '#domain/registry.ts'
import { revealConnectorSecret } from '#domain/receipts.ts'
import { loadConfig } from '#service/config.ts'
import { esc } from '#service/html.ts'
import { sweepExpired } from '#service/jobs.ts'
import { Limiter } from '#service/limits.ts'
import { createProvider } from '#service/oauth.ts'
import { startTestService } from '#service/testing.ts'
import { drainOutbox } from '#domain/worker.ts'
import { world } from '../harness.ts'
import { share } from './assets-fixtures.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
const REGISTER = { method: 'POST', headers: { 'content-type': 'application/json' } }
const body = (uris: unknown[], more = {}) => JSON.stringify({ client_name: 'X', redirect_uris: uris, ...more })
const authorizeUrl = (client: string, redirect: string, more: Record<string, string> = {}) => `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: client, redirect_uri: redirect, response_type: 'code', scope: 'a2a a2a:session', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', ...more })}`
const LOCAL = 'http://127.0.0.1:33418/callback'

test('only the exact OAuth paths reach the authorization server, and it checks callbacks itself as well', async () => {
  const evil = body(['http://evil.test/cb'], { sector_identifier_uri: 'https://169.254.169.254/' })
  for (const path of ['/oauth/register/', '/OAuth/register', '/oauth/REGISTER', '/oauth//register', '/oauth/register%2f']) assert.equal((await fetch(s.origin + path, { ...REGISTER, body: evil })).status, 404, path)
  for (const path of ['/oauth/jwks/', '/Oauth/jwks', '/oauth/introspect', '/oauth/authorize/', '/.well-known/openid-configuration/']) assert.equal((await fetch(s.origin + path)).status, 404, path)
  assert.equal((await fetch(`${s.origin}/oauth/jwks`)).status, 200)
  assert.equal((await fetch(`${s.origin}/oauth/authorize`, { method: 'POST', body: new URLSearchParams({ client_id: 'x' }) })).status, 405)
  // Straight at the provider, as if a request had slipped past our own check.
  const provider = createProvider(s.env, s.config), add = (metadata: Record<string, unknown>) => provider.Client.validate({ client_id: 'c', token_endpoint_auth_method: 'none', ...metadata } as never)
  await assert.rejects(async () => add({ redirect_uris: ['http://evil.test/cb'], application_type: 'web' }))
  await assert.rejects(async () => add({ redirect_uris: ['https://ok.test/cb'], sector_identifier_uri: 'https://sector.test/x' }))
  const client = await s.register('X', 'https://127.0.0.1.evil.test/cb'), b = s.browser('lin'), page = await b.signedIn(await b.open(authorizeUrl(client, 'https://127.0.0.1.evil.test/cb')), 'lin')
  assert.doesNotMatch(page.text, /本机/); assert.match(page.text, /https:\/\/127\.0\.0\.1\.evil\.test/)
})

test('session mode is offered only to a client that calls back to this machine, is explained, and is never preselected', async () => {
  const b = s.browser('zhou'), hosted = await b.signedIn(await b.open(authorizeUrl(await s.register('Claude Code', 'https://client.test/cb'), 'https://client.test/cb')), 'zhou')
  assert.doesNotMatch(hosted.text, /value="session"/)
  assert.equal((await b.submit(hosted, { choice: 'session', decision: 'approve' })).status, 422)
  const mixed = await (await fetch(`${s.origin}/oauth/register`, { ...REGISTER, body: body([LOCAL, 'https://client.test/cb']) })).json() as { client_id: string }
  assert.doesNotMatch((await b.open(authorizeUrl(mixed.client_id, LOCAL))).text, /value="session"/)
  const local = await b.open(authorizeUrl(await s.register('Claude Code', LOCAL), LOCAL))
  assert.match(local.text, /value="session"/); const ways = [...local.text.matchAll(/<input type="radio"[^>]*>/g)].map((m) => m[0]); assert.ok(ways.length > 2 && ways.every((x) => /name="choice"/.test(x) && !/checked/.test(x)), ways.join()); assert.match(local.text, /受限资料，并执行敏感操作/)
  const c = await w.connect('zhou'), bind = await c.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })
  assert.match((await b.open(`/bind/${bind.binding_id}`)).text, /受限资料，并执行敏感操作/)
})

test('a preview made before rights narrowed is gone from its page, and so is the button', async () => {
  const mei = await w.session('mei', 'codex', 'studio'), asked = await mei.call('invite_member', { email: 'secret-guest@demo.invalid' }), b = s.browser('mei')
  const before = await b.signedIn(await b.open(`/confirm/${asked.intent_id}`), 'mei'); assert.match(before.text, /secret-guest/)
  await w.sql(`UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id='studio'`)
  const page = await b.open(`/confirm/${asked.intent_id}`)
  assert.match(page.text, /权限已变化/); assert.doesNotMatch(page.text, /secret-guest|value="approve"/)
})

test('response modes the pages cannot serve are refused, and not advertised', async () => {
  for (const at of ['openid-configuration', 'oauth-authorization-server']) assert.deepEqual((await (await fetch(`${s.origin}/.well-known/${at}`)).json() as any).response_modes_supported, ['query', 'fragment'])
  const client = await s.register('X')
  for (const mode of ['form_post', 'web_message']) assert.equal((await fetch(authorizeUrl(client, LOCAL, { response_mode: mode }), { redirect: 'manual' })).status, 400)
  assert.equal((await fetch(authorizeUrl(client, LOCAL, { response_mode: 'query' }), { redirect: 'manual' })).status, 303)
})

test('previews mark every invisible character, and leave line breaks and whole emoji alone', () => {
  const tag = [...'ignore'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')
  assert.match(esc(`核对${tag}`), /^核对(‹U\+E00[0-9A-F]{2}›){6}$/)
  for (const cp of [0x00ad, 0x034f, 0x061c, 0x115f, 0x180e, 0x200b, 0x2028, 0x202e, 0x2066, 0x2800, 0x3164, 0xfe0f, 0xfeff, 0xffa0, 0xe000, 0xe0100, 0x1d173]) assert.equal(esc(`a${String.fromCodePoint(cp)}b`), `a‹U+${cp.toString(16).toUpperCase().padStart(4, '0')}›b`)
  assert.equal(esc('a\ud800'), 'a‹U+D800›')
  assert.equal(esc('行一\n\t行二 ❤️ 👩🏽‍💻 1️⃣'), '行一\n\t行二 ❤️ 👩🏽‍💻 1️⃣')
  assert.equal(esc('👩\u200d字'), '👩‹U+200D›字')
})

test('broken input is a client error, never a server fault', async () => {
  const c = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' }), headers = { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'idempotency-key': 'k' }
  const deep = `${'['.repeat(20_000)}${']'.repeat(20_000)}`, rpc = (args: string) => `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_assets","arguments":${args}}}`
  for (const [path, sent] of [['/v1/ops/search_assets', `{"input":{"query":${deep}}}`], ['/mcp', rpc(`{"query":${deep}}`)], ['/v1/ops/get_version', '{"input":{"ref":"a\\u0000@1"}}'], ['/v1/ops/list_members', '{"input":{"cursor":"\\u0000"}}']] as const) {
    const r = await fetch(s.origin + path, { method: 'POST', headers, body: sent })
    assert.equal(r.status, 422, path); assert.equal(((await r.json()) as any).code, 'INVALID')
  }
  assert.ok((await fetch(`${s.origin}/v1/ops/search_assets`, { method: 'POST', headers, body: '{"input":{"query":"字幕"}}' })).ok)
  assert.equal((await fetch(authorizeUrl('a\0b', LOCAL), { redirect: 'manual' })).status, 400)
  const token = await fetch(`${s.origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'a\0b', code: 'c\0' }) })
  assert.ok(token.status >= 400 && token.status < 500, String(token.status))
  const named = await fetch(`${s.origin}/oauth/register`, { ...REGISTER, body: JSON.stringify({ client_name: 'a\0b', redirect_uris: [LOCAL] }) })
  assert.equal(((await named.json()) as any).client_name, 'a b')
  const register = async (name: string, uri = LOCAL) => { const r = await fetch(`${s.origin}/oauth/register`, { ...REGISTER, body: body([uri], { client_name: name }) }); return [r.status, ((await r.json()) as any).client_name] }
  assert.deepEqual([await register('a\ud800'), await register(`${'x'.repeat(79)}😀😀`), await register('X', 'https://ok.test/\ud800')], [[201, 'a'], [201, `${'x'.repeat(79)}😀`], [400, undefined]])
  assert.equal(w.logs.some((l) => /INTERNAL|server_error/.test(l)), false)
})

test('[N03] with the optional parts off, signing in, reading, sharing and exporting open no connection beyond this machine', async (t) => {
  // Every TCP or TLS connection of this process passes here, whichever library asks for it.
  const seen = new Set<string>(), connect = Socket.prototype.connect
  Socket.prototype.connect = function (this: Socket, ...args: any[]) {
    const o = [args].flat(2)[0]; seen.add(typeof o === 'object' ? o.path ?? o.host ?? 'localhost' : typeof args[1] === 'string' ? args[1] : String(o))
    return (connect as any).apply(this, args)
  } as typeof connect
  t.after(() => { Socket.prototype.connect = connect })
  // The probe itself works: a reserved address that nobody answers is noticed.
  const probe = new Socket(); probe.on('error', () => {}); probe.connect(9, '192.0.2.1'); probe.destroy(); assert(seen.delete('192.0.2.1'))

  const { accessToken } = await s.authorize({ user: 'mei', clientName: 'Claude Code', singleOrg: 'studio' }), call = async (op: string, input: Record<string, unknown> = {}) => { const r = await s.http(accessToken, op, { input }); assert.equal(r.status, 200, `${op} ${JSON.stringify(r.body)}`); return r.body.data }
  assert((await call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).cards.length > 0); assert((await call('search_assets', { query: '字幕' })).items.length > 0)
  const p = await call('prepare_share', share('knowledge')); await s.approvePage('mei', p.confirm_url)
  assert.equal((await call('commit_share', { intent_id: p.intent_id })).status, 'submitted')
  await drainOutbox(s.env)
  const mei = await w.session('mei', 'claude_code', 'studio'), { export_id } = await mei.confirmed('request_export', { scope: 'all' })
  await drainOutbox(w.env); assert.equal((await mei.call('export_status', { export_id })).status, 'ready')
  await fetch(`${s.origin}/healthz`, { headers: { connection: 'close' } })
  assert(seen.size > 0, 'the connections of this very test were noticed')
  assert.deepEqual([...seen].filter((h) => !['127.0.0.1', 'localhost', '::1'].includes(h) && !h.startsWith('/')), [])
})

test('every message of a batch counts, for the connection and for the organization', async (t) => {
  const tight = await startTestService(w, { limits: { connection: 10, org: 14, ip: 100_000 } }); t.after(tight.close)
  const batch = async (token: string, n: number) => (await fetch(`${tight.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(Array.from({ length: n }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' }))) })).status
  const a = await tight.authorize({ user: 'lin', clientName: 'A', singleOrg: 'studio' }), b = await tight.authorize({ user: 'zhou', clientName: 'B', singleOrg: 'studio' })
  assert.deepEqual([await batch(a.accessToken, 8), await batch(a.accessToken, 8)], [200, 429])
  assert.equal(await batch(b.accessToken, 8), 429)      // eight of the organization's fourteen are gone, and more after a's second try
})

test('the limiter keeps a bounded number of keys and drops the oldest first', () => {
  const l = new Limiter()
  for (let i = 0; i < 60_000; i++) l.hit(`k${i}`, 1, 0)
  assert.ok(l.size <= 50_000, String(l.size)); assert.ok(l.hit('k59999', 1, 1) > 0, 'recent keys are remembered')
  l.hit('next', 1, 60_001); assert.equal(l.size, 1, 'expired ones go at the next new key')
  assert.deepEqual([l.full('next', 1, 60_002) > 0, l.full('next', 2, 60_002), l.full('never', 1, 60_002), l.size], [true, 0, 0, 1])
})

test('someone removed cannot use up the budget of the organization', async (t) => {
  await w.join('former', 'studio')
  const tight = await startTestService(w, { limits: { connection: 100, org: 3, ip: 100_000 } }); t.after(tight.close)
  const single = await tight.authorize({ user: 'former', clientName: 'A', singleOrg: 'studio' }), session = await tight.authorize({ user: 'former', clientName: 'B', scope: 'a2a a2a:session' }), handle = newSecret()
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT $1,$2,id,user_id,'studio',1,1,'adapter',$4 FROM connections WHERE client_id=$3`, [newId('ctx'), sha256(handle), session.clientId, new Date(w.clock.getTime() + 3600_000)])
  await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1 WHERE user_id='user_former'`)
  for (let i = 0; i < 4; i++) for (const r of [await tight.http(single.accessToken, 'list_members'), await tight.http(session.accessToken, 'list_members', {}, { 'a2a-context': handle })]) assert.equal(r.body['code'], 'ORG_NOT_SELECTED')
  const mei = await tight.authorize({ user: 'mei', clientName: 'C', singleOrg: 'studio' })
  assert.equal((await tight.http(mei.accessToken, 'list_members')).status, 200)
})

test('a window opened for one organization is refused once its token belongs to another', async () => {
  const c = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'guild' }), as = (org: string) => s.http(c.accessToken, 'list_members', {}, { 'a2a-expected-org': org })
  assert.equal((await as('guild')).status, 200)
  for (const org of ['studio', 'nowhere', '']) assert.equal((await as(org)).body['code'], 'NEW_SESSION_REQUIRED')
  const none = await s.authorize({ user: 'lin', clientName: 'Codex' })
  assert.equal((await s.http(none.accessToken, 'whoami', {}, { 'a2a-expected-org': 'studio' })).body['code'], 'NEW_SESSION_REQUIRED')
  const mcp = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${c.accessToken}`, 'a2a-expected-org': 'studio', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })
  assert.equal(((await mcp.json()) as any).code, 'NEW_SESSION_REQUIRED')
})

test('business events: a stranger cannot use up a connector\'s limit, and compressed bodies are refused', async (t) => {
  const id = 'connector_hardening', event = JSON.stringify({ a: 1 })
  await w.sql(`INSERT INTO connector_grants(org_id,connector_id,source,projects,fields,purpose,retention_days,valid_until,key_ref,approved_by) VALUES ('studio',$1,'loomore','{"P1":"试点"}','{status}','试点',30,'2027-03-01T00:00:00Z','k','user_mei')`, [id])
  const tight = await startTestService(w, { trustProxyHops: 1, limits: { connection: 5, org: 100, ip: 100 } }); t.after(tight.close)
  const key = (await revealConnectorSecret(w.env, 'user_mei', id)).secret
  const send = (from: string, raw: Uint8Array | string, signed: boolean, headers = {}) => { const ts = String(Math.floor(w.clock.getTime() / 1000)); return fetch(`${tight.origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { 'x-forwarded-for': from, 'a2a-timestamp': ts, 'a2a-signature': `v1=${signed ? createHmac('sha256', key).update(`${ts}.`).update(raw).digest('hex') : '0'.repeat(64)}`, ...headers }, body: raw }) }
  for (let i = 0; i < 12; i++) assert.equal((await send(`198.51.100.${i % 4}`, event, false)).status, 401)
  const answers = []; for (let i = 0; i < 6; i++) answers.push((await send(`203.0.113.${i}`, event, true)).status)
  assert.deepEqual(answers, [422, 422, 422, 422, 422, 429], 'the genuine sender gets its whole five')
  assert.equal((await send('192.0.2.1', event, false)).status, 429)
  const packed = await send('192.0.2.9', gzipSync(event), true, { 'content-encoding': 'gzip' })
  assert.ok([413, 415, 422, 429].includes(packed.status)); assert.equal((await fetch(`${s.origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { 'content-encoding': 'gzip' }, body: gzipSync(event) })).status, 422)
})

test('MCP: writes require a caller\'s key, and every tool says whether a person will be asked', async () => {
  const c = await s.authorize({ user: 'mei', clientName: 'A2A Companion (Codex)', singleOrg: 'studio' })          // the one that gets the full list
  const rpc = async (method: string, params: object) => ((await (await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as any).result
  const tools = (await rpc('tools/list', {})).tools as any[]
  for (const tool of tools) {
    const op = allOps.find((o) => o.name === tool.name)!
    assert.deepEqual(tool._meta, { 'a2a/confirm': !op.confirm ? 'never' : op.confirmSometimes ? 'sometimes' : 'always', 'a2a/write': op.write }, tool.name)
    assert.equal((tool.inputSchema.required ?? []).includes('idempotency_key'), op.write && !op.repeatable, tool.name)
  }
  assert.equal(tools.length, allOps.filter((o) => !o.httpOnly && !['keep_document', 'erase_document'].includes(o.name)).length, 'all but what is switched off here')
  assert.equal(tools.find((x) => x.name === 'create_org')._meta['a2a/confirm'], 'always')
  const create = async (more: object) => { const r = (await rpc('tools/call', { name: 'create_org', arguments: { name: '组织', ...more } })).structuredContent; return r.data ?? r }
  for (const bad of [{}, { idempotency_key: '' }, { idempotency_key: 7 }, { idempotency_key: null }, { idempotency_key: 'k'.repeat(201) }]) assert.equal((await create(bad)).code, 'INVALID', JSON.stringify(bad))
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM confirmations WHERE action='create_org'`))[0].n, 0)
  const one = await create({ idempotency_key: 'k1' }), two = await create({ idempotency_key: 'k1' })
  assert.deepEqual([one.status, one.intent_id], ['confirmation_required', two.intent_id])
})

test('configuration: an empty cookie key and a forgotten NODE_ENV are both caught', () => {
  const open = { DATABASE_URL: 'x', APP_ORIGIN: 'https://api.a2a.fun', OIDC_ISSUER: 'https://login.a2a.fun', OIDC_CLIENT_ID: 'a', OIDC_CLIENT_SECRET: 'b' }
  assert.throws(() => loadConfig(open), /CONNECTOR_MASTER_KEY is required[\s\S]*OAUTH_JWKS is required|OAUTH_JWKS is required/)
  assert.throws(() => loadConfig({ ...open, APP_ORIGIN: 'http://127.0.0.1:1', MCP_RESOURCE: 'https://api.a2a.fun/mcp' }), /COOKIE_KEYS is required/)
  const good = 'c'.repeat(40)
  for (const keys of [`${good},`, `,${good}`, `${good},,${good}`, `${good},short`]) assert.throws(() => loadConfig({ ...open, COOKIE_KEYS: keys }), /COOKIE_KEYS must be at least 32/)
  assert.throws(() => loadConfig({ ...open, COOKIE_KEYS: `${good}, ${good}` }), (e: Error) => !/COOKIE_KEYS/.test(e.message))
})

test('sweep keeps the registration of a client that was approved, and keeps a cancelled export cancelled', async () => {
  const used = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' }), never = await s.register('Never used')
  await w.sql(`UPDATE oauth_store SET payload=payload||'{"client_id_issued_at":1}' WHERE model='Client'`)
  await w.sql(`DELETE FROM oauth_store WHERE model='Grant'`)                      // disconnected
  await sweepExpired(s.env)
  assert.deepEqual((await w.sql(`SELECT id FROM oauth_store WHERE model='Client' AND id IN ($1,$2)`, [used.clientId, never])).map((r) => r.id), [used.clientId])

  const past = new Date(w.clock.getTime() - 1000)
  await w.sql(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,status,rights_epoch,membership_epoch,object_key,block_reason,expires_at) VALUES
    ('studio','was-cancelled','user_mei','c','{}','blocked',1,1,'k1','cancelled',$1),('studio','was-open','user_mei','c','{}','ready',1,1,'k2',null,$1)`, [past])
  await sweepExpired(s.env)
  assert.deepEqual(await w.sql(`SELECT export_id, status, block_reason, object_key FROM exports WHERE export_id LIKE 'was-%' ORDER BY 1`), [{ export_id: 'was-cancelled', status: 'blocked', block_reason: 'cancelled', object_key: null }, { export_id: 'was-open', status: 'expired', block_reason: null, object_key: null }])
  assert.deepEqual(await w.sql(`SELECT action, object_ref FROM audit_log WHERE object_ref LIKE 'was-%'`), [{ action: 'export.expired', object_ref: 'was-open' }])
})
