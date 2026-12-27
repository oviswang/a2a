/** Signing in at the login service of a company when it does not go straight: several at once, too late, cancelled, or walked back. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Provider } from 'oidc-provider'
import { devJwks } from '#service/config.ts'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { world } from '../harness.ts'

// A second, separate oidc-provider plays the login service. It asks nothing: `subject` is who sits there.
let subject = 'emp-1', handler: Parameters<typeof createServer>[1] & {} = () => {}
const w = await world(), server = createServer((req, res) => handler(req, res)); await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, SECRET = 'upstream-secret-for-tests-only-0001'
const s = await startTestService(w, { devLogin: false, upstream: { issuer, clientId: 'a2a', clientSecret: SECRET } })
after(async () => { server.closeAllConnections(); server.close(); await s.close() })
const idp = new Provider(issuer, {
  clients: [{ client_id: 'a2a', client_secret: SECRET, redirect_uris: [`${s.origin}/login/callback`] }], jwks: devJwks() as never, cookies: { keys: ['idp'] }, scopes: ['openid', 'profile', 'email'],
  claims: { openid: ['sub', 'name'], email: ['email'], profile: ['name'] }, conformIdTokenClaims: false, findAccount: (_c, id) => ({ accountId: id, claims: () => ({ sub: id, name: id }) }),
  interactions: { url: (_c, i) => `/act/${i.uid}` }, features: { devInteractions: { enabled: false } },
}), app = idp.callback()
handler = async (req, res) => {
  if (!req.url!.startsWith('/act/')) return app(req, res)
  const grant = new idp.Grant({ accountId: subject, clientId: 'a2a' }); grant.addOIDCScope('openid profile email')
  await idp.interactionFinished(req, res, { login: { accountId: subject, remember: false }, consent: { grantId: await grant.save() } })
}
/** Opens a link of ours while signed out, and stops at the login service. */
const away = async (b: Browser, path: string): Promise<string> => { const p = await b.open(path); assert.equal(new URL(p.url).origin, issuer, p.text); return p.url }
/** The person signs in there. Returns the address that leads back to us. */
const there = async (url: string): Promise<string> => (await new Browser(issuer).open(url)).url
const at = (p: Page): string => new URL(p.url).pathname, users = async () => (await w.sql(`SELECT count(*)::int AS n FROM web_sessions`))[0].n as number
/** Where the button of an error page leads. */
const onward = (p: Page): string | undefined => /<a class="button" href="([^"]+)">/.exec(p.text)?.[1]

test('two links opened while signed out both lead to their page, whichever is finished first', async () => {
  for (const order of [[0, 1], [1, 0]]) {
    const b = new Browser(s.origin), paths = ['/do', '/connections'], open = [await away(b, paths[0]!), await away(b, paths[1]!)]
    for (const n of order) { const p = await b.open(await there(open[n]!)); assert.deepEqual([p.status, at(p)], [200, paths[n]], `order ${order}`) }
  }
})

test('a page that was open before a second sign-in of the same person still takes their answer; somebody else is somebody else', async () => {
  const b = new Browser(s.origin), one = await away(b, '/connections'), two = await away(b, '/do'), three = await away(b, '/do')
  const page = await b.open(await there(one)); assert.equal(at(page), '/connections'); assert.equal(at(await b.open(await there(two))), '/do')
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!, press = () => b.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf, change: 'off_everywhere' }) })
  assert.equal((await press()).status, 200)
  subject = 'emp-2'; const other = await b.open(await there(three)); subject = 'emp-1'
  assert.match(other.text, /emp-2/); assert.equal((await press()).status, 403, 'a form of the first person does nothing for the second')
})

test('a forged answer ends no sign-in that is under way', async () => {
  const b = new Browser(s.origin), url = await there(await away(b, '/connections')), forged = new URL(url); forged.searchParams.set('state', 'forged')
  assert.equal((await b.open(forged.href)).status, 422)
  assert.equal((await new Browser(s.origin).open(url)).status, 422, 'it belongs to the browser that started it')
  assert.equal(at(await b.open(url)), '/connections')
})

