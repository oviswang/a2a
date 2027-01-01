/** The trusted pages in English: complete, as strong as the Chinese ones, and never a word of a person's text changed. */
import { isPrepared } from '#core/util.ts'
import test, { after } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LOOKUP } from '#domain/lookup.ts'
import { allOps } from '#domain/registry.ts'
import { drainOutbox } from '#domain/worker.ts'
import { describe, forPage, LABELS, LEFT_OUT, NOTHING, RULES, when, WORDS } from '#service/html.ts'
import { otherLanguage, preferred } from '#service/language.ts'
import { offered } from '#service/texts.ts'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { tell } from '#service/answers.ts'
import { heading, problem, say, TITLES } from '#service/words.ts'
import { world, type Session } from '../harness.ts'
import { source, texts } from '../source.ts'
import { refusals } from '../../scripts/texts.ts'
import { complete, share } from './assets-fixtures.ts'
import { connect, GRANT } from './business.kit.ts'
import { CONFIRMED, previews } from './every-page.kit.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN 'Demo studio' ELSE 'Demo guild' END`)
/** tests/marked.ts takes its marks off a page, and these two read what a page is made of. */
const MARKED = !!process.env['MARKED_LOG'] && 'only for pages'
const HAN = /\p{Script=Han}|[，。：；（）、？]/u
const visible = (text: string) => text.replace(/<a class="lang".*?<\/a>/, '').replace(/<details class="languages">.*?<\/details>/, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
/** Everything people wrote in Chinese in the demo organizations, longest first. */
const written = (await w.sql(`SELECT t FROM (SELECT title t FROM asset_versions UNION SELECT title FROM capability_versions UNION SELECT v #>> '{}' FROM asset_versions, jsonb_path_query(payload, 'strict $.**') v WHERE jsonb_typeof(v)='string') x ORDER BY length(t) DESC`)).map((r) => r.t as string).filter((t) => HAN.test(t))
/** English throughout: with the people's own text taken out, no Chinese is left. */
function english(page: Page | string, own: string[] = written): string {
  const text = typeof page === 'string' ? page : page.text
  let rest = visible(text); for (const t of own) rest = rest.replaceAll(t, '')
  assert.doesNotMatch(rest, HAN, rest.slice(Math.max(0, rest.search(HAN) - 200), rest.search(HAN) + 200))
  if (typeof page !== 'string') { assert.match(text, /<html lang="en">/); assert.equal(page.headers.get('cache-control'), 'no-store') }
  return text
}
const reader = async (user: string, lang: 'en' | 'zh' = 'en') => { const b = new Browser(s.origin); await b.open(`/language/${lang}`); await b.signedIn(await b.open('/signed-in'), user); return b }
/** What the menu says about one language: where it leads, and the name. */
const link = (text: string, to: 'en' | 'zh-CN') => new RegExp(`<li><a lang="${to}" href="([^"]+)">([^<]+)</a></li>`).exec(text)

// ── Choosing a language ─────────────────────────────────────────────────────────────────────

test('the first language we have decides; one we do not have means English, and silence means Chinese', () => {
  for (const [header, lang] of [[undefined, 'zh'], ['', 'zh'], ['*', 'zh'], ['zh-CN,zh;q=0.9,en;q=0.8', 'zh'], ['zh-TW', 'zh'], ['ZH', 'zh'], ['en-SG,en;q=0.9,zh;q=0.8', 'en'], ['id', 'id'], ['th-TH, ms;q=0.5', 'th'], ['nl, *;q=0.1', 'en'],
    ['nl, zh;q=0.8, en;q=0.7', 'zh'], ['zh-TW,zh-Hant;q=0.9,en;q=0.8', 'zh'], ['pt-PT', 'pt'], ['ms-MY,ms;q=0.9,en;q=0.8', 'ms'], ['in-ID', 'id'], ['iw-IL,iw;q=0.9', 'en'], ['ur-PK', 'ur'], ['zh;q=0.3, en;q=0.9', 'en'], ['en;q=0.3, zh;q=0.9', 'zh'], ['zh;q=0, nl', 'en'], ['zh;q=0, th', 'th'], ['zh;q=0', 'en'], ['zh;q=0, *', 'en'], ['en;q=0', 'zh'], ['en;q=, *;q=x', 'zh'], ['zh;q=', 'zh'], ['en ; q=0.2 , zh ; q=0.4', 'zh'], ['zhx, en', 'en']] as const) assert.equal(preferred(header), lang, String(header))
})

test('the page follows the header, and an explicit choice wins over it until it is changed', async () => {
  const b = new Browser(s.origin), at = async (accept?: string) => (await b.open('/', accept ? { headers: { 'accept-language': accept } } : {})).text
  assert.match(await at(), /<html lang="zh-CN">.*安全页面/s); assert.match(await at('nl'), /<html lang="en">.*Secure page/s); assert.match(await at('th-TH'), /<html lang="th">.*หน้าที่ปลอดภัย/s); assert.match(await at('ar-EG'), /<html lang="ar" dir="rtl">/); assert.match(await at('zh-HK'), /lang="zh-CN"/)
  const set = await fetch(`${s.origin}/language/en?next=/`, { redirect: 'manual' }), cookie = set.headers.getSetCookie()
  assert.equal(set.status, 303); assert.equal(set.headers.get('location'), '/'); assert.equal(cookie.length, 1)
  assert.match(cookie[0]!, /^a2a_lang=en; Max-Age=\d+; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Lax$/)
  // A link on somebody else's site opens the page and leaves no choice behind. The website is the same site, and an older browser does not say.
  const from = async (site?: string) => { const r = await fetch(`${s.origin}/language/ur?next=/confirm/abc`, { redirect: 'manual', headers: site ? { 'sec-fetch-site': site } : {} }); return [r.status, r.headers.get('location'), r.headers.getSetCookie().length] }
  assert.deepEqual(await from('cross-site'), [303, '/confirm/abc', 0]); for (const site of ['same-site', 'same-origin', 'none', undefined]) assert.deepEqual(await from(site), [303, '/confirm/abc', 1], site)
  await b.open('/language/en'); assert.match(await at('zh-CN'), /lang="en"/)
  await b.open('/language/zh'); assert.match(await at('en'), /lang="zh-CN"/)
  const odd = await fetch(s.origin, { headers: { cookie: 'a2a_lang=<b>', 'accept-language': 'en' } }); assert.match(await odd.text(), /<html lang="en">/)
  const later = await fetch(`${s.origin}/language/fr?next=/`, { redirect: 'manual' }); assert.deepEqual([later.status, /^a2a_lang=(\w+);/.exec(later.headers.getSetCookie()[0]!)![1]], [303, 'fr'])
  await b.open('/language/fr'); assert.match(await at('zh-CN'), /<html lang="fr">.*Page sécurisée/s)
  // A language of the website that these pages are not offered in yet is remembered, and until then the page is in English.
  offered.delete('fr'); try { assert.match(await at('zh-CN'), /<html lang="en">/) } finally { offered.add('fr') }
  await b.open('/language/zh-CN'); assert.match(await at('en'), /<html lang="zh-CN">/)
  for (const none of ['xx', 'de-DE', 'EN', '__proto__', 'constructor']) assert.equal((await b.open(`/language/${none}`)).status, 404, none)
})

test('the link keeps the person on the page, changes nothing but the language, and leads nowhere else', async () => {
  const lin = await w.connect('lin'), asked = await lin.call('create_org', { name: 'Link Org' }), path = `/confirm/${asked.intent_id}`, b = s.browser('lin')
  const zh = await b.signedIn(await b.open(path), 'lin'), before = await w.sql('SELECT * FROM confirmations'), sessions = await w.sql('SELECT * FROM web_sessions ORDER BY token_hash')
  const [, to, name] = link(zh.text, 'en')!; assert.deepEqual([to, name], [`/language/en?next=${encodeURIComponent(path)}`, 'English'])
  const en = await b.open(to!); assert.equal(new URL(en.url).pathname, path); english(en)
  const [, back, own] = link(en.text, 'zh-CN')!; assert.equal(own, '简体中文')
  assert.equal((await b.open(back!)).text, zh.text)
  assert.deepEqual([await w.sql('SELECT * FROM confirmations'), await w.sql('SELECT * FROM web_sessions ORDER BY token_hash')], [before, sessions])
  for (const evil of ['https://evil.test/', '//evil.test', '/\\evil.test', '/%5cevil.test', 'javascript:alert(1)', '/confirm/../logout', '/confirm/a?x=//evil.test', '/logout', '/language/en', '/oauth/authorize', '\t//evil.test'])
    assert.equal((await fetch(`${s.origin}/language/en?next=${encodeURIComponent(evil)}`, { redirect: 'manual' })).headers.get('location'), '/signed-in', evil)
  assert.equal((await fetch(`${s.origin}/language/en?next=/&next=//evil.test`, { redirect: 'manual' })).headers.get('location'), '/signed-in')
  // A page that answers a form has no address to come back to.
  assert.doesNotMatch((await b.submit(await b.open(path), { decision: 'deny' })).text, /href="\/language\//)
  assert.equal(otherLanguage({ method: 'POST', path }, 'en'), undefined)
  // Before signing in the choice carries on to the page the person was going to.
  const fresh = new Browser(s.origin), login = await fresh.open(path), there = await fresh.open(link(login.text, 'en')![1]!)
  assert.match(english(there), /Choose a demo account/); assert.equal(new URL((await fresh.signedIn(there, 'lin')).url).pathname, path)
  // An address that cannot be returned to leads to the start page.
  const lost = await fetch(`${s.origin}/"><b>`, { headers: { accept: 'text/html', 'accept-language': 'en' } }), text = await lost.text()
  assert.equal(link(text, 'zh-CN')![1], '/language/zh?next=%2F'); assert.doesNotMatch(text, /<b>/)
})

test('over https the cookie is as well protected as the others', async () => {
  const { createServer } = await import('node:http'), { createApp } = await import('#service/app.ts'), appOrigin = 'https://api.a2a.test'
  const server = createServer(createApp(Object.assign(Object.create(w.env), { appOrigin }), { ...s.config, appOrigin, mcpResource: `${appOrigin}/mcp` }))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    const { request } = await import('node:http'), cookie = await new Promise<string[] | undefined>((done, no) => { request({ port: (server.address() as { port: number }).port, host: '127.0.0.1', path: '/language/en', headers: { host: 'api.a2a.test' } }, (r) => { r.resume(); done(r.headers['set-cookie']) }).on('error', no).end() })
    assert.match(cookie![0]!, /^__Host-a2a_lang=en; Max-Age=\d+; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Lax$/)
  } finally { server.closeAllConnections(); server.close() }
})

// ── Every page ──────────────────────────────────────────────────────────────────────────────

test('all pages other than the previews are in English, and warn as clearly', async () => {
  const b = await reader('lin'), stranger = new Browser(s.origin); await stranger.open('/language/en')
  assert.match(english(await stranger.open('/')), /is what you do here yourself/); english(await stranger.open('/login'))
  assert.match(english(await b.open('/')), /Signed in as: lin/); english(await b.open('/signed-in'))
  const authorize = async (name: string, uri: string, scope = 'a2a a2a:session') => `/oauth/authorize?${new URLSearchParams({ client_id: await s.register(name, uri), redirect_uri: uri, response_type: 'code', scope, code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256' })}`
  /** What the client does once the person has agreed: without it the connection is no use, and the page says so. */
  const collect = async (from: string, back: Page) => { const q = new URL(from, s.origin).searchParams; assert.equal((await s.token({ grant_type: 'authorization_code', client_id: q.get('client_id')!, redirect_uri: q.get('redirect_uri')!, code: new URL(back.url).searchParams.get('code')!, code_verifier: 'v'.repeat(43) })).status, 200) }
  const LOCAL = 'http://127.0.0.1:33418/callback'
  const asking = await authorize('Claude Code', LOCAL), consent = await b.open(asking)
  for (const part of ['Allow this agent to connect to A2A.FUN?', 'If you did not just start this connection, refuse it.', 'This computer (127.0.0.1:33418)', 'Choose separately for each session', 'read the restricted assets that you may see, and run sensitive operations', 'Always use: Demo studio', 'It cannot see restricted assets, and it cannot invite members, approve content or export for you. You do that yourself on this website.', 'runs only after your yes: on a secure page or, for small things and only if you agree to it below, in the conversation', '>Allow connection<', '>Refuse<']) assert.ok(english(consent).includes(part), part)
  assert.match(english(await b.submit(consent, { decision: 'approve' })), /Choose which organization this connection uses/)
  const back = await b.submit(consent, { decision: 'approve', choice: 'session' }); assert.equal(new URL(back.url).origin, 'http://127.0.0.1:33418'); await collect(asking, back)
  english(await b.submit(consent, { decision: 'approve', choice: 'none', csrf: 'x' }))
  english(await b.open('/consent/unknown'))
  assert.match((await b.open(await authorize('', 'https://client.test/cb'))).text, /<dd>It gave no name<\/dd>/)
  for (const bad of ['/oauth/authorize?client_id=none', '/oauth/authorize?client_id=%00', '/oauth/authorize?response_mode=form_post']) assert.match(english(await b.open(bad)), /could not be completed/)

  // Joining and creating on the same page, what automatic lookup sends, and one's own connections.
  const asks = await (await w.session('mei', 'codex', 'studio')).confirmed('invite_member', { email: 'pat@demo.invalid', permissions: ['maintainer'] }); await w.person('pat')
  const pat = await reader('pat'), hers = await authorize('Claude Code', LOCAL), first = await pat.open(hers)
  for (const part of ['Accept the invitation: join this organization and always use it', '<dt>Organization</dt><dd><strong>Demo studio</strong></dd><dt>Invited by</dt><dd>mei</dd><dt>Address of the inviter</dt><dd>mei@demo.invalid</dd><dt>Your permissions</dt><dd>Member, maintainer</dd><dt>Expires</dt><dd>27 Dec 2026, 16:00', 'Only automatic lookup waits until an owner of this organization switches it on.', 'Create a new organization and always use it', 'Once it is created, you can invite people on this website', 'Name of the new organization', 'Members may let their agents look up the organization’s methods automatically', 'Shall your agent look up methods by itself? It sends only short facts like the kind of work, never conversations, files or code. An owner must allow it too.', '>Connect with automatic lookup<', '>Connect only, ask when needed<', 'You are signed in as</dt><dd>pat@demo.invalid', 'conversations, code and files you did not choose. When you decide to share something, the text you chose goes to the service for a preview. Other members see nothing of it until you confirm, and it is erased if you do not.', 'Stop looking things up by yourself'])
    assert.ok(english(first).replaceAll('&#39;', '’').includes(part), part)
  for (const fields of [{ choice: 'new' }, { choice: 'none', org_name: 'Two answers' }, { choice: 'invite:missing' }] as Record<string, string>[]) assert.match(english(await pat.submit(first, { decision: 'approve', ...fields })), /Nothing was authorized, and no organization was joined or created\. Choose again below\./)
  await w.sql(`UPDATE invitations SET status='revoked' WHERE invitation_id=$1`, [asks.invitation_id]); assert.match(english(await pat.submit(first, { decision: 'approve', choice: `invite:${asks.invitation_id}` })), /This invitation was withdrawn/)
  // The page behind an invitation, in each of its states.
  const post = (id: string, body: string, c: string) => pat.open(`/do/join/${id}`, { method: 'POST', body: new URLSearchParams({ csrf: c, answer: body }) }), csrfOf = (p: { text: string }) => /name="csrf" value="([^"]+)"/.exec(p.text)![1]!, invited = async () => (await (await w.session('mei', 'codex', 'studio')).confirmed('invite_member', { email: 'pat@demo.invalid' })).invitation_id as string
  assert.match(english(await pat.open(`/do/join/${asks.invitation_id}`)), /This invitation is no longer valid\. Ask mei for a new one\./); assert.match(english(await pat.open('/do/join/inv_none')), /There is no such invitation for pat@demo\.invalid\. It may have gone to another address of yours\..*Use another account/s)
  assert.match(english(await (async () => { const out = new Browser(s.origin); await out.open("/language/en"); return out.open("/do/join/inv_none") })()), /Somebody invited you to an organization on A2A\.FUN\. Sign in with the invited address to see who\..*Sign in/s)
  const no = await invited(), open = await pat.open(`/do/join/${no}`); assert.match(english(open), /Join &#34;Demo studio&#34;\?.*Invited by<\/dt><dd>mei.*Your permissions<\/dt><dd>Member<.*After joining you can use the methods of this organization\. Your conversations, files you did not choose and private content are not given to it\..*>Join<.*Yes, I am not joining/s); assert.match(english(await post(no, 'decline', csrfOf(open))), /You did not join &#34;Demo studio&#34;\. If you want to later, ask mei for a new invitation\./)
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); await w.sql(`UPDATE invitations SET status='pending' WHERE invitation_id=$1`, [no]); assert.match(english(await post(no, 'join', csrfOf(open))), /<p class="warn" role="alert">[^<]*organization/); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`); await w.sql(`UPDATE invitations SET status='declined' WHERE invitation_id=$1`, [no])
  assert.match(english(await pat.open('/connections')), /No agent is connected to your account now/); const made = await pat.submit(first, { choice: 'new', org_name: 'Pat Org', decision: 'lookup' })
  assert.match(english(await pat.open('/connections')), /My connections.*Pat Org.*The sign-in was not completed/s); await collect(hers, made)
  assert.match(english(await pat.open('/connections')), /My connections.*My organizations.*Pat Org.*You are an owner.*Automatic lookup by members<\/dt><dd>Allowed.*Switch off for the organization.*My agents.*On, agreed 24 December 2026<.*Switch automatic lookup off.*Disconnect….*needs a new authorization.*Yes, disconnect.*What is not sent/s)
  assert.match(english(await b.open('/connections')), /Chosen separately for each session.*Off<.*Switch automatic lookup on/s); english(await b.submit(await b.open('/connections'), { change: 'x' }))
  await w.sql(`UPDATE connections SET auto_lookup_at=$1 WHERE user_id='user_lin'`, [w.clock]); const agreed = await w.connect('lin', 'other', { autoLookup: true }), ticket = (await agreed.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id
  assert.match(english(await b.open(`/bind/${ticket}`)), /You allowed this agent to look things up automatically/)

  const lin = await w.connect('lin', 'other'), bind = async () => `/bind/${(await lin.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id}`, one = await bind()
  const page = await b.open(one)
  for (const part of ['Let this session use this organization?', 'It gave no name', 'read the restricted assets that you may see, and run sensitive operations', 'If you did not just start this, refuse it.']) assert.ok(english(page).includes(part), part)
  assert.match(english(await b.submit(page, { decision: 'approve' })), /<h1>Agreed<\/h1><p>Go back to your agent to continue/); assert.match(english(await b.open(one)), /<h1>Agreed<\/h1>/)
  assert.match(english(await b.submit(await b.open(await bind()), { decision: 'deny' })), /<h1>Refused\. Nothing was done\.?<\/h1>/)

  const ask = async (name: string) => (await lin.call('create_org', { name })).intent_id as string, id = await ask('One Org'), confirm = await b.open(`/confirm/${id}`)
  assert.match(english(confirm), /Check all of it\. Your confirmation is valid once, and only for this content\./); assert.match(confirm.text, /24 Dec 2026, 16:10 \(UTC\+8, Singapore time\)/)
  assert.match(english(await b.submit(confirm, { decision: 'approve', digest: 'f'.repeat(64) })), /The content has changed/); english(await b.submit(confirm, { decision: 'maybe' })); english(await b.submit(confirm, { decision: 'approve' }, { origin: 'https://evil.test' }))
  assert.match(english(await b.submit(confirm, { decision: 'approve' })), /<h1>Confirmed<\/h1>/)
  await lin.call('create_org', {}, { intentId: id }); assert.match(english(await b.open(`/confirm/${id}`)), /already used/)
  const wrong = await reader('zhou'); assert.match(english(await wrong.open(`/confirm/${id}`)), /check that the account below is the one you want to use/)
  english(await stranger.open('/nothing', { headers: { accept: 'text/html' } })); english(await b.open('/mcp', { headers: { accept: 'text/html' } })); english(await b.open('/v1/none', { headers: { accept: 'text/html' } })); english(await stranger.open('/login/callback?code=x'))

  const mei = await w.session('mei', 'codex', 'studio'), owner = await reader('mei'), { export_id } = await mei.confirmed('request_export', { scope: 'all' })
  assert.match(english(await owner.open(`/exports/${export_id}`)), /not ready yet/)
  await drainOutbox(w.env)
  const down = await owner.open(`/exports/${export_id}`); assert.match(english(down), /works only once, and only until 24 Dec 2026, 16:05 \(UTC\+8, Singapore time\)/)
  assert.equal((await owner.submit(down, {})).status, 200); assert.match(english(await owner.submit(down, {})), /Open the download page again<\/a>/)
  const c = await mei.confirmed('create_connector', GRANT), key = await owner.open(`/connectors/${c.connector_id}`); assert.match(english(key), /shown only once.*Do not send it to an agent\./)
  assert.match(english(await owner.submit(key, {})), /After you close this page you cannot see the key again/); assert.match(english(await owner.submit(key, {})), /The key is shown only once/)

  const late = await ask('Late Org'), given = await ask('Given Org'), old = await b.open(`/confirm/${late}`); await b.submit(await b.open(`/confirm/${given}`), { decision: 'approve' })
  const guest = await mei.call('invite_member', { email: 'guest@demo.invalid' }), path = `/confirm/${guest.intent_id}`
  await w.sql(`UPDATE confirmations SET user_id='user_zhou', connection_id=$2 WHERE id=$1`, [guest.intent_id, (await w.connect('zhou')).principal.connectionId])
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); assert.match(english(await wrong.open(path)), /For now only owners can enter/)
  await w.sql(`UPDATE orgs SET access_paused=false, rights_epoch=rights_epoch+1 WHERE id='studio'`); assert.match(english(await wrong.open(path)), /Permissions in the organization have changed/)
  const stale = await bind(); w.advance(11)
  assert.match(english(await b.open(stale)), /has expired/); assert.match(english(await b.open(`/confirm/${late}`)), /has expired/); assert.match(english(await b.open(`/confirm/${given}`)), /You agreed, but it was not used in time.*nothing was done/)
  assert.match(english(await b.submit(old, { decision: 'approve' })), /Not done: this request has expired or was refused/)
  const front = await b.open('/'); assert.match(english(await b.submit(front, {})), /Signed out/); assert.match(english(await b.submit(front, {})), /Your sign-in has expired/)
  const tight = await startTestService(w, { limits: { connection: 9, org: 9, ip: 1 } })
  try { const t = new Browser(tight.origin); await t.open('/language/en'); await t.open('/login'); assert.match(english(await t.open('/login', { headers: { accept: 'text/html' } })), /Too many requests/) } finally { await tight.close() }
})

test('an error without a translation keeps its own words after the meaning of its code', () => {
  assert.equal(problem('QUOTA', '这句话还没有译文。'), 'A limit was reached. 这句话还没有译文。')
  assert.equal(problem('QUOTA', '每人最多创建 5 个组织，你已达到上限。'), 'Each person can create at most 5 organizations, and you have reached that limit.')
  assert.equal(problem('NOT_FOUND', 'constructor'), 'This was not found, or you do not have access to it. constructor')
})

// ── Previews ────────────────────────────────────────────────────────────────────────────────

test('the confirm page of every operation is in English, and neither preview nor digest knows the language', async () => {
  const w = await world(), s = await startTestService(w)
  try {
    const seen = new Set<string>(), browsers = new Map<string, Browser>()
    /** Opens the page in both languages and compares what is stored, before and after, with what the client was told. */
    const look = async (who: Session, op: string, input: object, ...parts: string[]) => {
      const asked = await who.call(op, input), row = () => w.sql('SELECT preview, digest, status, action FROM confirmations WHERE id=$1', [asked.intent_id]), user = who.user.slice(5)
      let b = browsers.get(user); if (!b) { browsers.set(user, b = new Browser(s.origin)); await b.signedIn(await b.open('/signed-in'), user) }
      const [stored] = await row(), zh = await b.open(`/language/zh?next=/confirm/${asked.intent_id}`), page = await b.open(`/language/en?next=/confirm/${asked.intent_id}`)
      assert.deepEqual({ preview: stored.preview, digest: stored.digest }, { preview: asked.preview, digest: asked.digest }, op); assert.deepEqual(await row(), [stored])
      for (const p of [zh, page]) assert.ok(p.text.includes(`<dd><code>${asked.digest}</code></dd>`) && p.text.includes(`name="digest" value="${asked.digest}"`), op)
      const text = visible(english(page)); for (const part of parts) assert.ok(text.includes(part), `${op}: ${part}\n${text}`)
      // Complete: as many fields, values and list entries as the Chinese page.
      for (const tag of [/<dt>/g, /<dd>/g, /<li>/g]) assert.equal(text.match(tag)?.length, visible(zh.text).match(tag)?.length, `${op} ${tag}`)
      seen.add(stored.action)
      return asked
    }
    await previews(w, look)
    assert.deepEqual(CONFIRMED.filter((name) => !seen.has(name)), [], 'an operation whose confirm page nobody has read in English'); assert.ok(seen.has('commit_share'))
  } finally { await s.close() }
})

test('what a person wrote stays as written, even where it equals a word or sentence of ours', { skip: MARKED }, () => {
  const show = (v: unknown, action = 'x') => describe(forPage(action, v as Record<string, unknown>, 'en'), '', 'en').text, has = (v: unknown, ...parts: string[]) => { const text = visible(show(v)); for (const p of parts) assert.ok(text.includes(p), `${p}\n${text}`) }
  has({ title: '标题', 标题: '通过', 理由: '无', 组织: '所有者', 成员: '成员', 任务: '确认后立即生效。', 许可名称: '长期' }, '<dt>Title</dt><dd>标题</dd>', '<dd>通过</dd>', '<dd>无</dd>', '<dd>所有者</dd>', '<dt>Member</dt><dd>成员</dd>', '<dd>确认后立即生效。</dd>', '<dd>长期</dd>')
  has({ payload: { scope: '通过', 说明: '不限', valid_from: '2026-12-10T00:00:00+08:00', inputs: '2026-12-10T00:00:00+08:00' }, details: { reasons: ['无'] } }, '<dt>Scope</dt><dd>通过</dd>', '<dt>说明</dt><dd>不限</dd>', '<dd>10 Dec 2026, 00:00 (UTC+8, Singapore time)</dd>', '<dt>Inputs</dt><dd>2026-12-10T00:00:00+08:00</dd>', '<li>无</li>')
  // Aliases and free text in fields that hold our codes elsewhere.
  has({ readers: ['org', 'restricted'] }, '<li>org</li><li>restricted</li>'); has({ readers: 'org' }, '<dd>Everyone in the organization</dd>')
  has({ purpose: 'share' }, '<dd>share</dd>'); has({ purpose: 'share', target_org: 'x' }, '<dt>Purpose</dt><dd>Share</dd>')
  has({ 用例: [{ 结果: '未通过', 说明: '未通过', 预期: { kind: 'skill', status: true, diff: [{ field: 'title', before: null, after: '无' }] }, 实际: 'org' }] }, '<dt>Result</dt><dd>Fail</dd>', '<dt>Note</dt><dd>未通过</dd>', '<dt>kind</dt><dd>skill</dd>', '<dt>status</dt><dd>true</dd>', '<dt>field</dt><dd>title</dd>', '<dt>after</dt><dd>无</dd>', '<dd>org</dd>')
  // Names inside our sentences, including names that read like one of our own endings.
  for (const [reviewer, zh, en] of [['成员', '你、成员和维护人', 'You, 成员 and the maintainers'], ['维护人', '你和维护人', 'You and 维护人'], ['a$&{}', '你、a$&{}和这项资产的维护人', 'You, a$&{} and the maintainer of this asset'], [null, '你和维护人', 'You and the maintainers']]) has({ reviewer, visible_during_review: zh }, `<dd>${en}</dd>`)
  has({ 环境: '已核实 · 版本未知 m r · c 版本未知（客户端自报）' }, '<dd>已核实 · 版本未知 m r · c version unknown (reported by the client)</dd>'); has({ 适用环境: ['p m 版本未知 · c 1（已核实）'] }, '<li>p m version unknown · c 1 (verified)</li>')
  has({ title: '你没有权限查看标题', member: 'x' }, '你没有权限查看标题<span class="muted"> (Unless this is the title itself, it means: you do not have permission to see the title.)</span>')
  // Nothing is dropped: an unknown key, code and sentence of ours all appear.
  has({ 全新字段: 'x', 说明: '一句没有译文的话。', excluded: { new_code: 2 }, flags: ['new_flag'], not_ready: [{ field: 'payload.steps', rule: 'new_rule' }] }, '<dt>全新字段</dt>', '一句没有译文的话。', '<dt>new_code</dt><dd>2</dd>', 'new_flag', 'Body · Steps: new_rule')
  // A name may hold our marks and whole sentences of ours. It is never taken apart, and never read as ours.
  for (const reviewer of ['A：你和维护人', 'mei：关', 'a，改为 b', '当前 a，改为 b', 'x（精简）', 'x（已暂停）', '必要资料 x 不可用。', '和这项资产的维护人', '你、x和维护人', '{}', '{t}', '$&'])
    for (const [zh, en] of [[`你、${reviewer}和维护人`, `You, ${reviewer} and the maintainers`], [`你、${reviewer}和这项资产的维护人`, `You, ${reviewer} and the maintainer of this asset`], [`你和${reviewer}`, `You and ${reviewer}`]]) has({ reviewer, visible_during_review: zh }, `<dt>Visible during review to</dt><dd>${en}</dd>`)
  // The marks for hidden characters and the escaping are the same code in both languages.
  assert.ok(show({ title: '<b>\u202e' }).includes('&#60;b&#62;‹U+202E›'))
})

test('the Chinese page does not read a person\'s own words as our codes either', () => {
  const show = (v: unknown) => describe(v).text
  assert.match(show({ readers: ['org', 'restricted'] }), /<li>org<\/li><li>restricted<\/li>/); assert.match(show({ readers: 'org' }), /<dd>组织内全体成员<\/dd>/)
  assert.match(show({ purpose: 'share' }), /<dt>用途<\/dt><dd>share<\/dd>/); assert.match(show({ purpose: 'share', target_org: 'x' }), /<dt>用途<\/dt><dd>共享<\/dd>/)
  assert.match(show({ projects: { status: 'org', 'a.b': 'title' } }), /<dt>项目对应<\/dt><dd><dl><dt>status<\/dt><dd>org<\/dd><dt>a\.b<\/dt><dd>title<\/dd><\/dl><\/dd>/)
  assert.match(show({ 用例: [{ 预期: true, 实际: false }] }), /<dt>预期<\/dt><dd>是<\/dd><dt>实际<\/dt><dd>否<\/dd>/)
})

test('the page of a proposal shows a chosen reviewer by name, whatever the name says', async () => {
  const w = await world(), s = await startTestService(w), alias = 'A：你和维护人'
  try {
    await w.join('ana', 'studio', ['member', 'maintainer']); await w.sql(`UPDATE memberships SET alias=$1 WHERE user_id='user_ana'`, [alias]); await w.sql(`UPDATE memberships SET alias='org' WHERE user_id='user_zhou' AND org_id='studio'`)
    const lin = await w.session('lin', 'claude_code', 'studio'), asked = await lin.call('prepare_share', { ...share('skill'), audience: 'restricted', reader_ids: ['user_zhou'], reviewer_id: 'user_ana' }), b = new Browser(s.origin)
    await b.signedIn(await b.open('/signed-in'), 'lin')
    const at = async (lang: string) => visible((await b.open(`/language/${lang}?next=/confirm/${asked.intent_id}`)).text)
    const en = await at('en'), zh = await at('zh')
    assert.ok(en.includes(`<dt>Visible during review to</dt><dd>You and ${alias}</dd>`), en); assert.ok(zh.includes(`<dt>检查期间谁能看到</dt><dd>你和${alias}</dd>`), zh)
    assert.match(en, /<dt>Who can read it<\/dt><dd><ul><li>org<\/li>/); assert.match(zh, /<dt>能阅读的人<\/dt><dd><ul><li>org<\/li>/)
  } finally { await s.close() }
})

test('an English time names its zone and is the same instant', { skip: MARKED }, () => {
  const at = new Date('2026-12-25T07:42:05Z')
  assert.equal(when(at, 'en'), '25 Dec 2026, 15:42 (UTC+8, Singapore time)'); assert.equal(when(at, 'en', 'seconds'), '25 Dec 2026, 15:42:05 (UTC+8, Singapore time)'); assert.equal(when(at), '2026年12月25日 15:42（北京时间）')
  assert.equal(when(new Date('2026-12-31T16:00:00Z'), 'en'), '1 Jan 2027, 00:00 (UTC+8, Singapore time)')
  assert.ok(describe({ valid_until: '2026-02-30T00:00:00Z' }, '', 'en').text.includes('<dd>2026-02-30T00:00:00Z</dd>'))
  // What we wrote down ourselves has thousandths of a second, which say nothing to anybody. Anywhere else they stay.
  for (const lang of ['zh', 'en'] as const) {
    for (const shown of [{ 邀请到期: '2026-12-25T07:42:05.123Z' }, { 变化: [{ field: '生效时间', before: null, after: '2026-12-25T07:42:05.123Z' }] }]) { const { text } = describe(shown, '', lang); assert.ok(text.includes(when(at, lang, 'seconds')), text); assert.doesNotMatch(text, /T07:42/) }
    assert.match(describe({ payload: { 生效时间: '2026-12-25T07:42:05.123Z' } }, '', lang).text, /2026-12-25T07:42:05\.123Z/)
  }
})

test('the license that every organization starts with is named in the language of the page, one that somebody named is not', async () => {
  const w = await world(), s = await startTestService(w), OURS = '仅限组织内部使用', EN = 'For use inside the organization only'
  try {
    await w.sql(`UPDATE licenses SET label=$1 WHERE org_id='studio'`, [OURS]); const mei = await w.session('mei', 'claude_code', 'studio'), asked = await mei.call('prepare_share', share('skill')), b = new Browser(s.origin); await b.signedIn(await b.open('/signed-in'), 'mei')
    const at = async (lang: string, path: string) => visible((await b.open(`/language/${lang}?next=${path}`)).text), paths = [`/confirm/${asked.intent_id}`, '/do/licenses/studio']
    for (const path of paths) { const en = await at('en', path); assert.ok(en.includes(`>${EN}<`), en); assert.ok(!en.includes(`>${OURS}<`), en); assert.ok((await at('zh', path)).includes(`>${OURS}<`)) }
    await w.sql(`UPDATE licenses SET label='决定' WHERE org_id='studio'`); assert.ok((await at('en', paths[1]!)).includes('>决定<'))
  } finally { await s.close() }
})

// ── What agents are told ────────────────────────────────────────────────────────────────────

test('agents are answered in English over both ways in; what is stored, the codes and what a person wrote stay as they are', async () => {
  const auth = await s.authorize({ user: 'mei', clientName: 'Chat', singleOrg: 'studio' }), lin = await s.authorize({ user: 'lin', clientName: 'Chat', singleOrg: 'studio' })
  const post = async (token: string, op: string, input: object) => (await s.http(token, op, { input })).body as any
  const title = '市场：新版本。', draft = share('knowledge', { title, payload: { ...complete.knowledge.payload, source: '推荐' }, details: { ...complete.knowledge.details, statement: '记录已存在。' } })
  // The license that every new organization starts with.
  const [{ label: named }] = await w.sql(`SELECT label FROM licenses WHERE org_id='studio' AND license_id=$1`, [draft['license_id']]) as [{ label: string }]; await w.sql(`UPDATE licenses SET label='仅限组织内部使用' WHERE org_id='studio' AND license_id=$1`, [draft['license_id']])
  const first = await post(lin.accessToken, 'prepare_share', draft), asked = first.data; assert.ok(asked, JSON.stringify(first)); assert.equal(asked.status, 'confirmation_required'); assert.match(asked.next, /^The person opens confirm_url and checks all of it\. Their yes there submits it/)
  assert.deepEqual([asked.preview.title, asked.preview.details.statement, asked.preview.payload.source], [title, '记录已存在。', '推荐'])
  assert.equal(asked.preview.license.label ?? asked.preview.license, 'For use inside the organization only'); assert.match(asked.preview.visible_during_review, /^[A-Z][^\p{Script=Han}]*$/u)
  const [kept] = await w.sql(`SELECT preview FROM confirmations WHERE id=$1`, [asked.intent_id]); assert.match(JSON.stringify(kept!['preview']), /仅限组织内部使用/); assert.match(kept!['preview'].visible_during_review, /维护人/)
  // The person still confirms in their own language what is stored, whatever language the agent got.
  assert.match((await (await reader('lin', 'zh')).open(`/confirm/${asked.intent_id}`)).text, /仅限组织内部使用/)
  const wrong = await post(auth.accessToken, 'get_version', { ref: 'nothing@1' }); assert.deepEqual([wrong.code, wrong.message], ['NOT_FOUND', 'Nothing was found that you can access.'])
  const res = await fetch(`${s.origin}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_version', arguments: { ref: 'nothing@1' } } }) })
  const text = await res.text(); assert.match(text, /Nothing was found that you can access/); assert.match(text, /NOT_FOUND/); assert.doesNotMatch(text, HAN)
  await w.sql(`UPDATE licenses SET label=$2 WHERE org_id='studio' AND license_id=$1`, [draft['license_id'], named])
})

