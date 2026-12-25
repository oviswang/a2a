/** A connection lasts: renewals that cross or get lost, use over many months, limits, and small differences in what a client sends. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { sha256 } from '#core/util.ts'
import { sweepExpired } from '#service/jobs.ts'
import { startTestService, type TestService, type Tokens } from '#service/testing.ts'
import { world } from '../harness.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
const REDIRECT = 'http://127.0.0.1:33418/callback'
const lin = () => s.authorize({ user: 'lin', clientName: 'Some Agent', singleOrg: 'studio' })
const renew = (c: Pick<Tokens, 'clientId'>, token: string, more: Record<string, string> = {}, at: TestService = s) => at.token({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: token, ...more })
const works = async (token: string) => (await s.http(token, 'whoami')).status === 200
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The library and the database read the real clock, so time passes by moving everything they stored into the past. */
const pass = async (seconds: number) => {
  await w.sql(`UPDATE oauth_store SET expires_at=expires_at-make_interval(secs => $1), consumed_at=consumed_at-make_interval(secs => $1),
    payload=payload || (SELECT coalesce(jsonb_object_agg(k, (payload->>k)::bigint-$1::bigint), '{}') FROM unnest(ARRAY['iat','exp','iiat','client_id_issued_at']) k WHERE payload ? k)`, [seconds])
}
const DAY = 86_400

test('two windows renew at almost the same moment, and both go on', async () => {
  for (const ms of [0, 0, 3, 10, 30, 100]) {
    const c = await lin(), [a, b] = await Promise.all([renew(c, c.refreshToken), pause(ms).then(() => renew(c, c.refreshToken))])
    assert.deepEqual([a.status, b.status], [200, 200], `${ms} ms: ${JSON.stringify(b.body)}`)
    for (const t of [a, b]) { assert.ok(await works(t.body['access_token'])); assert.equal((await renew(c, t.body['refresh_token'])).status, 200, 'each window renews on its own from here') }
  }
})

test('a lost answer costs nothing for a minute, counted from the first use', async () => {
  const c = await lin(); assert.equal((await renew(c, c.refreshToken)).status, 200)
  await pass(40); const again = await renew(c, c.refreshToken); assert.equal(again.status, 200)
  await pass(21); assert.equal((await renew(c, c.refreshToken)).body['error'], 'invalid_grant', 'the second use did not start a new minute')
  assert.equal(await works(again.body['access_token']), false); assert.equal((await renew(c, again.body['refresh_token'])).body['error'], 'invalid_grant', 'the whole connection is over')
  assert.equal((await w.sql('SELECT status FROM connections WHERE client_id=$1', [c.clientId]))[0].status, 'revoked')
})

