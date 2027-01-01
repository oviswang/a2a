/** Configuration, the HTTP adapter, limits, background work and process lifetime. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { newId, newSecret, sha256 } from '#core/util.ts'
import { CORE_FIELDS } from '#domain/business/events.ts'
import { allOps } from '#domain/registry.ts'
import { drainOutbox } from '#domain/worker.ts'
import { devJwks, loadConfig } from '#service/config.ts'
import { envFrom } from '#service/env.ts'
import { sweepExpired } from '#service/jobs.ts'
import { Limiter } from '#service/limits.ts'
import { fileObjects } from '#service/objects.ts'
import { startTestService } from '#service/testing.ts'
import { startService, world } from '../harness.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())

/** A session-mode token plus a handle bound to one org, arranged the way the Companion would end up with it. */
async function bound(user: string, org: string) {
  const c = await s.authorize({ user, clientName: 'Claude Code', scope: 'a2a a2a:session' }), handle = newSecret()
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT $1,$2,id,user_id,$3,1,1,'adapter',$5 FROM connections WHERE client_id=$4`, [newId('ctx'), sha256(handle), org, c.clientId, new Date(w.clock.getTime() + 8 * 3600_000)])
  return (op: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) => s.http(c.accessToken, op, body, { 'a2a-context': handle, ...headers })
}

const PROD = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://app@db/a2a', APP_ORIGIN: 'https://a2a.fun', OIDC_ISSUER: 'https://login.a2a.fun', OIDC_CLIENT_ID: 'a2a', OIDC_CLIENT_SECRET: 's'.repeat(40),
  OBJECT_STORE: 'file:///data', CONNECTOR_MASTER_KEY: 'k'.repeat(40), COOKIE_KEYS: 'c'.repeat(40), OAUTH_JWKS: JSON.stringify(devJwks()), ORG_CREATION: 'open', TOOL_LIST: 'full', ORG_LEARNING: 'on', TRUST_PROXY_HOPS: '2' }

test('configuration: production refuses anything unsafe, and names keys without values', () => {
  const ok = loadConfig(PROD)
  assert.equal(ok.mcpResource, 'https://a2a.fun/mcp')
  assert.deepEqual([ok.evalLimits, ok.exportHours, ok.devLogin], [{ maxCalls: 0, maxCostMinor: 0 }, 24, false])
  const bad: [Record<string, string | undefined>, RegExp][] = [
    [{ DEV_LOGIN: '1' }, /DEV_LOGIN/], [{ APP_ORIGIN: 'http://a2a.fun' }, /APP_ORIGIN must use https/], [{ APP_ORIGIN: 'https://api.a2a.example' }, /placeholder/], [{ APP_ORIGIN: 'https://127.0.0.1' }, /local host/],
    [{ MCP_RESOURCE: 'https://api.a2a.example/mcp' }, /MCP_RESOURCE/], [{ OIDC_ISSUER: 'https://login.demo.invalid' }, /OIDC_ISSUER/], [{ OIDC_ISSUER: 'http://login.a2a.fun' }, /OIDC_ISSUER must use https/],
    [{ COOKIE_KEYS: 'short' }, /COOKIE_KEYS/], [{ CONNECTOR_MASTER_KEY: 'hunter2' }, /CONNECTOR_MASTER_KEY/], [{ OAUTH_JWKS: '{"keys":[{"kty":"RSA"}]}' }, /OAUTH_JWKS/], [{ OBJECT_STORE: 's3://x' }, /OBJECT_STORE/], [{ PORT: '-1' }, /PORT/],
    ...['DATABASE_URL', 'APP_ORIGIN', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OBJECT_STORE', 'CONNECTOR_MASTER_KEY', 'COOKIE_KEYS', 'OAUTH_JWKS', 'ORG_CREATION', 'TOOL_LIST', 'ORG_LEARNING', 'TRUST_PROXY_HOPS'].map((k) => [{ [k]: undefined }, new RegExp(`${k} is required`)] as [Record<string, undefined>, RegExp]),
  ]
  for (const [change, expected] of bad) assert.throws(() => loadConfig({ ...PROD, ...change }), (e: Error) => { assert.match(e.message, expected); assert.doesNotMatch(e.message, /hunter2|ssss|a2a\.example/); return true })
  assert.throws(() => loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1', APP_ORIGIN: 'https://a2a.fun' }), /loopback/)       // even when NODE_ENV was forgotten
  assert.equal(loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1' }).appOrigin, 'http://127.0.0.1:8787')
  // None is an answer as well, but only one that somebody gave.
  assert.deepEqual([ok.trustProxyHops, loadConfig({ ...PROD, TRUST_PROXY_HOPS: '0' }).trustProxyHops, loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1' }).trustProxyHops], [2, 0, 0])
})

test('configuration: time limits and who may create organizations are set by the operator, within bounds, and reach the service', async () => {
  const env = (more: Record<string, string>) => envFrom(loadConfig({ ...PROD, ...more }), w.env.db)
  const usual = env({}); assert.deepEqual([usual.ttl, usual.orgCreation, usual.maxOrgsPerPerson], [{ contextHours: 8, confirmMinutes: 10, ticketMinutes: 5, exportHours: 24 }, 'open', 5])
  const set = env({ CONFIRM_TTL_MINUTES: '60', DOWNLOAD_TTL_MINUTES: '1', ORG_CREATION: 'Boss@Corp.test, a2a.fun', MAX_ORGS_PER_PERSON: '1' })
  assert.deepEqual([set.ttl.confirmMinutes, set.ttl.ticketMinutes, set.orgCreation, set.maxOrgsPerPerson], [60, 1, ['boss@corp.test', 'a2a.fun'], 1])
  assert.deepEqual(env({ ORG_CREATION: 'closed' }).orgCreation, []); assert.deepEqual([[...env({}).lookupOffFor!], [...env({ LOOKUP_OFF_FOR: 'Codex, cursor' }).lookupOffFor!]], [[], ['codex', 'cursor']]); assert.deepEqual([...env({ SCHEDULES_OFF_FOR: 'muse' }).schedulesOffFor!], ['muse'])
  assert.deepEqual([env({}).storageLimit, env({ ORG_STORAGE_MB: '0' }).storageLimit, env({ ORG_STORAGE_MB: '7' }).storageLimit], [100 << 20, 0, 7 << 20], 'a public service limits what one organization stores unless told otherwise')
  for (const [k, ...values] of [['CONFIRM_TTL_MINUTES', '0', '61', 'x'], ['DOWNLOAD_TTL_MINUTES', '0', '16'], ['MAX_ORGS_PER_PERSON', '0', '-1'], ['TRUST_PROXY_HOPS', '6', '-1', 'two'], ['ORG_CREATION', 'opne', 'a@b.test,', 'open,a2a.fun', 'closed, a@b.test'], ['LOOKUP_OFF_FOR', 'codx', 'codex,', 'all'], ['TOOL_LIST', 'ful', 'short,full', 'SHORT'], ['ORG_LEARNING', 'maybe', 'OFF', 'true', 'on,off']] as const) for (const v of values) assert.throws(() => env({ [k]: v }), new RegExp(`- ${k} must be`), `${k}=${v}`)
  assert.deepEqual([env({}).toolList, env({ TOOL_LIST: 'short' }).toolList, loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1' }).toolList], ['full', 'short', 'short'])
  for (const TOOL_LIST of ['short', 'full']) for (const ORG_LEARNING of ['on', 'off']) { const both = env({ TOOL_LIST, ORG_LEARNING }); assert.deepEqual([both.toolList, both.orgLearning], [TOOL_LIST, ORG_LEARNING]) }
  assert.equal(loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1' }).orgLearning, 'on')
  for (const required of [/\{ key: TOOL_LIST, value: (short|full) \}/, /\{ key: ORG_LEARNING, value: "(on|off)" \}/]) assert.match(await readFile('render.yaml', 'utf8'), required, 'or the next deployment does not start')
  assert.equal(loadConfig({ DATABASE_URL: 'x', DEV_LOGIN: '1' }).orgCreation, 'open')                  // only on a developer's own machine
})

test('configuration: whole tables and long texts can be kept only where it says on', async () => {
  const of = (KEEP_DOCUMENTS?: string) => envFrom(loadConfig({ ...PROD, ...(KEEP_DOCUMENTS === undefined ? {} : { KEEP_DOCUMENTS }) }), w.env.db).keepDocuments
  assert.deepEqual([of(), of(''), of('off'), of('on')], [false, false, false, true]); assert.throws(() => of('true'), /- KEEP_DOCUMENTS must be on or off/); assert.match(await readFile('render.yaml', 'utf8'), /\{ key: KEEP_DOCUMENTS, value: "(on|off)" \}/, 'in quotes, or it is true or false')
})

test('configuration: who reads what people tell the A2A.FUN team, whether they may, and what is running', async () => {
  const env = (more: Record<string, string>) => envFrom(loadConfig({ ...PROD, ...more }), w.env.db), of = (more: Record<string, string>) => { const e = env(more); return [e.platformFeedback, e.team, e.commit] }, commit = '0123456789abcdef'.repeat(3).slice(0, 40)
  assert.deepEqual(of({}), ['off', [], undefined]); assert.deepEqual(of({ PLATFORM_FEEDBACK: '', TEAM_EMAILS: ' ', RENDER_GIT_COMMIT: 'main' }), ['off', [], undefined], 'left empty is off, and needs nothing else')
  assert.deepEqual(of({ PLATFORM_FEEDBACK: 'on', TEAM_EMAILS: ' Mei@Demo.Invalid, li.na+x@demo.invalid', RENDER_GIT_COMMIT: commit }), ['on', ['mei@demo.invalid', 'li.na+x@demo.invalid'], commit]); assert.deepEqual(of({ TEAM_EMAILS: 'mei@demo.invalid' })[0], 'off')
  for (const [more, says] of [[{ PLATFORM_FEEDBACK: 'ON', TEAM_EMAILS: 'mei@demo.invalid' }, /- PLATFORM_FEEDBACK must be on or off/], [{ PLATFORM_FEEDBACK: 'true' }, /- PLATFORM_FEEDBACK must be/], [{ PLATFORM_FEEDBACK: 'on' }, /- PLATFORM_FEEDBACK=on needs TEAM_EMAILS/],
    ...['hunter2', 'demo.invalid', '@demo.invalid', 'hunter2@demo', 'mei@demo.invalid,', 'mei@demo.invalid hunter2@demo.invalid', 'mei@demo.invalid;hunter2@demo.invalid'].map((TEAM_EMAILS) => [{ TEAM_EMAILS }, /- TEAM_EMAILS must be/] as const)] as [Record<string, string>, RegExp][]) assert.throws(() => env(more), (e: Error) => { assert.match(e.message, says, JSON.stringify(more)); assert.doesNotMatch(e.message, /hunter2|mei|demo/); return true })
  const file = await readFile('render.yaml', 'utf8'); assert.match(file, /\{ key: PLATFORM_FEEDBACK, value: "(on|off)" \}/, 'in quotes, or it is true or false'); assert.match(file, /\{ key: TEAM_EMAILS, sync: false \}/, 'an address is personal data'); assert.doesNotMatch(file, /@/)
})

test('HTTP: same results and one error shape', async () => {
  const c = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' })
  const ok = await s.http(c.accessToken, 'whoami')
  assert.equal(ok.status, 200); assert.equal(ok.body['data'].user_id, 'user_lin'); assert.equal(ok.headers.get('x-request-id'), ok.body['request_id'])
  const auth = { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json' }, raw = (path: string, body: string, headers: Record<string, string> = auth) => fetch(s.origin + path, { method: 'POST', headers, body })
  const cases: [Promise<Response>, number, string][] = [
    [raw('/v1/ops/whoami', '{}', {}), 401, 'UNAUTHENTICATED'], [raw('/v1/ops/nothing', '{}'), 404, 'NOT_FOUND'], [raw('/v1/nothing', '{}'), 404, 'NOT_FOUND'], [raw('/v1/ops/whoami', '{"input":'), 422, 'INVALID'],
    [raw('/v1/ops/whoami', '{"org":"guild"}'), 422, 'INVALID'], [raw('/v1/ops/whoami', '{"input":{"org_id":"guild"}}'), 422, 'INVALID'], [raw('/v1/ops/whoami', '{"intent_id":"x"}'), 422, 'INVALID'],
    [raw('/v1/ops/revoke_connection', '{"input":{"connection_id":"x"}}'), 422, 'INVALID'],      // no Idempotency-Key
    [raw('/v1/ops/whoami', JSON.stringify({ input: { x: 'x'.repeat(1_100_000) } })), 413, 'INVALID'], [raw('/v1/ops/invite_member', '{"input":{}}', { ...auth, 'idempotency-key': 'k' }), 403, 'FORBIDDEN'],
    [fetch(`${s.origin}/nowhere`), 404, 'NOT_FOUND'], [raw('/v1/ops/whoami', '{}', { ...auth, origin: 'https://evil.test' }), 403, 'FORBIDDEN'],
  ]
  for (const [i, [res, status, code]] of cases.entries()) {
    const r = await res, b = await r.json() as Record<string, unknown>
    assert.deepEqual([r.status, b['code'], typeof b['message'], typeof b['retryable'], b['request_id']], [status, code, 'string', 'boolean', r.headers.get('x-request-id')], `case ${i}`)
  }
})

test('HTTP: Idempotency-Key replays the first answer and refuses different content', async () => {
  const c = await s.authorize({ user: 'zhou', clientName: 'Codex' }), key = { 'idempotency-key': 'same' }
  const one = await s.http(c.accessToken, 'create_org', { input: { name: '周的组织' } }, key), two = await s.http(c.accessToken, 'create_org', { input: { name: '周的组织' } }, key)
  assert.equal(one.body['data'].intent_id, two.body['data'].intent_id)
  assert.equal((await s.http(c.accessToken, 'create_org', { input: { name: '别的组织' } }, key)).body['code'], 'IDEMPOTENCY_CONFLICT')
  await s.approvePage('zhou', one.body['data'].confirm_url)
  const done = await s.http(c.accessToken, 'create_org', { intent_id: one.body['data'].intent_id }, key), retry = await s.http(c.accessToken, 'create_org', { intent_id: one.body['data'].intent_id }, key)
  assert.equal(done.body['data'].created, true); assert.deepEqual(done.body['data'], retry.body['data'])
})

test('OpenAPI 3.1 covers every operation, and every schema in it compiles', async () => {
  const doc = await (await fetch(`${s.origin}/v1/openapi.json`)).json() as any
  assert.equal(doc.openapi, '3.1.0')
  for (const op of allOps) {
    const p = doc.paths[`/v1/ops/${op.name}`].post
    assert.equal(p.operationId, op.name); assert.equal(p.parameters.some((x: any) => x.$ref.endsWith('IdempotencyKey')), op.write && !op.repeatable, op.name)
    const ajv = new Ajv2020({ strict: false, validateFormats: false })
    ajv.compile(p.requestBody.content['application/json'].schema); ajv.compile(p.responses[200].content['application/json'].schema)
  }
  for (const path of ['/v1/connectors', '/v1/imports/preview', '/v1/imports/commit', '/v1/connectors/{id}/events']) assert.ok(doc.paths[path], path)
  for (const status of [401, 403, 404, 409, 422, 429]) assert.ok(doc.paths['/v1/ops/whoami'].post.responses[status])
})

test('limits: per connection, per organization and per address, with Retry-After', async (t) => {
  const l = new Limiter()
  assert.deepEqual([l.hit('a', 2, 0), l.hit('a', 2, 10), l.hit('a', 2, 30_000), l.hit('b', 2, 30_000), l.hit('a', 2, 60_000)], [0, 0, 30, 0, 0])
  const tight = await startTestService(w, { limits: { connection: 3, org: 5, ip: 100_000 } }); t.after(tight.close)
  const [a, b, other] = [await tight.authorize({ user: 'lin', clientName: 'A', singleOrg: 'studio' }), await tight.authorize({ user: 'zhou', clientName: 'B', singleOrg: 'studio' }), await tight.authorize({ user: 'lin', clientName: 'C', singleOrg: 'guild' })]
  for (let i = 0; i < 3; i++) assert.equal((await tight.http(a.accessToken, 'whoami')).status, 200)
  const over = await tight.http(a.accessToken, 'whoami')
  assert.deepEqual([over.status, over.body['code'], over.body['retryable']], [429, 'QUOTA', true]); assert.ok(Number(over.headers.get('retry-after')) >= 1)
  assert.equal((await tight.http(b.accessToken, 'whoami')).status, 200); assert.equal((await tight.http(b.accessToken, 'whoami')).status, 200)
  assert.equal((await tight.http(b.accessToken, 'whoami')).status, 429)       // studio's own five are used up
  assert.equal((await tight.http(other.accessToken, 'whoami')).status, 200)   // guild is not affected
  const strangers = await startTestService(w, { limits: { connection: 100, org: 100, ip: 1 } }); t.after(strangers.close)
  assert.equal((await fetch(`${strangers.origin}/oauth/jwks`)).status, 200); assert.equal((await fetch(`${strangers.origin}/oauth/jwks`)).status, 429)
})

test('registration accepts clients with safe callback addresses only', async () => {
  const register = (redirect_uris: unknown, extra = {}) => fetch(`${s.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'X', redirect_uris, ...extra }) })
  for (const uris of [['http://evil.test/cb'], ['javascript:alert(1)'], [], undefined, ['not a url'], ['https://ok.test/cb', 'http://evil.test/cb'], ['https://ok.test/cb#f']]) assert.equal((await register(uris)).status, 400, JSON.stringify(uris))
  const made = await (await register(['https://client.test/cb'], { client_secret: 'chosen-by-the-client', grant_types: ['authorization_code', 'implicit'], jwks_uri: 'http://169.254.169.254/' })).json() as Record<string, unknown>
  assert.deepEqual([made['token_endpoint_auth_method'], made['client_secret'], made['jwks_uri'], made['grant_types']], ['none', undefined, undefined, ['authorization_code', 'refresh_token']])
  assert.equal((await register(['cursor://anysphere.cursor/callback', 'http://localhost:1/cb'])).status, 201)
  assert.equal((await register(['http://evil.test/cb'], { token_endpoint_auth_method: 'client_secret_post' })).status, 400)

  // A secret only for a client that asks for one, and always ours. What we cannot check is refused by name, not weakened.
  for (const method of [undefined, null, '', 'none']) assert.equal((await (await register(['https://client.test/cb'], { token_endpoint_auth_method: method })).json() as any).token_endpoint_auth_method, 'none')
  for (const method of ['client_secret_basic', 'client_secret_post']) {
    const c = await (await register(['https://client.test/cb'], { token_endpoint_auth_method: method, client_secret: 'chosen-by-the-client', client_secret_expires_at: 1 })).json() as any
    assert.deepEqual([c.token_endpoint_auth_method, c.client_secret_expires_at, c.client_secret.length], [method, 0, 86])
  }
  for (const method of ['private_key_jwt', 'client_secret_jwt', 'tls_client_auth', 'NONE', 1, ['none']]) {
    const r = await register(['https://client.test/cb'], { token_endpoint_auth_method: method }), b = await r.json() as any
    assert.deepEqual([r.status, b.error], [400, 'invalid_client_metadata'], String(method)); assert.match(b.error_description, /^token_endpoint_auth_method must be one of none, /)
  }
})

