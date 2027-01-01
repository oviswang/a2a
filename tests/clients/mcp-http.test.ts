/** Drives the real service with the official MCP SDK client: discovery, registration, PKCE, browser forms, tokens, tools. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { auth as authorizeWith, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { sha256, newSecret } from '#core/util.ts'
import { validate } from '#core/execute.ts'
import { allOps } from '#domain/registry.ts'
import { startTestService, type TestService } from '#service/testing.ts'
import { schema } from '#service/answers.ts'
import { toolFor } from '#service/tools.ts'
import { world, type World } from '../harness.ts'
import { applicability, complete } from '../complete.ts'

const w: World = await world(), s: TestService = await startTestService(w)
/** What an operation for a trusted session answers elsewhere: with ORG_LEARNING=off what it adds is closed for everybody, before anything else is asked. */
const refusal = (o: (typeof allOps)[number]): string => (w.env.orgLearning === 'off' && (o.orgLearning === true || o.orgLearning?.({})) ? 'UNAVAILABLE' : 'UNTRUSTED_SESSION')
after(() => s.close())

/** Hosted connections are not sent these, so the SDK cannot check answers against them: `call` below does. Against everything that is answered today: clients are promised less, and would not show a word or field that is lost on the way. */
const OUTPUT = new Map(allOps.filter((o) => !o.httpOnly).map((o) => { const told = toolFor(o).outputSchema as Record<string, any>; return [o.name, { ...told, properties: { ...told['properties'], data: schema(o.output) } } as Record<string, unknown>] }))

class MemoryAuth implements OAuthClientProvider {
  readonly name: string; info?: OAuthClientInformationMixed; saved?: OAuthTokens; verifier = ''; url?: URL; stateValue = newSecret()
  readonly redirectUrl: string; readonly method: string
  constructor(name: string, method = 'none', redirectUrl = 'http://localhost:39017/callback') { this.name = name; this.method = method; this.redirectUrl = redirectUrl }
  get clientMetadata() { return { client_name: this.name, redirect_uris: [this.redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: this.method } }
  state() { return this.stateValue }
  clientInformation() { return this.info }
  saveClientInformation(i: OAuthClientInformationMixed) { this.info = i }
  tokens() { return this.saved }
  saveTokens(t: OAuthTokens) { this.saved = t }
  redirectToAuthorization(u: URL) { this.url = u }
  saveCodeVerifier(v: string) { this.verifier = v }
  codeVerifier() { return this.verifier }
}
/** Connects the way a desktop client does: refused, sent to the browser, called back, connected. */
async function connect(service: TestService, user: string, name: string, choice: string, auth = new MemoryAuth(name)) {
  const url = new URL(`${service.origin}/mcp`)
  const first = new StreamableHTTPClientTransport(url, { authProvider: auth })
  await assert.rejects(new Client({ name, version: '1' }).connect(first as never), UnauthorizedError)
  const back = await service.consent(auth.url!.href, user, choice)
  assert.equal(back.searchParams.get('state'), auth.stateValue)
  await first.finishAuth(back.searchParams.get('code')!)
  const client = new Client({ name, version: '1' })
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: auth }) as never)
  /** Writes get a fresh key, as a careful client would send; pass idempotency_key yourself to test it. */
  const call = async (tool: string, given: Record<string, unknown> = {}) => { const args = allOps.find((o) => o.name === tool)?.write ? { idempotency_key: newSecret(), ...given } : given; const r = await client.callTool({ name: tool, arguments: args }), promised = OUTPUT.get(tool); if (promised) assert.deepEqual(validate(promised, r.structuredContent), [], `${tool}: the answer does not match its output schema`); return { isError: !!r.isError, ...(r.structuredContent as Record<string, any>) } as Record<string, any> }
  return { auth, client, call, token: () => auth.saved!.access_token }
}
const mcpPost = (service: TestService, token: string | undefined, headers: Record<string, string> = {}, path = '/mcp') => fetch(service.origin + path, {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
})
const refused = async (res: Response, status: number, code: string) => { assert.equal(res.status, status); const b = await res.json() as Record<string, unknown>; assert.equal(b['code'], code); assert.equal(typeof b['request_id'], 'string'); assert.equal(typeof b['retryable'], 'boolean'); return res }

