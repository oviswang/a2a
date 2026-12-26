/**
 * Marked secrets go in everywhere something can be sent, and none may come out in a log line, on the console, or in an error.
 * Every line the process writes is read, not only those we expect.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import type { Db } from '#core/db.ts'
import { newId, newSecret, sha256 } from '#core/util.ts'
import { allOps } from '#domain/registry.ts'
import { devJwks } from '#service/config.ts'
import { startTestService } from '#service/testing.ts'
import { startService, world } from '../harness.ts'
import { share } from './assets-fixtures.ts'
import { connect, GRANT, headers } from './business.kit.ts'

const M = 'MARKED7Q', mark = (what: string) => `${M}-${what}`, w = await world()
/** What the framework or a library prints by itself lands here as well. */
const printed: string[] = [], originals = ['log', 'info', 'warn', 'error', 'debug'].map((k) => [k, (console as any)[k]] as const)
for (const [k] of originals) (console as any)[k] = (...a: unknown[]) => { printed.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : String(x))).join(' ')) }
after(() => { for (const [k, f] of originals) (console as any)[k] = f })
const s = await startTestService(w); after(() => s.close())
const secrets = new Set<string>([M])
const clean = (where: string, text: string) => { for (const x of secrets) if (text.includes(x)) assert.fail(`${where} shows ${x.slice(0, 12)}…: ${text.slice(Math.max(0, text.indexOf(x) - 120), text.indexOf(x) + 60)}`) }
const cleanLogs = (where: string) => clean(`the log (${where})`, [...w.logs, ...printed].join('\n'))
/** Sends it. An error may say what is wrong, never quote what was sent. */
async function hit(path: string, init: RequestInit = {}, origin = s.origin) {
  const r = await fetch(origin + path, { redirect: 'manual', ...init }), text = await r.text()
  if (r.status >= 400) clean(`${init.method ?? 'GET'} ${path.split('?')[0]} ${r.status}`, text + JSON.stringify([...r.headers]))
  return { status: r.status, text }
}

/** Something of the right shape for every field, with a mark wherever text is allowed. */
function filled(schema: any, key = 'x'): unknown {
  const t = Array.isArray(schema?.type) ? schema.type[0] : schema?.type
  if (schema?.const !== undefined) return schema.const
  if (schema?.enum) return schema.enum[0]
  if (schema?.anyOf || schema?.oneOf) return filled((schema.anyOf ?? schema.oneOf)[0], key)
  if (t === 'object' || schema?.properties) return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, filled(v, k)]))
  if (t === 'array') return Array.from({ length: Math.max(1, schema.minItems ?? 1) }, () => filled(schema.items ?? {}, key))
  if (t === 'integer' || t === 'number') return schema.minimum ?? 1
  if (t === 'boolean') return true
  if (schema?.format === 'date-time') return '2027-01-01T00:00:00Z'
  return key === 'email' ? `${mark('mail').toLowerCase()}@demo.invalid` : mark(key).slice(0, schema?.maxLength ?? 80)
}