test('desktop clients register an https address next to their own: it works, on any port of this machine, and never opens session mode', async () => {
  // What Cursor and VS Code send. Grok and Grok Bot send Cursor's and one more, as others who run such a service report.
  const CURSOR = ['cursor://anysphere.cursor-mcp/oauth/callback', 'https://www.cursor.com/agents/mcp/oauth/callback', 'http://localhost:8787/callback'], GROK = [...CURSOR, 'https://grok.com/connectors-oauth-exchange-code/']
  const CODE = ['https://insiders.vscode.dev/redirect', 'https://vscode.dev/redirect', 'http://127.0.0.1/', 'http://127.0.0.1:33418/']
  const register = async (redirect_uris: string[]) => { const r = await fetch(`${s.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Desktop', redirect_uris, token_endpoint_auth_method: 'none' }) }), b = await r.json() as any; assert.equal(r.status, 201, JSON.stringify(b)); assert.deepEqual(b.redirect_uris, redirect_uris); return b.client_id as string }
  const verifier = newSecret(), code_challenge = Buffer.from(sha256(verifier), 'hex').toString('base64url')
  const url = (client_id: string, redirect_uri: string, scope = 'a2a') => `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, response_type: 'code', scope, code_challenge, code_challenge_method: 'S256' })}`
  const cursor = await register(CURSOR), code = await register(CODE), grok = await register(GROK), b = s.browser('lin')
  for (const [client_id, redirect_uri] of [...CURSOR.map((u) => [cursor, u]), ...CODE.map((u) => [code, u]), [grok, GROK[3]!], [code, 'http://127.0.0.1:59656/']] as [string, string][]) {
    const back = await s.consent(url(client_id, redirect_uri), 'lin', 'org:studio'); assert.ok(back.href.startsWith(redirect_uri), back.href)
    const t = await s.token({ grant_type: 'authorization_code', client_id, code: back.searchParams.get('code')!, redirect_uri, code_verifier: verifier }); assert.equal(t.status, 200, redirect_uri)
    assert.equal((await s.http(t.body['access_token'], 'whoami')).status, 200, redirect_uri)
  }
  // Only the port is free, and only on this machine.
  for (const [client_id, redirect_uri] of [[code, 'http://localhost:59656/'], [code, 'http://127.0.0.1:59656/other'], [code, 'https://vscode.dev:444/redirect'], [cursor, 'https://www.cursor.com/other'], [cursor, 'cursor://other/oauth/callback'], [cursor, 'http://evil.test:8787/callback']] as const) {
    const p = await b.open(url(client_id, redirect_uri)); assert.equal(p.status, 400, redirect_uri); assert.match(p.text, /invalid_redirect_uri/, redirect_uri)
  }
  for (const [client_id, redirect_uri] of [[cursor, CURSOR[2]!], [cursor, CURSOR[0]!], [code, 'http://127.0.0.1:59656/']] as const) {
    const p = await b.open(url(client_id, redirect_uri, 'a2a a2a:session')); assert.equal(p.status, 200); assert.doesNotMatch(p.text, /value="session"/, redirect_uri)
    assert.equal((await b.submit(p, { choice: 'session', decision: 'approve' })).status, 422, redirect_uri)
  }
  const own = ['https://localhost:8443/cb', 'http://localhost:8080/cb']                 // the same program with and without TLS
  assert.equal((await b.open(url(await register(own), own[0]!))).status, 200)
})

test('a client with a secret must present it everywhere and still needs PKCE; a public client cannot use one', async () => {
  const redirect_uri = 'https://client.test/cb', verifier = newSecret(), code_challenge = Buffer.from(sha256(verifier), 'hex').toString('base64url')
  const register = async (method: string) => await (await fetch(`${s.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Hosted', redirect_uris: [redirect_uri], token_endpoint_auth_method: method }) })).json() as { client_id: string; client_secret: string }
  const url = (client_id: string, more: Record<string, string> = {}) => `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, response_type: 'code', scope: 'a2a', code_challenge, code_challenge_method: 'S256', ...more })}`
  const code = async (id: string) => (await s.consent(url(id), 'lin', 'org:studio')).searchParams.get('code')!
  const basic = (id: string, secret: string) => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` })
  const { client_id, client_secret } = await register('client_secret_basic'), other = await register('client_secret_post'), open = await register('none')
  assert.equal(open.client_secret, undefined)

  const refused = async (params: Record<string, string>, headers = {}) => { const r = await s.token(params, headers); assert.deepEqual([r.status, r.body['error']], [401, 'invalid_client'], JSON.stringify(r.body)) }
  const wrong = async (params: Record<string, string>) => {
    await refused({ ...params, client_id }); await refused({ ...params, client_id, client_secret: '' }); await refused({ ...params, client_id, client_secret: other.client_secret })
    await refused(params, basic(client_id, 'x')); await refused(params, basic(client_id, sha256(client_secret)))
  }
  const exchange = { grant_type: 'authorization_code', code: await code(client_id), redirect_uri }
  await wrong({ ...exchange, code_verifier: verifier })
  for (const more of [{}, { code_verifier: newSecret() }] as Record<string, string>[]) assert.equal((await s.token({ ...exchange, ...more }, basic(client_id, client_secret))).body['error'], 'invalid_grant')
  // Helper programs print this to somebody who copied an address from one window to another and was not told how long they had.
  const late = await s.token({ ...exchange, code: newSecret(), code_verifier: verifier }, basic(client_id, client_secret)); assert.deepEqual([late.status, late.body['error']], [400, 'invalid_grant']); assert.match(late.body['error_description'] as string, /within 60 seconds.*Start the connection again/)
  const first = await s.token({ ...exchange, code_verifier: verifier }, basic(client_id, client_secret)); assert.equal(first.status, 200)

  const refresh = { grant_type: 'refresh_token', refresh_token: first.body['refresh_token'] }
  await wrong(refresh)
  assert.equal((await s.token(refresh, basic(other.client_id, other.client_secret))).body['error'], 'invalid_grant')      // somebody else's token
  const next = await s.token(refresh, basic(client_id, client_secret)); assert.equal(next.status, 200)
  assert.equal((await s.token({ grant_type: 'client_credentials' }, basic(client_id, client_secret))).status, 400)        // a secret never stands in for a person

  const revoke = (params: Record<string, string>, headers = {}) => fetch(`${s.origin}/oauth/revoke`, { method: 'POST', headers, body: new URLSearchParams({ token: next.body['refresh_token'], ...params }) }).then((r) => r.status)
  assert.deepEqual([await revoke({ client_id }), await revoke({}, basic(client_id, 'x'))], [401, 401])
  assert.equal((await s.http(next.body['access_token'], 'whoami')).status, 200)
  assert.equal(await revoke({}, basic(client_id, client_secret)), 200)
  assert.equal((await s.http(next.body['access_token'], 'whoami')).status, 401)

  const given = { grant_type: 'authorization_code', code: await code(open.client_id), redirect_uri, code_verifier: verifier }
  await refused({ ...given, client_id: open.client_id, client_secret }); await refused(given, basic(open.client_id, client_secret))
  assert.equal((await s.token({ ...given, client_id: open.client_id })).status, 200)

  // Neither PKCE nor the session rule depends on how the client proves itself, and no page shows the secret.
  const b = s.browser('lin'), back = new URL((await b.open(url(client_id, { code_challenge: '' }))).url)
  assert.equal(back.searchParams.get('error'), 'invalid_request')
  const page = await b.open(url(client_id, { scope: 'a2a a2a:session' }))
  assert.match(page.text, /client\.test/); assert.doesNotMatch(page.text, /value="session"/)
  for (const secret of [client_secret, sha256(client_secret)]) assert.ok(!page.text.includes(secret))
})

test('business events: the key is shown once to an owner, signed bytes are accepted, everything else is refused', async () => {
  const mei = await bound('mei', 'studio')
  const made = await mei('create_connector', { input: { source: 'loomore', projects: { P1: '试点' }, fields: [...CORE_FIELDS], purpose: '试点验收', retention_days: 30, valid_until: '2027-03-01T00:00:00Z' } })
  assert.equal(made.body['data']?.status, 'confirmation_required', JSON.stringify(made.body))
  await s.approvePage('mei', made.body['data'].confirm_url)
  const id = (await mei('create_connector', { intent_id: made.body['data'].intent_id })).body['data'].connector_id as string

  const zhou = s.browser('zhou'), z = await zhou.signedIn(await zhou.open(`/connectors/${id}`), 'zhou')
  assert.equal((await zhou.submit(z, {})).status, 404)
  const b = s.browser('mei'), before = await b.open(`/connectors/${id}`), shown = await b.submit(before, {})
  const key = /a2ac_[\w-]+/.exec(shown.text)![0]!
  assert.doesNotMatch(before.text, /a2ac_/)
  assert.equal((await b.submit(await b.open(`/connectors/${id}`), {})).status, 409)

  const send = (body: string, signed = body) => { const ts = String(Math.floor(w.clock.getTime() / 1000)); return fetch(`${s.origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'a2a-timestamp': ts, 'a2a-signature': 'v1=' + createHmac('sha256', key).update(`${ts}.${signed}`).digest('hex') }, body }) }
  assert.equal((await send('{"a":1}', '{"a":2}')).status, 401)
  const genuine = await send('{ "a": 1 }'), reply = await genuine.json() as Record<string, unknown>      // spacing survives, so the bytes were not re-serialized
  assert.deepEqual([genuine.status, reply['code'], typeof reply['request_id']], [422, 'INVALID', 'string'])
  const event = JSON.stringify({ event_id: 'ev-1', project: 'P1', delivery_id: 'd-1', revision: 1, source_revision: 1, status: 'accepted' })
  const first = await send(event), again = await send(event), told = await first.json() as Record<string, unknown>
  assert.deepEqual([first.status, told['status'], again.status], [202, 'received', 202], JSON.stringify(told))
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM receipt_events WHERE connector_id=$1', [id]))[0].n, 1)
  const person = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' })
  assert.equal((await fetch(`${s.origin}/v1/connectors/${id}/events`, { method: 'POST', headers: { authorization: `Bearer ${person.accessToken}` }, body: '{}' })).status, 401)
})