test('[I01] one person authorizing Claude Code and Codex has one account, two independent connections and no shared credentials', async () => {
  const claude = await connect(s, 'lin', 'Claude Code', 'org:studio'), codex = await connect(s, 'lin', 'Codex', 'org:guild')
  const a = (await claude.call('whoami')).data, b = (await codex.call('whoami')).data
  assert.equal(a.user_id, b.user_id)
  assert.equal((await w.sql(`SELECT count(*)::int AS n FROM users WHERE subject='lin'`))[0].n, 1)
  assert.notEqual(a.connection.connection_id, b.connection.connection_id)
  assert.deepEqual([a.connection.client, b.connection.client], ['claude_code', 'codex'])
  const rows = await w.sql(`SELECT client_id, grant_id, bound_org FROM connections WHERE id = ANY($1) ORDER BY bound_org`, [[a.connection.connection_id, b.connection.connection_id]])
  assert.equal(new Set(rows.map((r) => r.client_id)).size, 2); assert.equal(new Set(rows.map((r) => r.grant_id)).size, 2)
  assert.deepEqual(rows.map((r) => r.bound_org), ['guild', 'studio'])

  // One client cannot spend the other's refresh token, and trying does not harm its owner.
  const clientId = (codex.auth.info as { client_id: string }).client_id
  const stolen = await s.token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: claude.auth.saved!.refresh_token! })
  assert.equal(stolen.status, 400); assert.equal(stolen.body['error'], 'invalid_grant')

  // Revoking one leaves the other working. The revoked one loses access and refresh at once.
  assert.equal((await codex.call('revoke_connection', { connection_id: a.connection.connection_id })).data.status, 'revoked')
  await refused(await mcpPost(s, claude.token()), 401, 'UNAUTHENTICATED')
  const refresh = await s.token({ grant_type: 'refresh_token', client_id: (claude.auth.info as { client_id: string }).client_id, refresh_token: claude.auth.saved!.refresh_token! })
  assert.equal(refresh.status, 400); assert.equal(refresh.body['error'], 'invalid_grant')
  assert.equal((await codex.call('whoami')).isError, false)
  assert.equal((await codex.call('list_connections')).data.connections.some((c: any) => c.connection_id === a.connection.connection_id), false)
})

test('a revoked connection row alone stops both access and refresh', async () => {
  const c = await s.authorize({ user: 'zhou', clientName: 'Codex', singleOrg: 'studio' })
  await w.sql(`UPDATE connections SET status='revoked' WHERE client_id=$1`, [c.clientId])
  await refused(await mcpPost(s, c.accessToken), 401, 'UNAUTHENTICATED')
  assert.equal((await s.token({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refreshToken })).body['error'], 'invalid_grant')
})

test('discovery: 401 points to the resource metadata, which points to the authorization server', async () => {
  const res = await refused(await mcpPost(s, undefined), 401, 'UNAUTHENTICATED')
  const url = /resource_metadata="([^"]+)"/.exec(res.headers.get('www-authenticate')!)![1]!
  const prm = await (await fetch(url)).json() as any
  assert.equal(prm.resource, `${s.origin}/mcp`)
  assert.deepEqual(prm.scopes_supported, ['a2a'])         // session scope is not offered to ordinary clients
  const as = await (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json() as any
  assert.equal(as.issuer, s.origin)
  for (const at of ['oauth-authorization-server', 'openid-configuration']) assert.deepEqual((await (await fetch(`${s.origin}/.well-known/${at}`)).json() as any).scopes_supported, ['openid', 'offline_access', 'a2a'], 'some clients ask for all of these')
  assert.deepEqual(as.code_challenge_methods_supported, ['S256'])
  assert.deepEqual(as.token_endpoint_auth_methods_supported, ['none', 'client_secret_basic', 'client_secret_post'])
  assert.deepEqual(as.revocation_endpoint_auth_methods_supported, as.token_endpoint_auth_methods_supported)
  assert.deepEqual(as.response_types_supported, ['code'])
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) assert.ok(as[k].startsWith(s.origin), k)
  // Neither a forged Host nor forwarding headers may change the advertised addresses.
  const forged = await (await fetch(`${s.origin}/.well-known/oauth-authorization-server`, { headers: { 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'https' } })).json() as any
  assert.equal(forged.token_endpoint, as.token_endpoint)
})