/** A code, ready to be exchanged. `ask` is what this client sends with the authorization request. */
async function code(ask: Record<string, string> = {}) {
  const clientId = await s.register('Some Agent', REDIRECT), verifier = randomBytes(32).toString('base64url')
  const back = await s.consent(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', scope: 'a2a', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), ...ask })}`, 'lin', 'org:studio')
  return { clientId, exchange: (more: Record<string, string> = {}) => s.token({ grant_type: 'authorization_code', client_id: clientId, code: back.searchParams.get('code')!, redirect_uri: REDIRECT, code_verifier: verifier, ...more }) }
}

test('a code works once, also within that minute', async () => {
  const one = await code(), first = await one.exchange(); assert.equal(first.status, 200)
  assert.equal((await one.exchange()).body['error'], 'invalid_grant'); assert.equal(await works(first.body['access_token']), false, 'and its connection ends')
  const two = await code(), both = await Promise.all([two.exchange(), two.exchange()]); assert.ok(both.filter((r) => r.status === 200).length <= 1)
})

test('a connection in use lives on, one that is silent for a month ends', async () => {
  const used = await lin(), silent = await lin(); let refresh = used.refreshToken
  for (let day = 20; day <= 400; day += 20) {
    await pass(20 * DAY); await sweepExpired(w.env)          // which also removes registrations nobody uses
    const r = await renew(used, refresh); assert.equal(r.status, 200, `day ${day}: ${JSON.stringify(r.body)}`); refresh = r.body['refresh_token']; assert.ok(await works(r.body['access_token']))
    if (day === 20) { const once = await renew(silent, silent.refreshToken); assert.equal(once.status, 200); silent.refreshToken = once.body['refresh_token'] }
    if (day === 60) assert.equal((await renew(silent, silent.refreshToken)).body['error'], 'invalid_grant')
  }
  await pass(31 * DAY); assert.equal((await renew(used, refresh)).body['error'], 'invalid_grant')
  // The row and what the library reads end together, half a year from the last renewal, and the registration a month later.
  const c = await lin(), end = (model: string, id: string) => w.sql(`SELECT round(extract(epoch FROM expires_at-now())/86400)::int AS row, round(((payload->>'exp')::bigint-extract(epoch FROM now()))/86400)::int AS payload FROM oauth_store WHERE model=$1 AND id=$2`, [model, id])
  await pass(29 * DAY); const { grant_id } = (await w.sql('SELECT grant_id FROM connections WHERE client_id=$1', [c.clientId]))[0]
  assert.deepEqual(await end('Grant', grant_id), [{ row: 151, payload: 151 }]); assert.equal((await renew(c, c.refreshToken)).status, 200)
  assert.deepEqual([await end('Grant', grant_id), await end('ClientUse', c.clientId)], [[{ row: 180, payload: 180 }], [{ row: 210, payload: null }]])
})

test('a renewal never brings back a connection that ended meanwhile', async () => {
  const { keepGrant } = await import('#service/oauth-store.ts'), c = await lin(), { id, grant_id } = (await w.sql('SELECT id, grant_id FROM connections WHERE client_id=$1', [c.clientId]))[0]
  await pass(5 * DAY); assert.equal((await s.http(c.accessToken, 'whoami')).status, 401); const now = await renew(c, c.refreshToken)
  assert.equal((await s.http(now.body['access_token'], 'revoke_connection', { input: { connection_id: id } })).status, 200)
  await keepGrant(w.env.db, grant_id, c.clientId); assert.deepEqual(await w.sql(`SELECT 1 FROM oauth_store WHERE model='Grant' AND id=$1`, [grant_id]), [])
})

test('over the limit, a renewal is told to wait in the words of OAuth, and the client does not start over', async (t) => {
  const tight = await startTestService(w, { limits: { connection: 100_000, org: 100_000, ip: 2 } }); t.after(() => tight.close())
  const c = await s.authorize({ user: 'lin', clientName: 'Some Agent', singleOrg: 'studio' })
  for (let i = 0; i < 2; i++) assert.equal((await renew(c, 'guess', {}, tight)).body['error'], 'invalid_grant')
  const res = await fetch(`${tight.origin}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refreshToken }) })
  assert.equal(res.status, 429); assert.ok(Number(res.headers.get('retry-after')) >= 1); assert.equal((await res.json() as { error: string }).error, 'temporarily_unavailable')
  // The official client library: it would forget its tokens and open the browser if this looked like the end of its connection.
  let sent = false; const forgot: string[] = []
  const saved = { access_token: 'x', token_type: 'bearer', refresh_token: c.refreshToken }
  const client: OAuthClientProvider = { redirectUrl: REDIRECT, clientMetadata: { redirect_uris: [REDIRECT] }, clientInformation: () => ({ client_id: c.clientId }), tokens: () => saved, saveTokens: () => {}, redirectToAuthorization: () => { sent = true }, saveCodeVerifier: () => {}, codeVerifier: () => 'v', invalidateCredentials: (what) => { forgot.push(what) } }
  await assert.rejects(auth(client, { serverUrl: tight.config.mcpResource })); assert.deepEqual([sent, forgot], [false, []])
  assert.equal((await renew(c, c.refreshToken)).status, 200, 'and its token is still good')
})

test('a renewal may repeat what was asked for at first, but gets nothing that was not granted', async () => {
  const one = await code({ scope: 'a2a offline_access openid' }), got = await one.exchange(), scopes = new Set((got.body['scope'] as string).split(' '))
  assert.equal(scopes.has('offline_access'), false, 'dropped without a word when the client connected')
  const same = await renew(one, got.body['refresh_token'], { scope: 'a2a offline_access openid' }); assert.equal(same.status, 200, JSON.stringify(same.body)); assert.equal(same.body['scope'], got.body['scope'])
  const only = await renew(one, same.body['refresh_token'], { scope: 'offline_access' }); assert.equal(only.status, 200); assert.equal(only.body['scope'], got.body['scope'])
  for (const scope of ['a2a a2a:session', 'a2a offline_access a2a:session', 'a2a mcp:tools']) assert.equal((await renew(one, only.body['refresh_token'], { scope })).body['error'], 'invalid_scope', scope)
  assert.equal((await renew(one, 'guess', { scope: 'offline_access' })).body['error'], 'invalid_grant')
  const other = await s.register('Another Agent', REDIRECT); assert.equal((await renew({ clientId: other }, only.body['refresh_token'], { scope: 'a2a offline_access' })).body['error'], 'invalid_grant')
})

test('the address with a slash at the end is the same service, and tokens name the one address', async () => {
  const typed = { resource: `${s.config.mcpResource}/` }, c = await code(typed), got = await c.exchange(typed); assert.equal(got.status, 200, JSON.stringify(got.body))
  const next = await renew(c, got.body['refresh_token'], typed); assert.equal(next.status, 200, JSON.stringify(next.body)); assert.ok(await works(next.body['access_token']))
  assert.deepEqual(await w.sql(`SELECT DISTINCT payload->>'aud' AS aud FROM oauth_store WHERE model='AccessToken' AND id=$1`, [sha256(next.body['access_token'])]), [{ aud: s.config.mcpResource }])
  const init = (path: string, headers: Record<string, string> = {}) => fetch(`${s.origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  assert.equal((await init('/mcp/', { authorization: `Bearer ${next.body['access_token']}` })).status, 200)
  for (const more of ['//', '/x', '/?a=1']) assert.equal((await renew(c, next.body['refresh_token'], { resource: `${s.config.mcpResource}${more}` })).body['error'], 'invalid_target', more)

  // The address without its end: the answer says where to sign in and names the right one, and does not go round in circles.
  const bare = await init('/'); assert.equal(bare.status, 401); assert.equal(bare.headers.get('www-authenticate'), (await init('/mcp')).headers.get('www-authenticate')); assert.ok((await bare.text()).includes(s.config.mcpResource))
  assert.equal((await init('/', { authorization: `Bearer ${next.body['access_token']}` })).status, 404); assert.equal((await init('/', { origin: 'https://elsewhere.test' })).status, 403)
})
