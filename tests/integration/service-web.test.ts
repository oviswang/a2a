/** Trusted pages, as a person's browser sees them. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Provider } from 'oidc-provider'
import { newId } from '#core/util.ts'
import { CSS, describe, esc, forPage, html, STYLE } from '#service/html.ts'
import { Browser, startTestService } from '#service/testing.ts'
import { devJwks } from '#service/config.ts'
import { sweepExpired } from '#service/jobs.ts'
import { rejects, world } from '../harness.ts'
import { share } from './assets-fixtures.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())

/** A pending confirmation, opened through the real operation. */
async function pending(user: string, name = `新组织 ${newId('x')}`) {
  const c = await w.connect(user), r = await c.call('create_org', { name })
  return { session: c, id: r.intent_id as string, path: `/confirm/${r.intent_id}`, name, digest: r.digest as string }
}
const statusOf = async (id: string) => (await w.sql('SELECT status FROM confirmations WHERE id=$1', [id]))[0].status

test('confirm page: sign in, see everything, approve once', async () => {
  const p = await pending('lin'), b = new Browser(s.origin)
  const login = await b.open(p.path)
  assert.match(login.url, /\/login\?next=/)                    // same answer for a link that does not exist
  assert.match((await new Browser(s.origin).open('/confirm/intent_missing')).url, /\/login\?next=/)
  const page = await b.signedIn(login, 'lin')
  assert.equal(new URL(page.url).pathname, p.path)
  for (const text of ['创建组织', p.name, p.digest, 'Claude Code', '北京时间']) assert.ok(page.text.includes(text), text)
  assert.match((await b.submit(page, { decision: 'approve' })).text, /已确认/)
  assert.equal(await statusOf(p.id), 'confirmed')
  assert.equal((await p.session.call('create_org', {}, { intentId: p.id })).created, true)
  const again = await b.open(p.path)
  assert.match(again.text, /已经使用过/); assert.doesNotMatch(again.text, /name="decision"/)
})

test('the pages name a client as it registered itself: Muse and Muse Code, two products of one maker, and Claude are told apart', async () => {
  for (const [clientName, shown] of [['Muse', 'Muse'], ['Meta Muse', 'Meta Muse'], ['Muse Code', 'Muse Code'], ['Claude', 'Claude'], ['', '没有写名称']] as const) {
    const { accessToken } = await s.authorize({ user: 'zhou', clientName }), r = await s.http(accessToken, 'create_org', { input: { name: `缪斯 ${newId('x')}` } }), b = s.browser('zhou')
    const page = await b.signedIn(await b.open(new URL(r.body['data'].confirm_url).pathname), 'zhou')
    assert.equal(/智能体自称<\/dt><dd>([^<]*)</.exec(page.text)?.[1], shown, clientName)
  }
})

test('a registration that is gone: the page says how to add the entry again, and for a helper program where it keeps the old one', async () => {
  const at = (more = '') => `/oauth/authorize?client_id=gone&redirect_uri=http%3A%2F%2F127.0.0.1%3A33418%2Fcallback&response_type=code&scope=a2a${more}`, b = new Browser(s.origin)
  const plain = await b.open(at()); assert.equal(plain.status, 400); assert.match(plain.text, /invalid_client/); assert.match(plain.text, /在你的智能体里删掉 A2A\.FUN，再重新添加/); assert.match(plain.text, /管理员/); assert.doesNotMatch(plain.text, /\.mcp-auth/)
  assert.match((await b.open(at('&agent=kode'))).text, /\.mcp-auth/); assert.doesNotMatch((await b.open(at('&agent=nobody'))).text, /\.mcp-auth/)
  await b.open('/language/en?next=/signed-in'); assert.match((await b.open(at('&agent=kode'))).text, /Remove A2A\.FUN from your agent and add it again[\s\S]*\.mcp-auth in your home folder/)
  // Any other failure still says to start again.
  const other = await new Browser(s.origin).open('/oauth/authorize?response_type=code&response_mode=form_post&agent=kode'); assert.match(other.text, /重新发起连接/); assert.doesNotMatch(other.text, /\.mcp-auth/)
})