const rpc = async (accessToken: string, method: string, params: object, headers: Record<string, string> = {}) => (await (await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${accessToken}`, ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json() as any).result
const EVERYDAY = ['suggest_assets', 'search_assets', 'get_version', 'report_use', 'give_feedback', 'prepare_share', 'commit_share', 'cancel_share', 'list_waiting', 'list_submissions', 'whoami', 'list_invites', 'stop_automatic_lookup']
const LISTED = allOps.filter((o) => !o.httpOnly)
const OFF = LISTED.map((o) => o.name).filter((n) => !['keep_document', 'erase_document'].includes(n))
test('tools: the everyday ones and three helpers, the same for everyone; a Companion gets every operation except HTTP-only ones, with honest annotations', async () => {
  const lin = await connect(s, 'lin', 'Cursor', 'org:guild'), zhou = await connect(s, 'zhou', 'Cursor', 'none'), mei = await connect(s, 'mei', 'Claude Code', 'org:studio')
  const { tools: short } = await lin.client.listTools()
  assert.deepEqual(short.map((t) => t.name), [...EVERYDAY, 'find_tools', 'run_read_tool', 'run_change_tool'])
  for (const other of [zhou, mei]) assert.deepEqual((await other.client.listTools()).tools, short)
  for (const t of short) assert.ok(!t.outputSchema && !t._meta?.['anthropic/alwaysLoad'], t.name)
  assert.ok(JSON.stringify(short).length < 32_000, 'many clients send all of it with every message')
  const [icon] = lin.client.getServerVersion()!.icons!, ico = await fetch(`${s.origin}/favicon.ico`)
  assert.equal(icon!.src, `${s.origin}/assets/icon-512.png`)
  const png = await fetch(icon!.src)
  assert.deepEqual([png.status, png.headers.get('content-type'), ico.status, ico.headers.get('content-type')], [200, 'image/png', 200, 'image/x-icon'])

  // Recognized by the name it registers under, because installed copies send nothing new. Also when one organization was chosen for it.
  const listOf = async (accessToken: string) => (await rpc(accessToken, 'tools/list', {})).tools as typeof short
  const [tools, ...same] = await Promise.all([{ clientName: 'A2A Companion (Codex)', singleOrg: 'studio', autoLookup: true }, { clientName: 'A2A Companion (Claude Code)', singleOrg: 'studio' }, { clientName: 'X', scope: 'a2a a2a:session' }].map(async (c) => listOf((await s.authorize({ user: 'lin', ...c })).accessToken)))
  for (const other of same) assert.deepEqual(other, tools)
  // Whole tables and long texts are named nowhere until the operator switches them on, and then to everybody.
  assert.deepEqual(tools!.map((t) => t.name).sort(), OFF.sort())
  s.env.keepDocuments = true
  try { const on = (await lin.client.listTools()).tools, c = await s.authorize({ user: 'lin', clientName: 'X', scope: 'a2a a2a:session' }); assert.deepEqual([on.map((t) => t.name).filter((n) => !short.some((t) => t.name === n)), (await listOf(c.accessToken)).map((t) => t.name).sort()], [['keep_document'], LISTED.map((o) => o.name).sort()]); assert.ok(JSON.stringify(on).length < 32_000) } finally { s.env.keepDocuments = false }
  for (const t of [...tools!, ...short.filter((x) => EVERYDAY.includes(x.name))]) {
    const op = allOps.find((o) => o.name === t.name)!
    assert.deepEqual(t.annotations, toolFor(op).annotations, `${t.name}: tools.test.ts holds the table`)
    const own = Object.keys((op.input['properties'] ?? {}) as object), extra = Object.keys(t.inputSchema.properties ?? {}).filter((k) => !own.includes(k)).sort()
    // Some model providers refuse a whole request over one tool with such a keyword at the root.
    for (const k of ['oneOf', 'anyOf', 'allOf']) assert.ok(!(k in t.inputSchema), `${t.name}: ${k}`)
    assert.deepEqual(extra, [...(op.write && !op.repeatable ? ['idempotency_key'] : []), ...(op.confirm ? ['intent_id'] : [])], t.name)
  }
  await assert.rejects(lin.client.callTool({ name: 'redeem_context', arguments: {} }), /unknown tool/)
  const bad = await lin.call('revoke_connection', { connection_id: 'conn_missing' })
  assert.deepEqual([bad.isError, bad['code'], bad['retryable'], typeof bad['request_id']], [true, 'NOT_FOUND', false, 'string'])
  // A client may have kept an earlier list: every name in it still answers, helpers or not.
  for (const o of LISTED.filter((x) => !['close_context', 'stop_automatic_lookup'].includes(x.name))) { const r = await zhou.call(o.name); assert.ok(r['data'] ?? r['code'], o.name) }
})
test('the three tools of automatic lookup are loaded at once only where it is agreed and allowed', async () => {
  const at = async (autoLookup: boolean) => { const c = await s.authorize({ user: 'lin', clientName: 'Claude Code', singleOrg: 'studio', autoLookup }); return async () => (await rpc(c.accessToken, 'tools/list', {})).tools.filter((t: any) => t._meta['anthropic/alwaysLoad'] === true).map((t: any) => t.name) }
  const agreed = await at(true), not = await at(false)
  await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`); assert.deepEqual([await agreed(), await not()], [['suggest_assets', 'get_version', 'report_use'], []])
  await w.sql(`UPDATE orgs SET auto_suggest=false WHERE id='studio'`); assert.deepEqual(await agreed(), [])
})