/** What reaches the log of an operation differs with how far it gets, so each one runs twice: on a connection fixed to one organization, and in a trusted session, where nothing is refused for being sensitive. */
test('every operation with marked content, over HTTP and MCP, valid and broken, refused as sensitive and not', async () => {
  secrets.add(M.toLowerCase())
  const single = await s.authorize({ user: 'mei', clientName: mark('client'), singleOrg: 'studio' }), session = await s.authorize({ user: 'mei', clientName: `Claude Code ${mark('client')}`, scope: 'a2a a2a:session' }), handle = newSecret()
  await w.sql(`INSERT INTO contexts(id,token_hash,connection_id,user_id,org_id,connection_epoch,membership_epoch,channel,expires_at) SELECT $1,$2,id,user_id,'studio',1,1,'adapter',$4 FROM connections WHERE client_id=$3`, [newId('ctx'), sha256(handle), session.clientId, new Date(w.clock.getTime() + 8 * 3600_000)])
  for (const x of [single.accessToken, single.refreshToken, session.accessToken, session.refreshToken, handle]) secrets.add(x)
  const run = async (trusted: boolean) => {
    const token = trusted ? session.accessToken : single.accessToken, codes = new Map<string, string>()
    const auth = { authorization: `Bearer ${token}`, ...(trusted ? { 'a2a-context': handle } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': mark('agent'), referer: `https://x.test/?q=${mark('referer')}`, 'x-request-id': mark('request') }
    const post = async (name: string, body: object, key: string) => {
      const r = await fetch(`${s.origin}/v1/ops/${name}?note=${mark('query')}`, { method: 'POST', headers: { ...auth, 'idempotency-key': mark(key) }, body: JSON.stringify(body) }), text = await r.text()
      assert.notEqual(r.status, 500, `${name}: ${text}`)
      for (const x of [token, handle, 'postgres']) assert.ok(!text.includes(x), `${name} answers with a secret`)
      return JSON.parse(text)
    }
    // These may end the connection this uses. Their marked input names nothing that exists, except for closing, which waits for an approval; so they come last.
    // close_context does end the session, so the trusted one calls it at the very end.
    const last = ['revoke_connection', 'leave_org', 'request_org_closure'], order = [...allOps.filter((o) => !last.includes(o.name)), ...allOps.filter((o) => last.includes(o.name))]
    for (const op of order) {
      if (trusted && op.name === 'close_context') continue
      const input = filled(op.input) as Record<string, unknown>, bad = { ...input, ...Object.fromEntries(Object.keys(input).slice(0, 1).map((k) => [k, { [mark('key')]: mark('value') }])) }
      for (const body of [input, bad]) { const r = await post(op.name, { input: body }, `${op.name}-${body === bad}-${trusted}`); if (body === input) codes.set(op.name, r.code ?? 'ok') }
      await fetch(`${s.origin}/mcp`, { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: op.name, arguments: input } }) }).then((r) => r.text())
    }
    return { post, codes }
  }
  const fixed = await run(false), open = await run(true), sensitive = allOps.filter((o) => o.sensitive).map((o) => o.name)
  assert.ok(sensitive.length > 30); const off = allOps.filter((o) => o.orgLearning && w.env.orgLearning === 'off').map((o) => o.name)      // ORG_LEARNING=off in front of this file: that is said first
  assert.deepEqual(sensitive.filter((n) => fixed.codes.get(n) !== (off.includes(n) ? 'UNAVAILABLE' : 'UNTRUSTED_SESSION')), [])
  assert.deepEqual(sensitive.filter((n) => ['UNTRUSTED_SESSION', 'ORG_NOT_SELECTED', 'UNAUTHENTICATED', 'QUOTA'].includes(open.codes.get(n)!)), [], 'every sensitive operation got past the door')
  // Marked content all the way: asked, approved on the page, and done.
  const mail = `${mark('guest').toLowerCase()}@demo.invalid`, doc = share('decision', { title: mark('title') }); doc.payload.choice = mark('choice')
  for (const [name, input, done = name] of [
    ['invite_member', { email: mail }], ['manage_license', { action: 'create', license_id: 'marked', label: mark('license'), purposes: [mark('purpose')], can_read: true }],
    ['create_connector', { ...GRANT, source: 'marked', projects: { [mark('project')]: mark('internal') }, purpose: mark('purpose') }], ['remove_member', { user_id: 'user_zhou' }], ['prepare_share', doc, 'commit_share'],
  ] as [string, object, string?][]) {
    const asked = await open.post(name, { input }, `ask-${name}`); assert.equal(asked.data?.status, 'confirmation_required', `${name}: ${JSON.stringify(asked)}`)
    await s.approvePage('mei', `${s.origin}/confirm/${asked.data.intent_id}`)
    const r = await open.post(done, done === name ? { input: {}, intent_id: asked.data.intent_id } : { input: { intent_id: asked.data.intent_id } }, `do-${name}`); assert.ok(r.data && r.data.status !== 'confirmation_required', `${done}: ${JSON.stringify(r)}`)
  }
  await open.post('close_context', { input: {} }, 'close'); assert.equal((await open.post('list_members', { input: {} }, 'after')).code, 'ORG_NOT_SELECTED')
  assert.ok(w.logs.some((l) => l.includes('op.failed'))); cleanLogs('operations')
})