test("someone else's confirm link looks like one that does not exist, and cannot be approved", async () => {
  const p = await pending('lin'), mei = new Browser(s.origin), own = await pending('mei')
  const page = await mei.signedIn(await mei.open(own.path), 'mei')
  const theirs = await mei.open(p.path), missing = await mei.open('/confirm/intent_000000000000000000000000')
  assert.equal(theirs.status, 404)
  const strip = (t: string) => t.replace(/req_[0-9a-f]+/g, '').replace(/\?next=[^"]+/g, '').replace(/name="next" value="[^"]*"/, '')          // the menu of languages and signing out lead back to the address that was opened
  assert.equal(strip(theirs.text), strip(missing.text))
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!
  assert.equal((await mei.open(p.path, { method: 'POST', body: new URLSearchParams({ csrf, digest: p.digest, decision: 'approve' }) })).status, 404)
  assert.equal(await statusOf(p.id), 'pending')
})

test('CSRF token, origin and displayed digest are all required to approve', async () => {
  const p = await pending('zhou'), b = new Browser(s.origin), page = await b.signedIn(await b.open(p.path), 'zhou')
  assert.equal((await b.submit(page, { decision: 'approve', csrf: 'guess' })).status, 403)
  assert.equal((await b.submit(page, { decision: 'approve', csrf: '' })).status, 403)
  assert.equal((await b.submit(page, { decision: 'approve' }, { origin: 'https://evil.test' })).status, 403)
  assert.equal((await b.submit(page, { decision: 'approve', digest: 'f'.repeat(64) })).status, 409)
  assert.equal((await b.submit(page, { decision: 'maybe' })).status, 422)
  assert.equal(await statusOf(p.id), 'pending')
  // Another person's token does not fit this session.
  const mei = new Browser(s.origin), own = await pending('mei'), theirs = await mei.signedIn(await mei.open(own.path), 'mei')
  assert.equal((await b.submit(page, { decision: 'approve', csrf: /name="csrf" value="([^"]+)"/.exec(theirs.text)![1]! })).status, 403)
  assert.match((await b.submit(page, { decision: 'deny' })).text, /已拒绝/)
  assert.deepEqual((await w.sql('SELECT status, payload, preview FROM confirmations WHERE id=$1', [p.id]))[0], { status: 'denied', payload: null, preview: null })
})

test('an expired confirmation shows no button, and an expired or closed browser session cannot act', async () => {
  const p = await pending('lin'), b = new Browser(s.origin), page = await b.signedIn(await b.open(p.path), 'lin')
  w.advance(11)
  assert.match((await b.open(p.path)).text, /已过期/)
  await b.submit(page, { decision: 'approve' })
  assert.equal(await statusOf(p.id), 'cancelled')
  const q = await pending('lin'), fresh = await b.open(q.path)
  const out = await b.submit({ ...fresh, text: fresh.text.slice(fresh.text.lastIndexOf('<form')) }, {})
  assert.match(out.text, /已退出/)
  assert.equal((await b.submit(fresh, { decision: 'approve' })).status, 401)
  await b.signedIn(await b.open(q.path), 'lin')
  w.advance(13 * 60)
  assert.match((await b.open(q.path)).url, /\/login/)
})

test('every page names the style by its content, so a new version is never shown in the style of the last', async () => {
  const get = async (path: string) => { const r = await fetch(s.origin + path); return [r.status, r.headers.get('content-type'), r.headers.get('cache-control'), (await r.text()) === CSS] }, css = 'text/css; charset=utf-8'
  assert.match(STYLE, /^\/assets\/trusted\.[0-9a-f]{12}\.css$/)
  for (const path of ['/', '/confirm/none']) assert.deepEqual((await s.browser('lin').open(path)).text.match(/href="[^"]*\.css"/g), [`href="${STYLE}"`], path)
  assert.deepEqual(await get(STYLE), [200, css, 'public, max-age=31536000, immutable', true])
  assert.deepEqual(await get('/assets/trusted.css'), [200, css, 'public, max-age=3600', true], 'what earlier pages name')
  assert.deepEqual(await get('/assets/trusted.0123456789ab.css'), [200, css, 'no-store', true], 'a page of another version still has a style, which is not kept under that name')
})

test('pages carry a strict policy, load no script, and escape what a client or model wrote', async () => {
  const b = s.browser('lin'), id = await s.register('<img src=x onerror=alert(1)>"Codex')
  const url = `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: 'http://127.0.0.1:33418/callback', response_type: 'code', scope: 'a2a', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`
  const page = await b.signedIn(await b.open(url), 'lin'), csp = page.headers.get('content-security-policy')!
  for (const part of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "style-src 'self'", "form-action 'self' http://127.0.0.1:33418"]) assert.ok(csp.includes(part), part)
  assert.equal(page.headers.get('x-frame-options'), 'DENY'); assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.doesNotMatch(page.text, /<script|<img|style=/); assert.match(page.text, /&#60;img src=x/)
  assert.doesNotMatch(page.text, /每次会话单独选择/)             // the client did not ask for session mode
  assert.match(page.text, /工作室（演示）/); assert.match(page.text, /行业协会（演示）/)
  assert.match(page.text, /value="deny" formnovalidate/)         // refusing must not require choosing an org first
  // Orgs the person is not in, and session mode the client did not ask for, cannot be forced.
  const zhou = s.browser('zhou'), z = await zhou.signedIn(await zhou.open(url), 'zhou')
  assert.equal((await zhou.submit(z, { choice: 'org:guild', decision: 'approve' })).status, 404)
  assert.equal((await zhou.submit(z, { choice: 'session', decision: 'approve' })).status, 422)
  assert.equal(new URL((await zhou.submit(z, { choice: 'none', decision: 'deny' })).url).searchParams.get('error'), 'access_denied')
  assert.equal((await w.sql('SELECT count(*)::int AS n FROM connections WHERE client_id=$1', [id]))[0].n, 0)
})

test('after the answer the page lets the browser go on to where the client may be called back, and nowhere else', async () => {
  const b = s.browser('lin'), policy = async (uri: string) => {
    const page = await b.signedIn(await b.open(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: await s.register('X', uri), redirect_uri: uri, response_type: 'code', scope: 'a2a', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`), 'lin')
    return /form-action ([^;]*)/.exec(page.headers.get('content-security-policy')!)![1]
  }
  assert.equal(await policy('https://agent.test/cb'), "'self' https:")                 // its site may pass the person on to another one
  assert.equal(await policy('http://localhost:8787/cb'), "'self' http://localhost:8787")
  assert.equal(await policy('http://[::1]:8787/cb'), "'self' http:")
  assert.equal(await policy('cursor://anysphere.cursor-mcp/oauth/callback'), "'self' cursor:")
  for (const path of ['/', '/connections']) assert.match((await b.open(path)).headers.get('content-security-policy')!, /form-action 'self'$/, path)
})

test('previews are shown whole: nested values, unknown fields and hidden characters', () => {
  assert.equal(esc(`<a href='x'>&"`), '&#60;a href=&#39;x&#39;&#62;&#38;&#34;')
  assert.equal(esc('safe\u202egnp.exe\u200b'), 'safe‹U+202E›gnp.exe‹U+200B›')
  const text = describe({ title: 'T', odd_field: [{ deep: ['一', null] }], export_allowed: false, body: 'a\nb', audience: 'restricted' }).text
  for (const part of ['标题', 'odd_field', 'deep', '一', '未提供', '<dd>否</dd>', '<pre>a\nb</pre>', '仅限获准的人']) assert.ok(text.includes(part), part)
  // A translated code is only translated in its own field: "scope" in a payload is the author's own text.
  const change = describe({ diff: [{ field: 'payload.scope', before: 'org', after: '<b>' }, { field: 'audience', before: null, after: 'org' }] }).text
  for (const part of ['正文 · 范围', 'org 改为 &#60;b&#62;', '新增：组织内全体成员']) assert.ok(change.includes(part), change)
  assert.equal(html`${['<b>', html`<i>${'&'}</i>`]}`.text, '&#60;b&#62;<i>&#38;</i>')
})

test('previews use the words of the person who approves, not our codes', () => {
  const grant = describe({ valid_until: null, revision: null, actions: ['read', 'review'], member: 'zhou' }).text
  for (const part of ['查看', '评审', '全部版本', '长期有效']) assert.ok(grant.includes(part), part)
  assert.doesNotMatch(grant, />read<|>review</)
  const out = describe(forPage('request_export', { scope: 'all', included: { by_kind: { skill: 2 } }, excluded: { feedback_private: 1, brand_new_code: 1 }, evidence_status: 'unavailable' })).text
  for (const part of ['全部可以导出的内容', '技能', '没有同意导出的反馈', 'brand_new_code', '没有可以计算的数据']) assert.ok(out.includes(part), part)
  assert.ok(describe({ valid_from: '2026-12-10T00:00:00+08:00', note: '改于 2026-12-10T00:00:00+08:00' }).text.match(/2026年12月10日 00:00（北京时间）.*改于 2026-12-10T00:00:00\+08:00/))
  assert.ok(describe({ input_schema: { type: 'array', note: '<b>' } }).text.includes(esc('{"type":"array","note":"<b>"}')))
  // Two different times never read the same, and a date that does not exist is not turned into another one.
  const times = describe({ diff: [{ field: 'license.valid_until', before: '2027-12-31T15:59:00.000Z', after: '2027-12-31T15:59:59.000Z' }] }).text
  assert.match(times, /2027年12月31日 23:59（北京时间） 改为 2027年12月31日 23:59:59（北京时间）/)
  for (const odd of ['2026-02-30T00:00:00Z', '2026-12-31T24:00:00Z', '2026-12-10T00:00:00.500Z', '2026-12-10T00:00:00+99:00']) assert.ok(describe({ valid_from: odd }).text.includes(`<dd>${esc(odd)}</dd>`), odd)
  // New content is listed once. A change keeps its differences.
  const diff = [{ field: 'title', before: null, after: 'T' }]
  assert.doesNotMatch(describe(forPage('commit_share', { base_ref: null, title: 'T', diff })).text, /新增：/)
  assert.match(describe(forPage('commit_share', { base_ref: 'a@1', title: 'T', diff })).text, /新增：T/)
  // What is decided comes first and what follows from it last, however the database ordered the keys.
  const order = describe({ 说明: 'z', 用例: [], 结论: '通过', 评审对象: 'a@1' }).text
  assert.deepEqual([...order.matchAll(/<dt>(.*?)<\/dt>/g)].map((m) => m[1]), ['评审对象', '结论', '用例', '说明'])
})

test('nobody meets a dead end: front page, missing pages, wrong account, late approval', async () => {
  const b = new Browser(s.origin), front = await b.open('/')
  assert.equal(front.status, 200); assert.ok(front.text.includes(s.config.mcpResource)); assert.match(front.text, /href="\/login"/)
  // A browser gets a page and a program gets JSON, for the same missing address.
  const get = (accept: string) => fetch(`${s.origin}/nothing`, { headers: { accept } })
  const seen = await get('text/html,application/xhtml+xml,*/*;q=0.8'); assert.equal(seen.status, 404); assert.match(seen.headers.get('content-type')!, /html/); assert.match(await seen.text(), /没有这个页面/)
  assert.equal((await (await get('*/*')).json() as { code: string }).code, 'NOT_FOUND')
  // Signed in as the wrong person: the refusal says as whom, and offers the way out.
  const p = await pending('lin'), wrong = await b.signedIn(await b.open(p.path), 'mei')
  assert.equal(wrong.status, 404); assert.match(wrong.text, /当前账号：mei/); assert.match(wrong.text, /action="\/logout"/); assert.doesNotMatch(wrong.text, new RegExp(p.name))
  // Agreeing too late is not reported as having refused.
  const lin = new Browser(s.origin), page = await lin.signedIn(await lin.open(p.path), 'lin')
  await w.sql(`UPDATE confirmations SET expires_at=$2 WHERE id=$1`, [p.id, new Date(w.clock.getTime() - 1000)])
  const late = await lin.submit(page, { decision: 'approve' })
  assert.match(late.text, /没有执行：这个请求已过期/); assert.doesNotMatch(late.text, /已拒绝，/)
})

test('an approval nobody used in time no longer sends the person back to continue', async () => {
  const p = await pending('lin'), c = await w.connect('lin'), bind = `/bind/${(await c.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id}`, b = s.browser('lin')
  for (const path of [p.path, bind]) { await s.approvePage('lin', s.origin + path); assert.match((await b.open(path)).text, /<h1>已(确认|同意)<\/h1><p>请回到你的智能体继续/) }
  w.advance(11)
  for (const path of [p.path, bind]) { const { text } = await b.open(path); assert.match(text, /已过期，没有执行任何操作/, path); assert.doesNotMatch(text, /继续/) }
  // Once it was cleared away, whoever comes late does not read that somebody cancelled it, and the agent hears that it was too late.
  const zhou = await w.connect('zhou', 'other', { singleOrg: 'studio' }), late = await zhou.call('prepare_share', share('skill')); w.advance(24 * 60 + 1); await sweepExpired(w.env); assert.equal(await statusOf(late.intent_id), 'cancelled')
  const z = s.browser('zhou'), over = await z.signedIn(await z.open(`/confirm/${late.intent_id}`), 'zhou'); assert.match(over.text, /这次操作已过期或已取消，没有执行任何操作，内容已清除。需要的话，请让你的智能体重新准备。/)
  assert.match((await rejects(zhou.call('commit_share', { intent_id: late.intent_id }), 'CONFIRMATION_REQUIRED')).message, /^确认已过期，请重新预览。$/)
  const other = await zhou.call('prepare_share', share('skill')); await zhou.call('cancel_share', { intent_id: other.intent_id }); assert.match((await rejects(zhou.call('commit_share', { intent_id: other.intent_id }), 'CONFIRMATION_REQUIRED')).message, /内容或范围已变化/)
})

test('while an organization is paused for a check, the page of a member says why it shows nothing', async () => {
  const mei = await w.session('mei', 'codex', 'studio'), kim = 'zhou', ask = await mei.call('invite_member', { email: 'paused-guest@demo.invalid' })
  await w.sql(`UPDATE confirmations SET user_id='user_zhou', connection_id=$2 WHERE id=$1`, [ask.intent_id, (await w.connect(kim)).principal.connectionId])
  const b = s.browser(kim), path = `/confirm/${ask.intent_id}`
  assert.match((await b.signedIn(await b.open(path), kim)).text, /paused-guest/)
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`)
  try { const { text } = await b.open(path); assert.match(text, /暂时只有所有者可以进入/); assert.doesNotMatch(text, /paused-guest|value="approve"/) } finally { await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`) }
})

test('binding page: approve and deny, for the right person only', async () => {
  const c = await w.connect('lin'), challenge = 'A'.repeat(43)
  const open = async () => (await c.call('select_org', { org_id: 'studio', challenge })).binding_id as string
  const one = await open(), two = await open(), state = async (id: string) => (await w.sql('SELECT status FROM context_intents WHERE id=$1', [id]))[0].status
  assert.equal((await s.browser('zhou').open(`/bind/${one}`)).status, 404)
  assert.match(await s.approvePage('lin', `${s.origin}/bind/${one}`), /<h1>已同意<\/h1><p>请回到你的智能体继续。/); assert.equal(await state(one), 'approved')
  assert.match(await s.approvePage('lin', `${s.origin}/bind/${two}`, 'deny'), /<h1>已拒绝，没有执行任何操作<\/h1><p>不用再做别的，可以关闭这个页面。/); assert.equal(await state(two), 'denied')
})

test('sign-in goes through a real OpenID provider with state, nonce and PKCE; an unverified email is not kept', async (t) => {
  // A second, separate oidc-provider plays the company login service. Its login form is skipped: the test names the person.
  let subject = 'emp-1', verified = true, name = '林工'
  const server = createServer((req, res) => handler(req, res)); let handler: Parameters<typeof createServer>[1] & {} = () => {}
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done)); t.after(() => { server.closeAllConnections(); server.close() })
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const svc = await startTestService(w, { devLogin: false, upstream: { issuer, clientId: 'a2a', clientSecret: 'upstream-secret-for-tests-only-0001' } }); t.after(svc.close)
  const idp = new Provider(issuer, {
    clients: [{ client_id: 'a2a', client_secret: 'upstream-secret-for-tests-only-0001', redirect_uris: [`${svc.origin}/login/callback`] }], jwks: devJwks() as never, cookies: { keys: ['idp'] },
    claims: { openid: ['sub', 'email', 'email_verified', 'name'], email: ['email'], profile: ['name'] }, scopes: ['openid', 'profile', 'email'], conformIdTokenClaims: false,
    findAccount: (_c, id) => ({ accountId: id, claims: () => ({ sub: id, email: 'Boss@Corp.test', email_verified: verified, name }) }),
    interactions: { url: (_c, i) => `/act/${i.uid}` }, features: { devInteractions: { enabled: false } },
  })
  const app = idp.callback()
  handler = async (req, res) => {
    if (!req.url!.startsWith('/act/')) return app(req, res)
    const grant = new idp.Grant({ accountId: subject, clientId: 'a2a' }); grant.addOIDCScope('openid profile email')
    await idp.interactionFinished(req, res, { login: { accountId: subject, remember: false }, consent: { grantId: await grant.save() } })
  }
  // Whoever signed out to use another account gets to pick one. Otherwise the sign-in service would send them straight back with the old one.
  const prompt = async (path: string) => new URL((await fetch(svc.origin + path, { redirect: 'manual' })).headers.get('location')!).searchParams.get('prompt')
  assert.deepEqual([await prompt('/login?next=/consent/x'), await prompt('/login?another=1&next=/consent/x')], [null, 'select_account'])
  const signIn = async (b: Browser) => {
    const away = await b.open('/login'); assert.equal(new URL(away.url).origin, issuer)
    const q = new URL(away.url).searchParams
    for (const k of ['state', 'nonce', 'code_challenge']) assert.ok(q.get(k), k)
    const back = await new Browser(issuer).open(away.url)
    return back.url
  }
  const b = new Browser(svc.origin), callback = await signIn(b)
  // The callback belongs to the browser that started it.
  assert.equal((await new Browser(svc.origin).open(callback)).status, 422)
  assert.match((await b.open(callback)).text, /林工/)
  const again = await b.open(callback); assert.deepEqual([again.status, new URL(again.url).pathname], [200, '/signed-in'])      // used up: it signs nobody in, and leads on
  const [user] = await w.sql(`SELECT * FROM users WHERE issuer=$1`, [issuer])
  assert.deepEqual([user.subject, user.verified_email, user.alias], ['emp-1', 'boss@corp.test', '林工'])

  const other = new Browser(svc.origin), wrong = new URL(await signIn(other)); wrong.searchParams.set('state', 'forged')
  assert.equal((await other.open(wrong.href)).status, 422)
  assert.match((await other.open('/signed-in')).url, new RegExp(issuer))      // still signed out

  // A name is shown to other people, so nothing invisible in it is kept, and it stays whole when it is cut.
  subject = 'emp-9'; name = ` 林\u202e工\u2028 \u200b(已认证)${'😀'.repeat(60)}`; const named = new Browser(svc.origin); await named.open(await signIn(named))
  assert.equal((await w.sql(`SELECT alias FROM users WHERE subject='emp-9'`))[0].alias, `林工 (已认证)${'😀'.repeat(52)}`); await w.sql(`DELETE FROM users WHERE subject='emp-9'`).catch(() => w.sql(`UPDATE users SET issuer='x' WHERE subject='emp-9'`))

  // Same email, different subject: a different account, never merged. Unverified: not stored at all.
  subject = 'emp-2'; verified = false
  const third = new Browser(svc.origin); await third.open(await signIn(third))
  const rows = await w.sql(`SELECT subject, verified_email FROM users WHERE issuer=$1 ORDER BY subject`, [issuer])
  assert.deepEqual(rows, [{ subject: 'emp-1', verified_email: 'boss@corp.test' }, { subject: 'emp-2', verified_email: null }])
  assert.equal((await third.open('/login', { method: 'POST', body: new URLSearchParams({ person: 'lin', state: 'x' }) })).status, 404)   // no dev login here
})