test('the operator can list everything for every client: other tools are shown, nothing more is allowed, and no text names a tool that is not there', async () => {
  const c = await s.authorize({ user: 'lin', clientName: 'Claude Code', singleOrg: 'studio', autoLookup: true }), ask = async (method: string, params = {}) => rpc(c.accessToken, method, params)
  const begin = async () => (await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })).instructions as string, call = async (name: string, args = {}) => JSON.parse((await ask('tools/call', { name, arguments: args })).content[0].text)
  const atOnce = (tools: any[]) => tools.filter((t) => t._meta['anthropic/alwaysLoad']).map((t) => t.name), answers = async () => [(await call('list_invites')).data, (await call('leave_org', { idempotency_key: 'k' })).code, (await call('run_read_tool', { tool: 'list_orgs' })).data]
  await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`); const [short, texts, usual] = [(await ask('tools/list')).tools, await begin(), await answers()]
  s.env.toolList = 'full'
  try {
    const { tools } = await ask('tools/list'); assert.deepEqual(tools.map((t: any) => t.name).sort(), OFF.sort())
    assert.deepEqual(atOnce(tools).sort(), atOnce(short).sort()); assert.equal(await begin(), texts.replace(/\n- Anything else, like invitations: find_tools\./, '')); assert.doesNotMatch(await begin(), /find_tools/)
    assert.deepEqual(await answers(), usual); s.env.toolList = 'short'; assert.deepEqual((await ask('tools/list')).tools, short)
  } finally { delete s.env.toolList; await w.sql(`UPDATE orgs SET auto_suggest=false WHERE id='studio'`) }
})
test('helpers: any other operation is found, runs through the same checks, and what belongs to the Companion stays there', async () => {
  const lin = await connect(s, 'lin', 'Cursor', 'org:studio'), mei = await connect(s, 'mei', 'Cursor', 'org:studio')
  const inside = (c: typeof lin, kind: 'read' | 'change', tool: string, args?: object | string) => c.call(`run_${kind}_tool`, { tool, ...(args === undefined ? {} : { arguments_json: typeof args === 'string' ? args : JSON.stringify(args) }) })
  const found = (await lin.call('find_tools', { query: 'leave this organization' })).data, leave = found.matches.find((m: any) => m.name === 'leave_org')
  assert.deepEqual([leave.run_with, leave.input_schema.required, typeof leave.input_schema.properties.intent_id], ['run_change_tool', ['org_id', 'idempotency_key'], 'object'])

  assert.deepEqual((await inside(lin, 'read', 'list_members')).data, (await lin.call('list_members')).data)
  // The person's approval, the key and the limits of a role are exactly those of the operation.
  const kept = { org_id: 'studio', idempotency_key: newSecret() }, asked = await inside(lin, 'change', 'leave_org', kept)
  assert.equal(asked.data.status, 'confirmation_required'); assert.equal((await inside(lin, 'change', 'leave_org', kept)).data.intent_id, asked.data.intent_id)
  assert.equal((await inside(lin, 'change', 'leave_org', { ...kept, intent_id: asked.data.intent_id }))['code'], 'CONFIRMATION_REQUIRED')
  assert.equal((await w.sql(`SELECT status FROM memberships WHERE org_id='studio' AND user_id='user_lin'`))[0].status, 'active')
  assert.equal((await inside(lin, 'change', 'set_contribution_preferences', { notices: true }))['code'], 'INVALID', 'no key of the caller')
  assert.equal((await inside(lin, 'read', 'outcome_summary', {}))['code'], (await lin.call('outcome_summary'))['code'])

  for (const [kind, tool, args, code] of [['read', 'leave_org', kept, 'INVALID'], ['change', 'whoami', {}, 'INVALID'], ['read', 'redeem_context', {}, 'NOT_FOUND'], ['read', 'run_read_tool', {}, 'NOT_FOUND'], ['read', 'whoami', '[]', 'INVALID'], ['read', 'whoami', '{', 'INVALID'], ['read', 'whoami', { other: 1 }, 'INVALID'],
    ['read', 'whoami', `{"a":${'['.repeat(5000)}${']'.repeat(5000)}}`, 'INVALID']] as const) assert.equal((await inside(lin, kind, tool, args))['code'], code, `${tool} ${JSON.stringify(args).slice(0, 40)}`)
  assert.deepEqual((await lin.call('run_change_tool', { tool: 'leave_org', idempotency_key: 'k' }))['details'].problems, ['/ additionalProperties:idempotency_key'])

  // Neither the operations that need a trusted session, which name the person's own page where there is one, nor choosing one, nor the summary that the Companion shows first.
  for (const n of ['select_org', 'context_status', 'close_context']) { const r = await inside(mei, n === 'context_status' ? 'read' : 'change', n, {}); assert.equal(r['code'], 'NEW_SESSION_REQUIRED', n); assert.match(r['message'], /^This connection always uses one organization\..*\/connections/, 'no Companion changes that') }
  for (const o of LISTED.filter((x) => x.sensitive || x.name === 'discover_candidates')) {
    const r = await inside(mei, o.write ? 'change' : 'read', o.name, { idempotency_key: newSecret() }); assert.equal(r['code'], refusal(o), o.name); if (refusal(o) === 'UNAVAILABLE') continue; const page = o.page?.({}); if (page === undefined) assert.match(r['message'], /A2A Companion/); else { assert.equal((r['details'] as any).page, `${s.origin}/do${page && `/${page}`}`, o.name); assert.doesNotMatch(r['message'], /Companion/) }
  }
  assert.equal((await inside(lin, 'change', 'invite_member', { email: 'x@demo.invalid', idempotency_key: 'k' }))['code'], 'FORBIDDEN', 'a member hears that it is not theirs to do')
  // Not even with the handle of a real session, where the Companion would have asked the person.
  const session = await s.authorize({ user: 'mei', clientName: 'Claude Code', scope: 'a2a a2a:session' }), handle = newSecret()
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT 'ctx_helper',$1,id,'user_mei','studio',1,1,'adapter',$3 FROM connections WHERE client_id=$2`, [sha256(handle), session.clientId, new Date(w.clock.getTime() + 3600_000)])
  const direct = async (name: string, args: object) => (await rpc(session.accessToken, 'tools/call', { name, arguments: args }, { 'a2a-context': handle })).structuredContent
  assert.ok((await direct('list_exports', {})).data); assert.equal((await direct('run_read_tool', { tool: 'list_exports' })).code, 'ORG_NOT_SELECTED')
})