test('broken requests, guessed tokens, cookies, pages and addresses', async () => {
  const json = { 'content-type': 'application/json' }, q = `?token=${mark('query')}&access_token=${mark('query')}`
  for (const [path, init] of [
    ['/mcp', { method: 'POST', headers: { ...json, authorization: `Bearer ${mark('bearer')}` }, body: `{"${mark('body')}":` }], [`/mcp${q}`, { method: 'POST', headers: json, body: '{}' }], ['/v1/ops/whoami', { method: 'POST', headers: { ...json, authorization: `Bearer ${mark('bearer')}` }, body: `{${mark('body')}` }],
    [`/v1/ops/${mark('op')}`, { method: 'POST', headers: json, body: '{}' }], [`/${mark('path')}${q}`, {}], [`/${mark('path')}${q}`, { headers: { accept: 'text/html' } }], [`/%E0%A4%A${mark('path')}`, {}], [`/confirm/${mark('intent')}${q}`, { headers: { cookie: `a2a_session=${mark('cookie')}` } }],
    [`/exports/${mark('export')}${q}`, { headers: { cookie: `sid=${mark('cookie')}` } }], [`/login/callback?code=${mark('code')}&state=${mark('state')}&error_description=${mark('error')}`, {}], [`/login?return=${mark('return')}`, { method: 'POST', body: new URLSearchParams({ person: mark('person'), csrf: mark('csrf') }) }],
    [`/oauth/authorize?client_id=${mark('client')}&redirect_uri=https://${M.toLowerCase()}.test/cb&state=${mark('state')}`, {}], ['/oauth/register', { method: 'POST', headers: json, body: JSON.stringify({ client_name: mark('name'), redirect_uris: [`http://${M}.test/cb`] }) }], ['/oauth/register', { method: 'POST', headers: json, body: `{"${mark('body')}"` }],
    ['/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: mark('code'), client_id: mark('client'), client_secret: mark('secret'), code_verifier: mark('verifier'), redirect_uri: 'https://x.test' }) }],
    ['/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: mark('grant') }) }], ['/oauth/token', { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${M}:${M}`).toString('base64')}` }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: mark('refresh') }) }],
    ['/oauth/revoke', { method: 'POST', body: new URLSearchParams({ token: mark('token'), client_id: mark('client') }) }], ['/healthz', { headers: { 'x-forwarded-for': mark('ip') } }], [`/v1/connectors/${mark('conn')}/events`, { method: 'POST', headers: { ...json, 'a2a-signature': mark('signature'), 'a2a-timestamp': mark('time') }, body: JSON.stringify({ note: mark('event') }) }],
  ] as [string, RequestInit][]) assert.notEqual((await hit(path, init)).status, 500, path)
  cleanLogs('broken requests')
})

test('business events: a signed one with fields that nobody allowed', async () => {
  const mei = await w.session('mei', 'claude_code', 'studio'), c = await connect(w, mei); secrets.add(c.secret)
  const body = JSON.stringify({ event_id: mark('event'), project: mark('project'), transcript: mark('transcript') })
  const r = await hit(`/v1/connectors/${c.id}/events`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers(w, c.secret, body) }, body }); assert.ok(r.status >= 400)
  cleanLogs('business events')
})