// ── Nothing new without English ─────────────────────────────────────────────────────────────

/** Index just after the value that starts at `i`: the next comma, or closing bracket, on the same level. */
test('every operation, and every Chinese text that a preview is built from, has an English one', () => {
  assert.deepEqual(allOps.filter((o) => (o.write || o.sensitive || o.confirm) && !TITLES[o.title]).map((o) => o.title), [])
  // Every definition that makes a preview, found by its name or by a `confirm` that it holds.
  const files = ['ops/identity', 'ops/assets', 'ops/capabilities', 'ops/evaluation', 'ops/exports', 'ops/business', 'ops/learning', 'ops/pilot', 'ops/usage', 'ops/questions', 'ops/requests', 'ops/platform', 'assets/rights', 'assets/share', 'assets/submissions', 'assets/conflicts', 'assets/documents', 'assets/find'].map((f) => `packages/domain/${f}.ts`)
  const found = new Map<string, string>(), roots: string[] = []
  for (const f of files) for (const [name, t] of source(f).defs) if (t.some((x, i) => (x.text === 'confirm' && t[i + 1]?.text === ':' && t[i + 2]?.kind === 'word') || (x.text === 'openConfirmation' && t[i + 1]?.text === '('))) { roots.push(name); texts(f, name, found) }
  assert.ok(roots.length >= allOps.filter((o) => o.confirm && !isPrepared(o.name)).length, roots.join())
  for (const sample of ['操作', '默认许可', '首次设置', '必要资料 {} 不可用。', '你、{}和维护人', '（已暂停）', '双方意见都会保留。', '客户端自报', '成员自动查找']) assert.ok(found.has(sample), `the reader no longer finds ${sample}`)
  // Said when a lookup gets no answer, never shown on a page.
  for (const refusal of ['独立复验还没有完成。还有人没有检查，所以这里不说明有没有结果。', ...Object.values(LOOKUP).map((x) => x.unanswered)]) assert.ok(found.delete(refusal), refusal)
  // Why nothing can be sent to the team of A2A.FUN now, which the next test looks at. What an agent is told about one that was handed in already is no text of a preview: see messages.test.ts.
  for (const told of ['向 A2A.FUN 团队反馈的功能目前关闭，这次没有发送。', '这个组织的所有者不允许从这里向 A2A.FUN 团队反馈，这次没有发送。']) assert.ok(found.delete(told), told)
  // Said beside the preview of a correction, and what a version that was stopped is called elsewhere. Neither is a text of a preview, and answers.ts has the English of each.
  for (const beside of [...found.keys()].filter((zh) => /^(旧版本是别人停用的|本人不能停用旧版本|本人用过旧版本|新的以后才生效|这一份设了 review_first|这个版本(已停用|已退役|已隔离|没有通过复验|现在不能使用)，请先|它或它依赖的资料，独立复验)/.test(zh))) { assert.ok(tell(beside), beside); found.delete(beside) }
  const done = (zh: string) => heading(zh, LABELS[zh] ?? zh) !== zh && !HAN.test(heading(zh, LABELS[zh] ?? zh)) || !HAN.test(say(zh)) || !HAN.test(say(`{}${zh}`).replace('{}', '')) || zh === '你没有权限查看标题'
  assert.deepEqual([...found].filter(([zh]) => !done(zh)).map(([zh, where]) => `${where}: ${zh}`), [])
  for (const zh of Object.values(LABELS)) assert.doesNotMatch(heading(zh, zh), HAN, zh)
  for (const table of [LEFT_OUT, RULES, NOTHING, ...Object.values(WORDS)]) for (const zh of Object.values(table)) assert.doesNotMatch(say(zh), HAN, zh)
})

test('every refusal that these pages can show has an English one', () => {
  const all = [...refusals().keys()]; assert.ok(all.length > 200, String(all.length))
  assert.deepEqual(all.filter((zh) => HAN.test(problem('INVALID', zh))), [])
})