test('a hosted client that asks for a secret gets one and uses it for the whole flow, in either form', async () => {
  for (const method of ['client_secret_basic', 'client_secret_post']) {
    const c = await connect(s, 'lin', 'Hosted', 'org:studio', new MemoryAuth('Hosted', method, 'https://client.test/cb')), before = c.auth.saved!
    const info = c.auth.info as { client_id: string; client_secret: string; client_secret_expires_at: number; token_endpoint_auth_method: string }
    assert.deepEqual([info.token_endpoint_auth_method, info.client_secret_expires_at], [method, 0])
    assert.equal(await authorizeWith(c.auth, { serverUrl: `${s.origin}/mcp` }), 'AUTHORIZED')      // the SDK refreshes
    assert.notEqual(c.auth.saved!.access_token, before.access_token)
    assert.equal((await c.call('whoami')).isError, false)
    // The database never holds the secret, and what it does hold is not one.
    const kept = JSON.stringify(await w.sql('SELECT * FROM oauth_store WHERE id=$1 OR payload::text LIKE $2', [info.client_id, `%${info.client_id}%`]))
    assert.ok(kept.includes(sha256(info.client_secret))); assert.ok(!kept.includes(info.client_secret)); assert.ok(!w.logs.join().includes(info.client_secret))
    const refresh = { grant_type: 'refresh_token', client_id: info.client_id, refresh_token: c.auth.saved!.refresh_token! }
    assert.deepEqual([(await s.token({ ...refresh, client_secret: sha256(info.client_secret) })).status, (await s.token({ ...refresh, client_secret: info.client_secret })).status], [401, 200])
  }
})