test('when the database or the export store breaks, and its error quotes everything it knows', async (t) => {
  let down = false; const real = w.env.db, db = Object.assign(Object.create(real) as Db, { tx: (...a: Parameters<Db['tx']>) => (down ? Promise.reject(broken) : real.tx(...a)) })
  const s = await startTestService({ env: Object.assign(Object.create(w.env), { db }) }); t.after(s.close)
  const c = await s.authorize({ user: 'lin', clientName: 'Codex', singleOrg: 'studio' }); for (const x of [c.accessToken, c.refreshToken]) secrets.add(x)
  const url = `postgresql://${mark('user')}:${mark('password')}@${mark('host')}/db`
  const broken = Object.assign(new Error(`could not connect to ${url}`), { detail: `Key (email)=(${mark('mail')}) exists`, where: mark('sql'), stack: `Error ${url}` })
  const b = s.browser('lin'); await b.signedIn(await b.open('/connections'), 'lin')
  down = true
  const auth = { authorization: `Bearer ${c.accessToken}`, 'content-type': 'application/json' }
  for (const [path, init] of [['/v1/ops/search_assets', { method: 'POST', headers: auth, body: JSON.stringify({ input: { query: mark('text') } }) }], ['/mcp', { method: 'POST', headers: auth, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' }], ['/readyz', {}],
      ['/connections', { headers: { accept: 'text/html', cookie: b.cookies('/connections') } }], ['/oauth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refreshToken }) }],
      ['/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: mark('name'), redirect_uris: ['https://x.test/cb'] }) }], [`/oauth/authorize?client_id=${c.clientId}&response_type=code`, { headers: { accept: 'text/html' } }]] as [string, RequestInit][]) assert.ok((await hit(path, init, s.origin)).status >= 400, path)
  assert.ok([...w.logs, ...printed].some((l) => /http\.failed|oauth\.|web\.failed/.test(l)), 'the failure itself is written down'); cleanLogs('broken database')
})

/** Starts the real process with one setting broken and returns all that it printed. */
const refused = async (env: Record<string, string>) => { const p = startService(env), code = await p.exit; assert.equal(code, 1, p.output()); return p.output() }
const PROD = { NODE_ENV: 'production', DATABASE_URL: 'postgresql://app@127.0.0.1:1/a2a', APP_ORIGIN: 'https://a2a.fun', OIDC_ISSUER: 'https://login.a2a.fun', OIDC_CLIENT_ID: 'a2a', OIDC_CLIENT_SECRET: mark('oidc').padEnd(40, 'x'),
  OBJECT_STORE: 'file:///data', CONNECTOR_MASTER_KEY: mark('connector').padEnd(40, 'x'), COOKIE_KEYS: mark('cookie').padEnd(40, 'x'), OAUTH_JWKS: JSON.stringify(devJwks()), ORG_CREATION: 'open', TOOL_LIST: 'short', ORG_LEARNING: 'off', TRUST_PROXY_HOPS: '1', PORT: '0', ALERT_WEBHOOK_URL: `https://localhost.localdomain/${mark('hook')}` }

test('start-up failures of the real process name the setting or a code, nothing they hold', async () => {
  const u = new URL(w.url), at = `${u.hostname || '127.0.0.1'}:${u.port || 5432}`
  const outs = await Promise.all([
    refused({ ...PROD, DATABASE_URL: `postgresql://${mark('user')}:${mark('password')}@127.0.0.1:1/${mark('db')}` }),                 // nothing listens
    refused({ ...PROD, DATABASE_URL: `postgresql://${mark('user')}:${mark('password')}@${at}/${mark('db')}` }),                        // no such user or database
    refused({ ...PROD, DATABASE_URL: `postgresql://${mark('user')}:${mark('password')}@${M.toLowerCase()}.invalid/${mark('db')}` }), // no such host
    refused({ ...PROD, DATABASE_URL: `not a url ${mark('password')}` }), refused({ ...PROD, DATABASE_URL: `postgresql://${mark('user')}:${mark('password')}@[bad/${mark('db')}` }),
    refused({ ...PROD, OAUTH_JWKS: `{"keys":[{"d":"${mark('key')}"` }), refused({ ...PROD, OAUTH_JWKS: `{"keys":[{"kty":"RSA","d":"${mark('key')}"}]}` }), refused({ ...PROD, COOKIE_KEYS: mark('c') }),
    refused({ ...PROD, OBJECT_STORE: `s3://${mark('bucket')}` }), refused({ ...PROD, ALERT_WEBHOOK_URL: `http://hooks.test/${mark('hook')}` }), refused({ ...PROD, ORG_CREATION: mark('creation') }), refused({ ...PROD, APP_ORIGIN: `https://${mark('u')}:${mark('p')}@a2a.fun` }),
  ])
  for (const [i, o] of outs.entries()) { clean(`start-up failure ${i}`, o); assert.ok(o.trim().length > 10 && !/\n\s+at /.test(o), `start-up failure ${i} explains itself without a stack: ${o}`) }
})

test('the running process: an unreachable alert address, a used port and strange requests leave only names and codes', async (t) => {
  const p = startService({ DATABASE_URL: w.url, PORT: '0', DEV_LOGIN: '1', NODE_ENV: 'test', ALERT_WEBHOOK_URL: `https://localhost.localdomain/${mark('hook')}` }); t.after(() => p.p.kill('SIGKILL'))
  const port = await p.started()
  for (const path of [`/${M}?x=${M}`, `/login/callback?code=${M}`, '/%E0%A4%A']) await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${M}`, cookie: M, accept: 'text/html' } }).then((r) => r.text())
  const second = startService({ DATABASE_URL: w.url, PORT: String(port), DEV_LOGIN: '1', NODE_ENV: 'test' }); assert.equal(await second.exit, 1); assert.match(second.output(), /EADDRINUSE/)
  p.p.kill('SIGTERM'); assert.equal(await p.exit, 0, p.output())
  clean('the process', p.output() + second.output()); assert.match(p.output(), /alert\.not_delivered/); assert.doesNotMatch(p.output(), /localdomain/)
  for (const line of p.output().trim().split('\n').filter((l) => l.startsWith('{'))) for (const v of Object.values(JSON.parse(line))) assert.ok(String(v).length <= 60, line)
})

test('a crash of the running process is one line with a name and a code, and the process ends so that the host starts it again', async () => {
  for (const how of ['setTimeout(()=>{throw e},1500)', 'setTimeout(()=>{Promise.reject(e)},1500)']) {
    const code = `const e=Object.assign(new Error('${mark('crash')} postgresql://u:p@h/db'),{code:'EBOOM'});${how}`
    const p = startService({ DATABASE_URL: w.url, PORT: '0', DEV_LOGIN: '1', NODE_ENV: 'test', NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(code)}` })
    assert.equal(await p.exit, 1, p.output()); assert.match(p.output(), /"event":"service\.crashed","name":"Error","code":"EBOOM"/); clean('the crash', p.output()); assert.doesNotMatch(p.output(), /postgresql/)
  }
})