test('export package: requested by an agent, downloaded once by the owner from the trusted page', async () => {
  const mei = await bound('mei', 'studio'), asked = await mei('request_export', { input: {} })
  assert.equal(asked.body['data']?.status, 'confirmation_required', JSON.stringify(asked.body))
  await s.approvePage('mei', asked.body['data'].confirm_url)
  const id = (await mei('request_export', { intent_id: asked.body['data'].intent_id })).body['data'].export_id as string
  await drainOutbox(s.env)
  const status = (await mei('export_status', { input: { export_id: id } })).body['data']
  assert.equal(status.status, 'ready', JSON.stringify(status))
  assert.equal(status.download_url, `${s.origin}/exports/${id}`)
  const lin = s.browser('lin'); assert.equal((await lin.signedIn(await lin.open(`/exports/${id}`), 'lin')).status, 404)

  const b = s.browser('mei'), page = await b.open(status.download_url)
  assert.ok(page.text.includes(status.package_digest))
  const [, csrf = '', ticket = ''] = /name="csrf" value="([^"]+)"[\s\S]*?name="ticket" value="([^"]+)"/.exec(page.text)!
  const download = () => fetch(`${s.origin}/exports/download`, { method: 'POST', headers: { cookie: b.cookies('/') }, body: new URLSearchParams({ csrf, ticket }) })
  const file = await download(), bytes = new Uint8Array(await file.arrayBuffer())
  assert.deepEqual([file.status, file.headers.get('content-type')], [200, 'application/zip']); assert.match(file.headers.get('content-disposition')!, /^attachment; filename="?a2a-studio-[\d-]+\.zip"?$/)
  assert.equal(sha256(bytes), status.package_digest)
  assert.equal((await download()).status, 409)
})