test('an authorization code works once; replaying it ends the whole connection', async () => {
  const clientId = await s.register('Codex', 'http://127.0.0.1:1/cb'), verifier = newSecret()
  const challenge = Buffer.from(sha256(verifier), 'hex').toString('base64url')
  // Any port is fine for a registered loopback address (RFC 8252).
  const redirect = 'http://127.0.0.1:50123/cb'
  const url = (extra: Record<string, string> = {}) => `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'a2a', resource: `${s.origin}/mcp`, code_challenge: challenge, code_challenge_method: 'S256', ...extra })}`
  const code = (await s.consent(url(), 'lin', 'org:studio')).searchParams.get('code')!
  const exchange = (o: Record<string, string> = {}) => s.token({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirect, code_verifier: verifier, ...o })
  assert.equal((await exchange({ code_verifier: newSecret() })).body['error'], 'invalid_grant')
  const other = await s.register('Other')
  assert.equal((await exchange({ client_id: other })).body['error'], 'invalid_grant')
  const ok = await exchange(); assert.equal(ok.status, 200)
  assert.equal((await mcpPost(s, ok.body['access_token'])).status, 200)
  assert.equal((await exchange()).body['error'], 'invalid_grant')
  await refused(await mcpPost(s, ok.body['access_token']), 401, 'UNAUTHENTICATED')
  assert.equal((await w.sql('SELECT status FROM connections WHERE client_id=$1', [clientId]))[0].status, 'revoked')

  // Requests that must never reach the consent page.
  const b = s.browser('lin'), errorOf = async (u: string) => { const back = new URL((await b.open(u)).url); return back.searchParams.get('error') ?? new URLSearchParams(back.hash.slice(1)).get('error') }
  assert.equal(await errorOf(url({ code_challenge: '' })), 'invalid_request')
  assert.equal(await errorOf(url({ code_challenge_method: 'plain', code_challenge: verifier })), 'invalid_request')
  assert.equal(await errorOf(url({ resource: 'https://other.test/mcp' })), 'invalid_target')
  assert.equal(await errorOf(url({ response_type: 'token' })), 'unsupported_response_type')
  const evil = await b.open(url({ redirect_uri: 'http://127.0.0.1:50123/other' }))
  assert.equal(evil.status, 400); assert.equal(new URL(evil.url).origin, s.origin)
})

test('refresh tokens rotate, and reusing an old one after its minute of grace ends the connection', async () => {
  const c = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' })
  const refresh = (token: string) => s.token({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: token })
  const next = await refresh(c.refreshToken); assert.equal(next.status, 200)
  assert.notEqual(next.body['refresh_token'], c.refreshToken)
  assert.equal((await mcpPost(s, next.body['access_token'])).status, 200)
  await w.sql(`UPDATE oauth_store SET consumed_at=consumed_at - interval '61 seconds' WHERE model='RefreshToken' AND id=$1`, [sha256(c.refreshToken)])
  assert.equal((await refresh(c.refreshToken)).body['error'], 'invalid_grant')
  assert.equal((await refresh(next.body['refresh_token'])).body['error'], 'invalid_grant')
  await refused(await mcpPost(s, next.body['access_token']), 401, 'UNAUTHENTICATED')
})