test('too late, cancelled or refused: the page says so and leads to the same place again', async () => {
  const late = new Browser(s.origin), url = await there(await away(late, '/do')); await w.sql(`UPDATE oauth_store SET expires_at=now()-interval '1 second' WHERE model='WebLogin'`)
  const cancelled = new Browser(s.origin), state = new URL(await away(cancelled, '/do')).searchParams.get('state')!
  const wrong = new Browser(s.origin), code = new URL(await there(await away(wrong, '/do'))); code.searchParams.set('code', 'x'.repeat(43))
  for (const [b, to, status] of [[late, url, 422], [cancelled, `/login/callback?error=access_denied&state=${state}`, 401], [wrong, code.href, 401]] as const) {
    const p = await b.open(to); assert.deepEqual([p.status, onward(p)], [status, '/login?next=%2Fdo'], to); assert.match(p.text, /重新登录/)
    const done = await b.open(await there(await away(b, onward(p)!))); assert.equal(at(done), '/do')
  }
  const stranger = await new Browser(s.origin, { 'accept-language': 'en' }).open('/login/callback?code=x&state=y')
  assert.deepEqual([stranger.status, onward(stranger)], [422, '/login?next=%2Fsigned-in']); assert.match(stranger.text, />Sign in again</)
})

test('going back after a good sign-in leads on, and signs nobody in a second time', async () => {
  const b = new Browser(s.origin), url = await there(await away(b, '/connections')); assert.equal(at(await b.open(url)), '/connections')
  const before = await users(), again = await b.open(url); assert.deepEqual([again.status, at(again)], [200, '/connections']); assert.equal(await users(), before)
  const cancelled = await away(b, '/login?next=/do').catch(() => undefined); assert.equal(cancelled, undefined, 'somebody signed in is not sent to sign in')
})

test('sign-ins that nobody finishes do not pile up in the browser, and signing out forgets them', async () => {
  const b = new Browser(s.origin); let last = ''; for (let i = 0; i < 20; i++) last = await away(b, '/do')
  const kept = () => b.cookies('/').split('; ').filter((c) => c.startsWith('a2a_login')).length
  assert.ok(kept() > 1 && kept() <= 8, String(kept()))
  const page = await b.open(await there(last)); assert.equal(at(page), '/do')
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!; await b.open('/logout', { method: 'POST', body: new URLSearchParams({ csrf }) }); assert.equal(kept(), 0)
})

test('the login service being away is said with a way to try again', async (t) => {
  const lost = await startTestService(w, { devLogin: false, upstream: { issuer: 'http://127.0.0.1:1', clientId: 'a2a', clientSecret: SECRET } }); t.after(lost.close)
  const p = await new Browser(lost.origin).open('/do'); assert.deepEqual([p.status, onward(p)], [503, '/login?next=%2Fdo'])
})

test('our address opened in a browser shows the start page, and programs get what they got', async () => {
  const seen = await new Browser(s.origin).open('/mcp', { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }), start = await new Browser(s.origin).open('/')
  assert.equal(seen.status, 401); assert.match(seen.headers.get('www-authenticate')!, /resource_metadata=/); assert.match(seen.text, /<h1>/)
  assert.equal(/<h1>.*?<\/h1>/.exec(seen.text)![0], /<h1>.*?<\/h1>/.exec(start.text)![0]); assert.ok(seen.text.includes(`<code>${s.origin}/mcp</code>`)); assert.match(seen.text, /href="\/language\/en\?next=%2F"/)
  for (const accept of ['application/json, text/event-stream', 'text/event-stream', '*/*']) { const r = await fetch(`${s.origin}/mcp`, { headers: { accept } }); assert.equal(r.status, 401); assert.match(r.headers.get('content-type')!, /json/); assert.ok(r.headers.get('www-authenticate')) }
  const bad = await fetch(`${s.origin}/mcp`, { headers: { accept: 'text/html', authorization: 'Bearer not-a-token-at-all-00000' } }); assert.equal(bad.status, 401); assert.match(bad.headers.get('www-authenticate')!, /invalid_token/)
})