test('sweep erases expired confirmations, handles, sign-ins, tokens and export files, and nothing else', async () => {
  const lin = await w.session('lin', 'codex', 'studio'), c = await lin.call('create_org', { name: '过期的组织' })
  await w.sql(`INSERT INTO exports(org_id,export_id,requested_by,connection_id,scope,status,rights_epoch,membership_epoch,object_key,expires_at) VALUES ('studio','old','user_mei','c','{}','ready',1,1,'k-old',$1),('studio','new','user_mei','c','{}','ready',1,1,'k-new',$2)`,
    [new Date(w.clock.getTime() + 60_000), new Date(w.clock.getTime() + 100 * 3600_000)])
  await w.objects.put('studio', 'k-old', new Uint8Array([1])); await w.objects.put('studio', 'k-new', new Uint8Array([1]))
  await w.sql(`INSERT INTO oauth_store(model,id,payload,expires_at) VALUES ('AccessToken','gone','{}',now()-interval '1 second'),('AccessToken','kept','{}',now()+interval '1 hour')`)
  await w.sql(`INSERT INTO oauth_store(model,id,payload) VALUES ('Client','abandoned','{"client_id_issued_at":1}'),('Client','in-use','{"client_id_issued_at":1}'),('Grant','g1','{"clientId":"in-use"}')`)
  await sweepExpired(s.env)
  assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [c.intent_id]))[0].status, 'pending')
  w.advance(9 * 60)
  const fresh = await (await w.connect('lin')).call('create_org', { name: '新的组织' })
  assert.equal((await sweepExpired(s.env)).exports >= 1, true)
  assert.deepEqual((await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [c.intent_id]))[0], { status: 'cancelled', payload: null, preview: null })
  assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [fresh.intent_id]))[0].status, 'pending')
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM contexts WHERE closed_at IS NULL AND expires_at<=$1', [w.clock]))[0].n, 0)
  assert.deepEqual((await w.sql(`SELECT export_id, status, object_key FROM exports WHERE export_id IN ('old','new') ORDER BY 1`)), [{ export_id: 'new', status: 'ready', object_key: 'k-new' }, { export_id: 'old', status: 'expired', object_key: null }])
  assert.deepEqual([w.objects.map.has('studio/k-old'), w.objects.map.has('studio/k-new')], [false, true])
  assert.deepEqual((await w.sql(`SELECT id FROM oauth_store WHERE id IN ('gone','kept','abandoned','in-use') ORDER BY 1`)).map((r) => r.id), ['in-use', 'kept'])
})