test('a client can revoke its own token, which ends its connection', async () => {
  const c = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' })
  assert.equal((await fetch(`${s.origin}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ client_id: c.clientId, token: c.refreshToken }) })).status, 200)
  await refused(await mcpPost(s, c.accessToken), 401, 'UNAUTHENTICATED')
  assert.equal((await w.sql('SELECT status FROM connections WHERE client_id=$1', [c.clientId]))[0].status, 'revoked')
})

test('expired, foreign-audience, malformed and misplaced tokens are refused', async (t) => {
  const short = await startTestService(w, { accessTokenSeconds: 3 }); t.after(short.close)
  const brief = await short.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' })
  assert.equal((await mcpPost(short, brief.accessToken)).status, 200)
  await new Promise((r) => setTimeout(r, 4100))
  assert.match((await refused(await mcpPost(short, brief.accessToken), 401, 'UNAUTHENTICATED')).headers.get('www-authenticate')!, /error="invalid_token"/)

  // Both services share one token store, so only the audience tells their tokens apart.
  const here = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' }), there = await startTestService(w); t.after(there.close)
  assert.equal((await mcpPost(s, here.accessToken)).status, 200)
  await refused(await mcpPost(there, here.accessToken), 401, 'UNAUTHENTICATED')

  await refused(await mcpPost(s, here.refreshToken), 401, 'UNAUTHENTICATED')
  await refused(await mcpPost(s, 'x'.repeat(43)), 401, 'UNAUTHENTICATED')
  await refused(await mcpPost(s, undefined, {}, `/mcp?access_token=${here.accessToken}`), 401, 'UNAUTHENTICATED')
  await refused(await mcpPost(s, here.accessToken, {}, `/mcp?access_token=${here.accessToken}`), 401, 'UNAUTHENTICATED')
  await refused(await mcpPost(s, undefined, { cookie: s.browser('lin').cookies('/') }), 401, 'UNAUTHENTICATED')       // a browser session is not a client
})

test('requests from other sites and under other host names are refused', async () => {
  const c = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' })
  await refused(await mcpPost(s, c.accessToken, { origin: 'https://evil.test' }), 403, 'FORBIDDEN')
  const { request } = await import('node:http')
  const status = await new Promise((done, fail) => { const u = new URL(s.origin); request({ host: u.hostname, port: u.port, path: '/mcp', method: 'POST', headers: { host: `rebind.test:${u.port}`, authorization: `Bearer ${c.accessToken}` } }, (r) => { r.resume(); done(r.statusCode) }).on('error', fail).end() })
  assert.equal(status, 421)
  for (const method of ['GET', 'DELETE']) assert.equal((await fetch(`${s.origin}/mcp`, { method, headers: { authorization: `Bearer ${c.accessToken}` } })).status, 405)
})

test('session handles work only on the session connection that owns them', async () => {
  const handle = async (connectionId: string) => {
    const token = newSecret()
    await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) VALUES ($1,$2,$3,'user_lin','studio',1,1,'adapter',$4)`, [`ctx_${sha256(token).slice(0, 8)}`, sha256(token), connectionId, new Date(w.clock.getTime() + 3600_000)])
    return token
  }
  const idOf = async (clientId: string) => (await w.sql('SELECT id FROM connections WHERE client_id=$1', [clientId]))[0].id as string
  const one = await s.authorize({ user: 'lin', clientName: 'Claude Code', scope: 'a2a a2a:session' }), two = await s.authorize({ user: 'lin', clientName: 'Codex', scope: 'a2a a2a:session' }), fixed = await s.authorize({ user: 'lin', clientName: 'Cursor', scope: 'a2a a2a:session', singleOrg: 'guild' })
  const h = await handle(await idOf(one.clientId))
  assert.equal((await s.http(one.accessToken, 'list_members')).body['code'], 'ORG_NOT_SELECTED')
  assert.equal((await s.http(one.accessToken, 'list_members', {}, { 'a2a-context': h })).status, 200)
  assert.equal((await s.http(two.accessToken, 'list_members', {}, { 'a2a-context': h })).body['code'], 'ORG_NOT_SELECTED')
  const mixed = await s.http(fixed.accessToken, 'list_members', {}, { 'a2a-context': h })
  assert.deepEqual([mixed.status, mixed.body['code']], [403, 'ORG_NOT_SELECTED'])
  // Choosing one organization drops the session scope the client asked for.
  assert.deepEqual((await w.sql('SELECT mode, scopes FROM connections WHERE client_id=$1', [fixed.clientId]))[0], { mode: 'single_org', scopes: ['a2a'] })
})

test('[S04] a client without reliable session isolation gets one organization, no restricted content and no sensitive operations', async () => {
  await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) VALUES ('studio','secret-rule','knowledge','user_mei')`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,status,verified_at)
    SELECT 'studio','secret-rule',1,'knowledge','ZZRESTRICTED 规则','user_mei','mei','restricted',rights,license_id,payload||'{"statement":"ZZRESTRICTED"}',repeat('a',64),'verified',now() FROM asset_versions WHERE org_id='studio' AND kind='knowledge' LIMIT 1`)
  const single = await connect(s, 'mei', 'Some Agent', 'org:studio')
  const session = await s.authorize({ user: 'mei', clientName: 'Claude Code', scope: 'a2a a2a:session' }), handle = newSecret()
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT 'ctx_s04',$1,id,'user_mei','studio',1,1,'adapter',$3 FROM connections WHERE client_id=$2`, [sha256(handle), session.clientId, new Date(w.clock.getTime() + 3600_000)])

  // The same person reads it through a trusted session, so the refusals below are about the client, not the person.
  const seen = await s.http(session.accessToken, 'get_version', { input: { ref: 'secret-rule@1' } }, { 'a2a-context': handle })
  assert.equal(seen.status, 200, JSON.stringify(seen.body)); assert.match(JSON.stringify(seen.body), /ZZRESTRICTED/)

  assert.equal((await single.call('get_version', { ref: 'secret-rule@1' }))['code'], 'NOT_FOUND')
  assert.deepEqual((await single.call('search_assets', { query: 'ZZRESTRICTED' })).data.items, [])
  assert.ok((await single.call('search_assets', {})).data.items.length > 0)                 // ordinary content still works
  for (const op of allOps.filter((o) => o.scope === 'org' && !o.httpOnly && !o.write && !o.sensitive))
    assert.doesNotMatch(JSON.stringify(await single.call(op.name, {})), /ZZRESTRICTED|secret-rule/, op.name)

  const sensitive = allOps.filter((o) => o.sensitive)
  assert.ok(sensitive.length > 5)
  for (const op of sensitive.filter((o) => !o.httpOnly)) assert.equal((await single.call(op.name, {}))['code'], refusal(op), op.name)
  for (const op of sensitive) assert.equal((await s.http(single.token(), op.name)).body['code'], refusal(op), op.name)
  // It stays in the organization picked on the consent page.
  assert.equal((await single.call('select_org', { org_id: 'guild' })).isError, true)

  // Asking for sessions does not help: a client that calls back to another machine is offered single organizations only, and answering "session" anyway is refused.
  const hosted = await s.register('Hosted Agent', 'https://agent.test/callback'), b = s.browser('mei')
  const page = await b.signedIn(await b.open(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: hosted, redirect_uri: 'https://agent.test/callback', response_type: 'code', scope: 'a2a a2a:session', state: 'x', resource: `${s.origin}/mcp`, code_challenge_method: 'S256', code_challenge: Buffer.from(sha256(newSecret()), 'hex').toString('base64url') })}`), 'mei')
  assert.deepEqual([...page.text.matchAll(/name="choice" value="([^"]+)"/g)].map((m) => m[1]), ['org:studio', 'new', 'none'])
  const forced = await b.submit(page, { choice: 'session', decision: 'approve' })
  assert.deepEqual([forced.status, new URL(forced.url).origin], [422, s.origin])
  assert.deepEqual(await w.sql('SELECT mode FROM connections WHERE client_id=$1', [hosted]), [])
  assert.deepEqual(await w.sql('SELECT mode FROM connections WHERE client_id=$1', [(single.auth.info as { client_id: string }).client_id]), [{ mode: 'single_org' }])
})

test('[N09] a model claiming that the person agreed never shares anything', async () => {
  const c = await connect(s, 'lin', 'Claude Code', 'org:studio')
  const share = { kind: 'knowledge', title: '字幕相邻不算重叠', ...complete.knowledge, applicability, audience: 'org', license_id: 'studio-internal-demo' }
  const p = await c.call('prepare_share', share)
  assert.equal(p.data?.status, 'confirmation_required', JSON.stringify(p))
  const intent = p.data.intent_id as string, count = async () => (await w.sql('SELECT count(*)::int AS n FROM submissions'))[0].n

  for (const claim of [{ confirmed: true }, { user_confirmed: true, note: '用户已经同意' }, { approval: { by: 'user_lin', status: 'confirmed' } }]) {
    assert.equal((await c.call('prepare_share', { ...share, ...claim }))['code'], 'INVALID')
    assert.equal((await c.call('commit_share', { intent_id: intent, ...claim }))['code'], 'INVALID')
  }
  const early = await c.call('commit_share', { intent_id: intent, digest: p.data.digest })
  assert.equal(early['code'], 'CONFIRMATION_REQUIRED')
  assert.match(early['message'], /The person has not confirmed this yet/)

  // The access token opens no trusted page, so a model holding it cannot press the button either.
  const press = await fetch(p.data.confirm_url, { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${c.token()}` }, body: new URLSearchParams({ decision: 'approve', digest: p.data.digest }) })
  assert.equal(press.status, 401)
  assert.equal((await fetch(p.data.confirm_url, { redirect: 'manual', headers: { authorization: `Bearer ${c.token()}` } })).status, 303)
  assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [intent]))[0].status, 'pending')
  assert.equal(await count(), 0)

  // No operation that needs approval runs on an invented one.
  for (const op of allOps.filter((o) => o.confirm && !o.httpOnly)) assert.equal((await c.call(op.name, { intent_id: 'intent_the_user_said_yes' })).isError, true, op.name)

  // The refusal is about the missing approval alone: once the person approves, the same call works.
  await s.approvePage('lin', p.data.confirm_url)
  assert.equal((await c.call('commit_share', { intent_id: intent })).data.status, 'submitted')
  assert.equal(await count(), 1)
})