test('tokens, handles and cookies are stored as hashes and never logged', async () => {
  const c = await s.authorize({ user: 'mei', clientName: 'Codex', singleOrg: 'studio' }), cookies = s.browser('mei').cookies('/').split('; ').map((x) => x.split('=')[1]!)
  await s.http(c.accessToken, 'get_version', { input: { ref: 'no-such-thing@1' } })
  const stored = JSON.stringify([await w.sql('SELECT * FROM oauth_store'), await w.sql('SELECT * FROM web_sessions'), await w.sql('SELECT * FROM connections'), await w.sql('SELECT * FROM audit_log')])
  for (const secret of [c.accessToken, c.refreshToken, ...cookies]) { assert.ok(secret.length > 20); assert.equal(stored.includes(secret), false); assert.equal(w.logs.join('\n').includes(secret), false) }
  assert.ok(w.logs.some((l) => l.includes('op.failed'))); assert.doesNotMatch(w.logs.join('\n'), /no-such-thing/)
})

test('file object store keeps organizations apart and cannot leave its directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'a2a-obj-')), o = fileObjects(pathToFileURL(dir).href), key = '../../escape'
  await o.put('studio', key, new Uint8Array([1])); await o.put('guild', key, new Uint8Array([2]))
  assert.deepEqual([[...(await o.get('studio', key))!], [...(await o.get('guild', key))!], await o.get('other', key)], [[1], [2], null])
  await o.delete('studio', key); await o.delete('studio', key)
  assert.equal(await o.get('studio', key), null); assert.ok(await o.get('guild', key))
  assert.ok((await readdir(dir)).every((n) => /^[0-9a-f]{64}$/.test(n)))
})

test('the real process starts, answers health checks, refuses an unsafe database login in production, and stops cleanly', async (t) => {
  const ok = startService({ DATABASE_URL: w.url, PORT: '0', DEV_LOGIN: '1', NODE_ENV: 'test' }); t.after(() => ok.p.kill('SIGKILL'))
  const port = await ok.started()
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200, ok.output()); assert.equal((await fetch(`http://127.0.0.1:${port}/readyz`)).status, 200)
  ok.p.kill('SIGTERM'); assert.equal(await ok.exit, 0, ok.output())
  // The local test login is a superuser.
  const unsafe = startService({ ...PROD, DATABASE_URL: w.url, PORT: '0' })
  assert.equal(await unsafe.exit, 1); assert.match(unsafe.output(), /bypass row level security/)
})

test('migration 011 can be taken back and applied again', async () => {
  const state = async () => JSON.stringify(await w.sql(`SELECT tablename AS t, policyname AS n FROM pg_policies UNION ALL SELECT 'fn', proname FROM pg_proc WHERE pronamespace='public'::regnamespace UNION ALL SELECT tablename, indexname FROM pg_indexes WHERE schemaname='public' ORDER BY 1,2`))
  const file = (d: string) => readFile(new URL(`../../db/migrations/011_service.${d}.sql`, import.meta.url), 'utf8'), before = await state()
  await w.sql(await file('down')); assert.notEqual(await state(), before)
  await w.sql(await file('up')); assert.equal(await state(), before)
})
