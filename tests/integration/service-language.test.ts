/** The trusted pages in English: complete, as strong as the Chinese ones, and never a word of a person's text changed. */
import test, { after } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { AppError } from '#core/errors.ts'
import { LOOKUP } from '#domain/lookup.ts'
import { allOps } from '#domain/registry.ts'
import { drainOutbox } from '#domain/worker.ts'
import { describe, forPage, LABELS, LEFT_OUT, NOTHING, RULES, when, WORDS } from '#service/html.ts'
import { otherLanguage, preferred } from '#service/language.ts'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { heading, problem, say, TITLES } from '#service/words.ts'
import { world, type Session } from '../harness.ts'
import { tokens, type Token } from '../source.ts'
import { complete, share } from './assets-fixtures.ts'
import { connect, FIELDS, GRANT } from './business.kit.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN 'Demo studio' ELSE 'Demo guild' END`)
const HAN = /\p{Script=Han}|[，。：；（）、？]/u
const visible = (text: string) => text.replace(/<a class="lang".*?<\/a>/, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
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
const link = (text: string) => /<a class="lang"[^>]* href="([^"]+)">([^<]+)<\/a>/.exec(text)

// ── Choosing a language ─────────────────────────────────────────────────────────────────────

test('the first language we have decides; other languages mean English, and silence means Chinese', () => {
  for (const [header, lang] of [[undefined, 'zh'], ['', 'zh'], ['*', 'zh'], ['zh-CN,zh;q=0.9,en;q=0.8', 'zh'], ['zh-TW', 'zh'], ['ZH', 'zh'], ['en-SG,en;q=0.9,zh;q=0.8', 'en'], ['id', 'en'], ['th-TH, ms;q=0.5', 'en'], ['id, *;q=0.1', 'en'],
    ['id, zh;q=0.8, en;q=0.7', 'zh'], ['zh;q=0.3, en;q=0.9', 'en'], ['en;q=0.3, zh;q=0.9', 'zh'], ['zh;q=0, th', 'en'], ['zh;q=0', 'en'], ['zh;q=0, *', 'en'], ['en;q=0', 'zh'], ['en;q=, *;q=x', 'zh'], ['zh;q=', 'zh'], ['en ; q=0.2 , zh ; q=0.4', 'zh'], ['zhx, en', 'en']] as const) assert.equal(preferred(header), lang, String(header))
})

test('the page follows the header, and an explicit choice wins over it until it is changed', async () => {
  const b = new Browser(s.origin), at = async (accept?: string) => (await b.open('/', accept ? { headers: { 'accept-language': accept } } : {})).text
  assert.match(await at(), /<html lang="zh-CN">.*安全页面/s); assert.match(await at('th'), /<html lang="en">.*Secure page/s); assert.match(await at('zh-HK'), /lang="zh-CN"/)
  const set = await fetch(`${s.origin}/language/en?next=/`, { redirect: 'manual' }), cookie = set.headers.getSetCookie()
  assert.equal(set.status, 303); assert.equal(set.headers.get('location'), '/'); assert.equal(cookie.length, 1)
  assert.match(cookie[0]!, /^a2a_lang=en; Max-Age=\d+; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Lax$/)
  await b.open('/language/en'); assert.match(await at('zh-CN'), /lang="en"/)
  await b.open('/language/zh'); assert.match(await at('en'), /lang="zh-CN"/)
  const odd = await fetch(s.origin, { headers: { cookie: 'a2a_lang=<b>', 'accept-language': 'en' } }); assert.match(await odd.text(), /<html lang="en">/)
  assert.equal((await b.open('/language/fr')).status, 404)
})

test('the link keeps the person on the page, changes nothing but the language, and leads nowhere else', async () => {
  const lin = await w.connect('lin'), asked = await lin.call('create_org', { name: 'Link Org' }), path = `/confirm/${asked.intent_id}`, b = s.browser('lin')
  const zh = await b.signedIn(await b.open(path), 'lin'), before = await w.sql('SELECT * FROM confirmations'), sessions = await w.sql('SELECT * FROM web_sessions ORDER BY token_hash')
  const [, to, name] = link(zh.text)!; assert.deepEqual([to, name], [`/language/en?next=${encodeURIComponent(path)}`, 'English'])
  const en = await b.open(to!); assert.equal(new URL(en.url).pathname, path); english(en)
  const [, back, own] = link(en.text)!; assert.equal(own, '中文')
  assert.equal((await b.open(back!)).text, zh.text)
  assert.deepEqual([await w.sql('SELECT * FROM confirmations'), await w.sql('SELECT * FROM web_sessions ORDER BY token_hash')], [before, sessions])
  for (const evil of ['https://evil.test/', '//evil.test', '/\\evil.test', '/%5cevil.test', 'javascript:alert(1)', '/confirm/../logout', '/confirm/a?x=//evil.test', '/logout', '/language/en', '/oauth/authorize', '\t//evil.test'])
    assert.equal((await fetch(`${s.origin}/language/en?next=${encodeURIComponent(evil)}`, { redirect: 'manual' })).headers.get('location'), '/signed-in', evil)
  assert.equal((await fetch(`${s.origin}/language/en?next=/&next=//evil.test`, { redirect: 'manual' })).headers.get('location'), '/signed-in')
  // A page that answers a form has no address to come back to.
  assert.equal(link((await b.submit(await b.open(path), { decision: 'deny' })).text), null)
  assert.equal(otherLanguage({ method: 'POST', path }, 'en'), undefined)
  // Before signing in the choice carries on to the page the person was going to.
  const fresh = new Browser(s.origin), login = await fresh.open(path), there = await fresh.open(link(login.text)![1]!)
  assert.match(english(there), /Choose a demo account/); assert.equal(new URL((await fresh.signedIn(there, 'lin')).url).pathname, path)
  // An address that cannot be returned to leads to the start page.
  const lost = await fetch(`${s.origin}/"><b>`, { headers: { accept: 'text/html', 'accept-language': 'en' } }), text = await lost.text()
  assert.equal(link(text)![1], '/language/zh?next=%2F'); assert.doesNotMatch(text, /<b>/)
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
  for (const part of ['Allow this agent to connect to A2A.FUN?', 'If you did not just start this connection, refuse it.', 'This computer (127.0.0.1:33418)', 'Choose separately for each session', 'read the restricted assets that you may see, and run sensitive operations', 'Always use: Demo studio', 'It cannot see restricted assets, and it cannot invite members, approve content or export for you. You do that yourself on this website.', 'runs only after you confirm it on a secure page', '>Allow connection<', '>Refuse<']) assert.ok(english(consent).includes(part), part)
  assert.match(english(await b.submit(consent, { decision: 'approve' })), /Choose which organization this connection uses/)
  const back = await b.submit(consent, { decision: 'approve', choice: 'session' }); assert.equal(new URL(back.url).origin, 'http://127.0.0.1:33418'); await collect(asking, back)
  english(await b.submit(consent, { decision: 'approve', choice: 'none', csrf: 'x' }))
  english(await b.open('/consent/unknown'))
  assert.match((await b.open(await authorize('', 'https://client.test/cb'))).text, /<dd>It gave no name<\/dd>/)
  for (const bad of ['/oauth/authorize?client_id=none', '/oauth/authorize?client_id=%00', '/oauth/authorize?response_mode=form_post']) assert.match(english(await b.open(bad)), /could not be completed/)

  // Joining and creating on the same page, what automatic lookup sends, and one's own connections.
  const asks = await (await w.session('mei', 'codex', 'studio')).confirmed('invite_member', { email: 'pat@demo.invalid', permissions: ['maintainer'] }); await w.person('pat')
  const pat = await reader('pat'), hers = await authorize('Claude Code', LOCAL), first = await pat.open(hers)
  for (const part of ['Accept the invitation: join this organization and always use it', '<dt>Organization</dt><dd><strong>Demo studio</strong></dd><dt>Invited by</dt><dd>mei</dd><dt>Address of the inviter</dt><dd>mei@demo.invalid</dd><dt>Your permissions</dt><dd>Member, Maintainer</dd><dt>Expires</dt><dd>27 Dec 2026, 16:00', 'It has no effect until an owner switches it on.', 'Create a new organization and always use it', 'Once it is created, you can invite people on this website', 'Name of the new organization', 'Members may let their agents look up the organization’s approved methods automatically', 'Look up this organization’s methods automatically while working', 'Tick this if you want your agent to look up your organization’s methods while you work. An owner of the organization must allow it too.', 'You are signed in as</dt><dd>pat@demo.invalid', 'conversations, files and code. When you decide to share something, the text you chose goes to the service for a preview. Other members see nothing of it until you confirm, and it is erased if you do not.', 'Stop looking things up by yourself'])
    assert.ok(english(first).replaceAll('&#39;', '’').includes(part), part)
  for (const fields of [{ choice: 'new' }, { choice: 'none', org_name: 'Two answers' }, { choice: 'invite:missing' }] as Record<string, string>[]) assert.match(english(await pat.submit(first, { decision: 'approve', ...fields })), /Nothing was authorized, and no organization was joined or created\. Choose again below\./)
  await w.sql(`UPDATE invitations SET status='revoked' WHERE invitation_id=$1`, [asks.invitation_id]); assert.match(english(await pat.submit(first, { decision: 'approve', choice: `invite:${asks.invitation_id}` })), /This invitation was withdrawn/)
  // The page behind an invitation, in each of its states.
  const post = (id: string, body: string, c: string) => pat.open(`/do/join/${id}`, { method: 'POST', body: new URLSearchParams({ csrf: c, answer: body }) }), csrfOf = (p: { text: string }) => /name="csrf" value="([^"]+)"/.exec(p.text)![1]!, invited = async () => (await (await w.session('mei', 'codex', 'studio')).confirmed('invite_member', { email: 'pat@demo.invalid' })).invitation_id as string
  assert.match(english(await pat.open(`/do/join/${asks.invitation_id}`)), /This invitation is no longer valid\. Ask mei for a new one\./); assert.match(english(await pat.open('/do/join/inv_none')), /There is no such invitation for pat@demo\.invalid\. It may have gone to another address of yours\..*Use another account/s)
  assert.match(english(await (async () => { const out = new Browser(s.origin); await out.open("/language/en"); return out.open("/do/join/inv_none") })()), /Somebody invited you to an organization on A2A\.FUN\. Sign in with the invited address to see who\..*Sign in/s)
  const no = await invited(), open = await pat.open(`/do/join/${no}`); assert.match(english(open), /Join &#34;Demo studio&#34;\?.*Invited by<\/dt><dd>mei.*Your permissions<\/dt><dd>Member<.*After joining you can use the methods this organization approved\. Your conversations, files and private content are not given to it\..*>Join<.*Yes, do not join/s); assert.match(english(await post(no, 'decline', csrfOf(open))), /You did not join &#34;Demo studio&#34;\. If you want to later, ask mei for a new invitation\./)
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); await w.sql(`UPDATE invitations SET status='pending' WHERE invitation_id=$1`, [no]); assert.match(english(await post(no, 'join', csrfOf(open))), /<p class="warn" role="alert">[^<]*organization/); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`); await w.sql(`UPDATE invitations SET status='declined' WHERE invitation_id=$1`, [no])
  assert.match(english(await pat.open('/connections')), /No agent is connected to your account now/); const made = await pat.submit(first, { decision: 'approve', choice: 'new', org_name: 'Pat Org', auto_lookup: 'yes' })
  assert.match(english(await pat.open('/connections')), /My connections.*Pat Org.*The sign-in was not completed/s); await collect(hers, made)
  assert.match(english(await pat.open('/connections')), /My connections.*Pat Org.*On, agreed 24 December 2026<.*Switch automatic lookup off.*Disconnect….*needs a new authorization.*Yes, disconnect.*What is not sent.*My organizations.*Automatic lookup by members<\/dt><dd>Allowed.*Switch off for the organization/s)
  assert.match(english(await b.open('/connections')), /Chosen separately for each session.*Off<.*Switch automatic lookup on/s); english(await b.submit(await b.open('/connections'), { change: 'x' }))
  await w.sql(`UPDATE connections SET auto_lookup_at=$1 WHERE user_id='user_lin'`, [w.clock]); const agreed = await w.connect('lin', 'other', { autoLookup: true }), ticket = (await agreed.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id
  assert.match(english(await b.open(`/bind/${ticket}`)), /You allowed this agent to look things up automatically/)

  const lin = await w.connect('lin', 'other'), bind = async () => `/bind/${(await lin.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id}`, one = await bind()
  const page = await b.open(one)
  for (const part of ['Let this session use this organization?', 'Another agent', 'read the restricted assets that you may see, and run sensitive operations', 'If you did not just start this, refuse it.']) assert.ok(english(page).includes(part), part)
  assert.match(english(await b.submit(page, { decision: 'approve' })), /Agreed\. Go back to your agent/); assert.match(english(await b.open(one)), /Agreed\./)
  assert.match(english(await b.submit(await b.open(await bind()), { decision: 'deny' })), /Refused\. Nothing was done\./)

  const ask = async (name: string) => (await lin.call('create_org', { name })).intent_id as string, id = await ask('One Org'), confirm = await b.open(`/confirm/${id}`)
  assert.match(english(confirm), /Check all of it\. Your confirmation is valid once, and only for this content\./); assert.match(confirm.text, /24 Dec 2026, 16:10 \(UTC\+8, Singapore time\)/)
  assert.match(english(await b.submit(confirm, { decision: 'approve', digest: 'f'.repeat(64) })), /The content has changed/); english(await b.submit(confirm, { decision: 'maybe' })); english(await b.submit(confirm, { decision: 'approve' }, { origin: 'https://evil.test' }))
  assert.match(english(await b.submit(confirm, { decision: 'approve' })), /Confirmed\./)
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
    await w.sql(`UPDATE orgs SET name='Demo studio' WHERE id='studio'`)
    for (const u of ['ana', 'bo']) await w.join(u, 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
    const at = (u: string) => w.session(u, 'claude_code', 'studio'), [mei, ana, bo, lin, zhou] = [await at('mei'), await at('ana'), await at('bo'), await at('lin'), await at('zhou')]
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
      for (const tag of [/<dt>/g, /<dd>/g, /<li>/g]) assert.equal(text.match(tag)?.length, zh.text.match(tag)?.length, `${op} ${tag}`)
      seen.add(stored.action)
      return asked
    }
    const go = async (who: Session, op: string, input: object, ...parts: string[]) => { const asked = await look(who, op, input, ...parts); await who.approve(asked.intent_id); return who.call(op === 'prepare_share' ? 'commit_share' : op, op === 'prepare_share' ? { intent_id: asked.intent_id } : {}, op === 'prepare_share' ? {} : { intentId: asked.intent_id }) }

    await look(lin, 'create_org', { name: 'Export allowed' }, 'Create an organization', '<dt>Organization name</dt><dd>Export allowed</dd>', 'Can be read and changed within the organization. Export is not allowed')
    await look(mei, 'invite_member', { email: 'new@demo.invalid', permissions: ['maintainer'] }, 'Invite a member', '<dt>Valid for (hours)</dt><dd>72</dd>', '<li>Maintainer</li>', 'No message is sent.')
    await w.person('ned'); const { invitation_id } = await mei.confirmed('invite_member', { user_id: 'user_ned' }), joining = ['Accept an invitation', '<dt>Organization</dt><dd>Demo studio</dd>', '<dt>Invited by</dt><dd>mei</dd>', '<dt>Address of the inviter</dt><dd>mei@demo.invalid</dd>', '<li>Member</li>', '<dt>Invitation expires</dt><dd>27 Dec 2026, 16:00']
    await look(await w.connect('ned'), 'accept_invite', { invitation_id }, ...joining, 'After that you can choose it in a new session.')
    await w.join('ned', 'guild'); const fixed = await w.connect('ned', 'other', { singleOrg: 'guild' }); await look(fixed, 'accept_invite', { invitation_id }, ...joining, 'To use this organization, connect again in the agent afterwards')
    await w.sql('UPDATE connections SET bound_org=NULL WHERE id=$1', [fixed.principal.connectionId]); await look(fixed, 'accept_invite', { invitation_id }, ...joining, 'the connection that asked always uses it from then on. Automatic lookup stays off.')
    await look(mei, 'set_member_permissions', { user_id: 'user_lin', permissions: ['owner'] }, 'Current permissions', 'New permissions', 'agents can go on')
    await look(mei, 'remove_member', { user_id: 'user_zhou' }, '<dt>Member to remove</dt><dd>zhou</dd>', 'ends at once. Versions already accepted are kept. What they have already read, copied or downloaded cannot be recalled.')
    await look(lin, 'leave_org', { org_id: 'studio' }, 'Leave an organization', 'Versions you can download first', '<dt>Version</dt><dd>skill@1</dd>', 'Your access to this organization ends at once. Versions already accepted are kept and go on showing your name, and feedback you wrote is kept too. Notes you wrote when you looked at old work again are erased. What you', 'After you leave you cannot')
    await mei.call('set_org_controls', { exports_paused: true })
    await look(mei, 'set_org_controls', { exports_paused: false, auto_suggest: true }, 'Pause exports: on', 'Pause exports: off', 'Automatic lookup by members: on', 'Takes effect as soon as you confirm.')
    await go(mei, 'set_org_controls', { exports_paused: false, auto_archive: true }, 'still waiting will be archived automatically too')
    for (const backups of ['delete_with_content', 'expire_normally']) await look(mei, 'request_org_closure', { keep_days: 30, backups }, 'Nothing is deleted right after you confirm.', 'the service operator deletes the content and the backups', '<li>Unused invitations</li>')
    await go(mei, 'manage_license', { action: 'create', license_id: 'new-license', label: 'Teaching', purposes: ['internal_review', 'teaching'], can_read: true, can_modify: true, valid_until: '2027-06-01T00:00:00Z' }, 'Create a license', '<dd>Added: Teaching</dd>', '<li>Internal review</li><li>teaching</li>', '<dt>Reading allowed</dt><dd>Added: Yes</dd>', 'Added: 1 Jun 2027, 08:00 (UTC+8, Singapore time)')
    await look(mei, 'manage_license', { action: 'update', license_id: 'new-license', valid_until: null }, 'Allow more under a license', '08:00 (UTC+8, Singapore time) changes to No end date', 'Takes effect for every version under this license')
    await look(mei, 'grant_access', { asset_id: 'skill', user_id: 'user_zhou', actions: ['read', 'download'], purpose: 'share' }, '<dt>Member</dt><dd>zhou</dd>', '<li>Read</li><li>Download</li>', '<dt>Purpose</dt><dd>share</dd>', 'All versions', 'No end date')

    // Sharing: complete and new, for chosen people, unfinished, and a change to what exists.
    const inEnglish = (kind: 'skill' | 'knowledge') => ({ ...share(kind), title: `Example ${kind}`, ...(kind === 'skill' ? { payload: { inputs: 'two spans', steps: 'compare them', outputs: 'overlap or not' } } : { payload: { source: 'Delivery specs', valid_from: '2026-12-10T00:00:00+08:00', scope: 'org' }, details: { statement: 'The frame rate is 25', source_digest: 'a'.repeat(64) } }) })
    await look(lin, 'prepare_share', inEnglish('skill'), 'Submit a proposal', '<dt>Purpose</dt><dd>Share</dd>', '<dt>Type</dt><dd>Skill</dd>', 'Everyone in the organization', 'You and the maintainers', 'All of it is new. It is listed below.', '<code>{"type":"boolean"}</code>', '<li>Chinese</li>')
    await look(lin, 'prepare_share', { ...inEnglish('knowledge'), audience: 'restricted', reader_ids: ['user_zhou'], reviewer_id: 'user_ana' }, 'Only people who were given access', '<li>zhou</li>', '<dd>You and ana</dd>', '<dt>Scope</dt><dd>org</dd>', '10 Dec 2026, 00:00 (UTC+8, Singapore time)')
    await look(lin, 'prepare_share', { ...inEnglish('skill'), title: 'Unfinished', details: { ...complete.skill.details, search_words: ['caption\u202e'] }, origin: undefined, reviewer_id: 'user_ana' }, '<dt>Still missing</dt>', 'You, ana and the maintainers', 'Incomplete. It must be completed before review', 'We cannot verify which organization the content comes from')
    await look(zhou, 'propose_change', { baseline_ref: 'skill@1', title: 'Better check', payload: inEnglish('skill').payload, details: complete.skill.details, counterexample: { input: '[0,1000) and [1000,1800)', expected: 'none', observed: 'overlap' }, expected_change: 'touching is fine', regression_refs: ['failure@1'], rollback_ref: 'skill@1', rollback_when: 'two false alarms in a week', origin: { org_id: 'studio' } },
      '<dt>Purpose</dt><dd>Change</dd>', '<dt>Observed</dt><dd>overlap</dd>', ' changes to Better check', '<dt>Regression samples</dt>', '<dt>Roll back to</dt><dd>skill@1</dd>', '<dt>When to roll back</dt><dd>two false alarms in a week</dd>')

    // Reviews and recommendations, with an environment whose client did not say its version.
    for (const [id, version] of [['env-a', '1.0'], ['env-b', null]]) await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio',$1,'p','m','r1','claude_code',$2,'t','c','reported',$1,'user_mei')`, [id, version])
    await look(mei, 'verify_environment', { env_id: 'env-a', evidence: { method: 'Compared with the about page', evidence_ref: 'check-7' } }, 'Verify a model environment', 'Compared with the about page')
    const CAP = 'capability:subtitle-check', opinion = { target: `${CAP}@2`, baseline_rev: 1, env_id: 'env-a', sample_digest: 'one', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass', must_pass: false, expected: false, note: 'not given' }], reasons: 'Looks right.' }
    await look(ana, 'record_review', { ...opinion, env_id: 'env-b' }, 'p m r1 · claude_code version unknown (reported by the client)'); await look(ana, 'record_review', { ...opinion, env_id: undefined }, 'Not specified. It counts for every environment')
    await look(ana, 'record_review', { ...opinion, hard_failure: true, verdict: 'fail' }, 'this version stops being recommended. This cannot be undone. The only way on is to submit a new version.', '<dt>A case that must pass has failed</dt><dd>Yes</dd>')
    await look(lin, 'record_review', opinion, 'You took part in this version, so your opinion is for reference only.'); await look(ana, 'record_review', { ...opinion, reviewer_kind: 'model' }, 'Supporting opinion from a model', 'It cannot replace an independent review by a person.')
    await go(ana, 'record_review', opinion, 'Review by a person', '<dt>Conclusion</dt><dd>Pass</dd>', '<dt>Expected</dt><dd>false</dd>', '<dt>Note</dt><dd>not given</dd>', 'By confirming you state that you made this judgment yourself.', '<dt>Counts as an independent review</dt><dd>Yes</dd>')
    const cap = { capability_id: 'subtitle-check', task_scope: 'subtitle_check', env_id: 'env-a', reason: 'Fewer false alarms.' }
    const first = await look(mei, 'set_default', { ...cap, action: 'promote', to_revision: 2, expected_generation: 0 }, '<dt>Action</dt><dd>Recommend</dd>', '<dt>Recommended now</dt><dd>None</dd>', 'Set for the first time', 'Assets approved along with it', '<dt>Review again on</dt><dd>Not set</dd>', 'Counterexample failure@1 is linked to it.')
    await look(mei, 'set_default', { ...cap, action: 'promote', to_revision: 2, expected_generation: 0, revalidate_at: '2027-06-01T00:00:00Z' }, '<dt>Review again on</dt><dd>1 Jun 2027, 08:00 (UTC+8, Singapore time)</dd>')
    await mei.approve(first.intent_id); await mei.call('set_default', {}, { intentId: first.intent_id })
    const publish = async (form: 'full' | 'compact') => {
      const input = { capability: 'subtitle-check@2', form, template: form === 'full' ? 'Check that both spans are valid. Then compare them. Touching is not overlapping.' : 'Check the spans.', env_ids: ['env-a'] }
      const missing = await mei.call('publish_delivery', { ...input, required_checks: [] }).then(() => [], (e: AppError) => (e.details?.['missing'] ?? assert.fail(e.message)) as string[])
      return (await mei.call('publish_delivery', { ...input, required_checks: missing })).delivery as string
    }
    await publish('full'); const delivery = await publish('compact')
    await go(ana, 'record_review', { ...opinion, target: `delivery:${delivery}`, baseline_rev: undefined }, '<li>p m r1 · claude_code 1.0 (reported by the client)</li>')
    await look(ana, 'record_review', { ...opinion, target: `delivery:${delivery}`, baseline_rev: undefined }, '<dt>Form</dt><dd>Compact</dd>')       // told once her own opinion is given
    await go(mei, 'set_default', { ...cap, action: 'promote', to_revision: 2, delivery, expected_generation: 1 }, `Now: None. After: ${delivery} (Compact)`)
    await look(mei, 'set_default', { ...cap, action: 'retire', expected_generation: 2 }, '<dd>Retire</dd>'); await look(mei, 'set_default', { ...cap, action: 'rollback', to_revision: 1, expected_generation: 2 }, 'Roll back to an older version', 'Confirming only pauses the recommendation. It does not roll back.')
    await go(mei, 'set_default', { ...cap, action: 'suspend', expected_generation: 2 }, 'Pause the recommendation'); await look(mei, 'set_default', { ...cap, action: 'suspend', expected_generation: 3 }, 'subtitle-check@2 (paused)')

    const two = { ...opinion, baseline_rev: undefined, env_id: undefined }, made = await go(lin, 'prepare_share', { ...inEnglish('skill'), title: 'Another check' })
    const { ref } = await mei.call('resolve_submission', { submission_id: made.submission_id, expected_version: 1, decision: 'accept', reason: 'Complete' })
    await go(ana, 'record_review', { ...two, target: `asset:${ref}` }, '<dt>Who can read the reasons</dt><dd>Maintainers, other reviewers and the author of this version. The author does not see your name.</dd>'); await look(mei, 'approve_version', { ref, reason: 'Reviewed' }, 'Approve an asset version', 'After approval, colleagues who may see it can find and read it. No recommendation changes.')
    await look(mei, 'approve_version', { ref: 'skill@1', reason: 'Look again', revalidate_at: '2027-06-01T00:00:00Z' }, 'Only the date of the next review changes.', '<dt>Date until now</dt><dd>Not set</dd>')
    await go(bo, 'record_review', { ...two, target: `asset:${ref}`, verdict: 'fail', cases: [{ id: 'c1', result: 'fail' }] })
    await w.join('cy', 'studio', ['member', 'maintainer']); await look(await at('cy'), 'adjudicate', { target: `asset:${ref}`, sample_digest: 'one', verdict: 'pass', reasons: 'The first is better founded.' }, 'Your ruling', 'Not specified. See each opinion', '<dd>Fail</dd>', 'The opinions of both sides are kept.', 'Cases with different results', '<dt>Criteria used</dt>', 'What each side found')
    await go(mei, 'mark_sample_leaked', { sample_digest: 'one', reason: 'Posted in a chat' }, 'Mark a review sample as leaked', '<dt>Independent reviews that stop counting</dt><dd>4</dd>', 'need a new review on a new sample', 'This cannot be undone.')

    await look(mei, 'create_connector', { ...GRANT, fields: [...FIELDS, 'rework_minutes'], projects: { status: 'org', 'a.b': 'title' }, purpose: 'change' }, '<dt>status</dt><dd>org</dd>', '<dt>a.b</dt><dd>title</dd>', '<dt>Purpose</dt><dd>change</dd>', '<li>Minutes of rework</li>', '<li>Chat content</li><li>Drafts</li><li>File paths</li><li>Member activity</li>')
    const c = await connect(w, mei, { purpose: 'Accepted deliveries' }), file = await mei.call('import_preview', { connector_id: c.id, format: 'csv', content: `${FIELDS.join()}\ni-1,story,d-1,1,1,accepted,r-1\ni-2,other,d-2,1,1,accepted,r-1\n` })
    await look(mei, 'import_commit', { import_id: file.import_id }, '<dt>Rows to import</dt><dd>1</dd>', '<dt>Rows of projects that are not approved</dt><dd>1</dd>')
    await look(mei, 'request_export', { scope: 'all' }, 'Everything that may be exported', '<dt>Skill</dt>', 'No data that can be calculated'); await look(mei, 'request_export', { scope: { kinds: ['knowledge', 'skill'], exclude: ['skill@1'] } }, '<dt>Knowledge</dt><dd>1</dd>', 'You chose to leave it out')
    // A question without a method: left, asked back with an addition, and answered.
    w.env.orgLearning = 'on'
    const asks = { task_kind: 'dubbing', text: 'Do we keep the text on screen?' }, everyone = '<dt>Who can see it</dt><dd>You and the maintainers and owners of this organization</dd>'
    await look(zhou, 'leave_question', { ...asks, audience: 'owners', about_ref: 'skill@1' }, '<dd>You and the owners of this organization</dd>', '<dt>About this version</dt>'); const { question_id } = await go(zhou, 'leave_question', asks, 'Leave a question for the maintainers or owners', '<dt>Question (exact text)</dt><dd>Do we keep the text on screen?</dd>', everyone, 'Your name is not shown', 'If you do not confirm, it is erased when the time above runs out.'), q = { question_id, version: 1 }
    await go(ana, 'handle_question', { ...q, action: 'ask', text: 'Which language?' }, 'Deal with a question of a member', '<dd>Ask the person for more</dd>', '<dt>What you wrote</dt><dd>Which language?</dd>', 'Whoever asked, and the maintainers and owners'); await go(zhou, 'leave_question', { question_id, text: 'Thai' }, '<dt>Your question so far</dt>', everyone)
    const like = await go(lin, 'leave_question', asks); await look(ana, 'handle_question', { ...q, version: 3, action: 'merge', with_question_id: like.question_id, text: 'The same' }, 'Dealt with together', 'does not learn that somebody else asked too'); await look(ana, 'handle_question', { ...q, version: 3, action: 'erase' }, '<dd>Erase the text</dd>', 'cannot be restored')
    for (const [outcome, said] of [['already_answered', 'There is a method: '], ['condition_corrected', 'The conditions were corrected: ']]) await look(ana, 'handle_question', { ...q, version: 3, action: 'answer', outcome, ref: 'skill@1' }, `<dt>Result</dt><dd>${said}`); await look(ana, 'handle_question', { ...q, version: 3, action: 'answer', outcome: 'condition_corrected' }, 'A correction has been proposed and is not approved yet.')
    for (const [outcome, said] of [['conflict', 'The evidence contradicts itself.'], ['no_conclusion', 'There is no method for this yet.']]) await look(ana, 'handle_question', { ...q, version: 3, action: 'answer', outcome, text: 'Two rules' }, said!)
    assert.deepEqual(allOps.filter((o) => o.confirm && !seen.has(o.name)).map((o) => o.name), [], 'an operation whose confirm page nobody has read in English'); assert.ok(seen.has('commit_share'))
  } finally { await s.close() }
})

test('what a person wrote stays as written, even where it equals a word or sentence of ours', () => {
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
    assert.ok(en.includes(`<dt>Visible during review to</dt><dd>You and ${alias}</dd>`), en); assert.ok(zh.includes(`<dt>审核期间可见</dt><dd>你和${alias}</dd>`), zh)
    assert.match(en, /<dt>Chosen readers<\/dt><dd><ul><li>org<\/li>/); assert.match(zh, /<dt>指定读者<\/dt><dd><ul><li>org<\/li>/)
  } finally { await s.close() }
})

test('an English time names its zone and is the same instant', () => {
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
const end = (t: Token[], i: number, comma = true): number => { for (let d = 0; i < t.length; i++) { const m = t[i]!; if (m.kind !== 'mark') continue; if ('{(['.includes(m.text)) d++; else if ('})]'.includes(m.text)) { if (d-- === 0) break } else if (comma && m.text === ',' && !d) break } return i }
const ROOT = new URL('../../', import.meta.url).pathname
interface Source { defs: Map<string, Token[]>; imports: Map<string, [file: string, name: string]> }
const sources = new Map<string, Source>()
/** The top-level definitions of a file, and where the names it imports come from. */
function source(file: string): Source {
  let s = sources.get(file); if (s) return s
  sources.set(file, s = { defs: new Map(), imports: new Map() })
  if (!file.endsWith('.ts')) return s
  const from = (path: string) => (path.startsWith('.') ? join(dirname(file), path) : path.replace(/^#(core|ops)\//, 'packages/domain/$1/').replace(/^#domain\//, 'packages/domain/').replace(/^#contracts\//, 'packages/contracts/'))
  for (const part of readFileSync(ROOT + file, 'utf8').split(/\n(?=\S)/)) {
    const imported = /^import (?:type )?\{([^}]*)\} from '([^']+)'/.exec(part), name = /^(?:export )?(?:async )?(?:const|let|function) (\w+)/.exec(part)?.[1]
    if (imported && /^[.#]/.test(imported[2]!)) for (const n of imported[1]!.split(',')) { const [a, b = a] = n.replace(/\btype /, '').trim().split(' as '); if (a) s.imports.set(b!, [from(imported[2]!), a]) }
    if (name) s.defs.set(name, [...(s.defs.get(name) ?? []), ...tokens(part)]); else if (!imported) s.defs.set(`line ${s.defs.size}`, tokens(part))
  }
  return s
}
/** Every Chinese text in a definition and in whatever it uses, apart from what it says when it refuses. */
function texts(file: string, name: string, found: Map<string, string>, seen = new Set<string>(), via = `${file} ${name}`): void {
  if (seen.has(`${file} ${name}`)) return; seen.add(`${file} ${name}`)
  const { defs, imports } = source(file), t = defs.get(name) ?? []
  for (let i = 0; i < t.length; i++) {
    const { kind, text } = t[i]!, next = t[i + 1]?.text
    if (['fail', 'AppError'].includes(text) && next === '(') { i = end(t, i + 2, false); continue }
    // An operation's handler answers the client; its title is checked separately.
    if (kind === 'word' && ['handler', 'title', 'description'].includes(text) && next === ':') { i = end(t, i + 2) - 1; continue }
    if (/\p{Script=Han}/u.test(text)) found.set(text, found.get(text) ?? via)
    if (kind !== 'word' || t[i - 1]?.text === '.' && t[i - 2]?.text !== '.' || next === ':' && t[i - 1]?.text !== '?') continue
    if (defs.has(text)) texts(file, text, found, seen, via); else if (imports.has(text)) texts(...imports.get(text)!, found, seen, via)
  }
}

test('every operation, and every Chinese text that a preview is built from, has an English one', () => {
  assert.deepEqual(allOps.filter((o) => (o.write || o.sensitive || o.confirm) && !TITLES[o.title]).map((o) => o.title), [])
  // Every definition that makes a preview, found by its name or by a `confirm` that it holds.
  const files = ['ops/identity', 'ops/assets', 'ops/capabilities', 'ops/evaluation', 'ops/exports', 'ops/business', 'ops/learning', 'ops/pilot', 'ops/usage', 'ops/questions', 'assets/rights', 'assets/share', 'assets/submissions', 'assets/conflicts', 'assets/find'].map((f) => `packages/domain/${f}.ts`)
  const found = new Map<string, string>(), roots: string[] = []
  for (const f of files) for (const [name, t] of source(f).defs) if (t.some((x, i) => (x.text === 'confirm' && t[i + 1]?.text === ':' && t[i + 2]?.kind === 'word') || (x.text === 'openConfirmation' && t[i + 1]?.text === '('))) { roots.push(name); texts(f, name, found) }
  assert.ok(roots.length >= allOps.filter((o) => o.confirm).length, roots.join())
  for (const sample of ['操作', '默认许可', '首次设置', '必要资料 {} 不可用。', '你、{}和维护人', '（已暂停）', '双方意见都会保留。', '客户端自报', '成员自动查找']) assert.ok(found.has(sample), `the reader no longer finds ${sample}`)
  // Said when an approval is refused or a lookup gets no answer, never shown in a preview.
  for (const refusal of ['它依赖的资料还没有批准，请先处理那些资料。', '还没有独立真人复验通过。', '独立复验还没有完成。还有人没有检查，所以这里不说明有没有结果。', ...Object.values(LOOKUP).map((x) => x.unanswered)]) assert.ok(found.delete(refusal), refusal)
  const done = (zh: string) => heading(zh, LABELS[zh] ?? zh) !== zh && !HAN.test(heading(zh, LABELS[zh] ?? zh)) || !HAN.test(say(zh)) || !HAN.test(say(`{}${zh}`).replace('{}', '')) || zh === '你没有权限查看标题'
  assert.deepEqual([...found].filter(([zh]) => !done(zh)).map(([zh, where]) => `${where}: ${zh}`), [])
  for (const zh of Object.values(LABELS)) assert.doesNotMatch(heading(zh, zh), HAN, zh)
  for (const table of [LEFT_OUT, RULES, NOTHING, ...Object.values(WORDS)]) for (const zh of Object.values(table)) assert.doesNotMatch(say(zh), HAN, zh)
})

test('every refusal that these pages can show has an English one', () => {
  const missing: string[] = []
  const read = (file: string, only?: string[]) => { for (const [name, t] of source(file).defs) if (!only || only.includes(name)) for (let i = 0; i < t.length; i++) if (['fail', 'AppError', 'HttpError', 'refuse'].includes(t[i]!.text) && t[i + 1]?.text === '(') for (let j = i; j < end(t, i + 2, false); j++) if (/\p{Script=Han}/u.test(t[j]!.text) && HAN.test(problem('INVALID', t[j]!.text))) missing.push(t[j]!.text) }
  for (const f of ['login', 'web', 'oauth', 'respond', 'app', 'pages/act', 'pages/confirm', 'pages/join', 'pages/people', 'pages/questions', 'pages/keeping']) read(`apps/service/${f}.ts`)
  read('packages/domain/connect.ts'); read('packages/domain/joining.ts'); read('packages/domain/ops/identity.ts', ['alreadyCreated', 'mayCreate', 'checkNewOrg', 'makeOrg', 'answerInvite', 'join', 'ownConnection', 'endConnection', 'stopLookup'])
  // The pages under /do run these operations themselves, so every refusal of theirs can be shown.
  for (const f of ['act', 'keeping', 'assets/checks', 'assets/rights', 'capabilities/approve', 'capabilities/defaults', 'capabilities/standard', 'capabilities/text', 'core/stop']) read(`packages/domain/${f}.ts`)
  read('packages/domain/ops/exports.ts'); read('packages/domain/ops/questions.ts'); read('packages/domain/ops/learning.ts', ['lockIssue', 'recordFollowUp'])
  read('packages/domain/capabilities/reviews.ts', ['requireEnv', 'checkReasons', 'moved', 'requireRubric', 'assess', 'saveReview']); read('packages/domain/core/execute.ts', ['admit', 'stillMember', 'authorize', 'stillAllowed', 'consumeConfirmation', 'refuseNewLearning', 'execute'])
  read('packages/domain/assets/submissions.ts', ['resolve', 'decides', 'accept', 'audience', 'load']); read('packages/domain/assets/share.ts', ['passOn', 'readiness', 'admissible', 'commit']) /* the confirm page runs them */; read('packages/domain/assets/common.ts'); read('packages/domain/capabilities/graph.ts', ['requireMaintainer', 'parseNode', 'addLink'])
  read('packages/domain/ops/identity.ts', ['inviteMember', 'notAlreadyIn', 'revokeInvite', 'setMemberPermissions', 'onlyLess', 'lockMembersAsOwner', 'keepAnOwner'])
  read('packages/domain/core/trusted.ts'); read('packages/domain/core/errors.ts'); read('packages/domain/downloads.ts'); read('packages/domain/receipts.ts', ['revealConnectorSecret', 'signingKey'])
  assert.deepEqual(missing, [])
  assert.doesNotMatch(problem('UNAVAILABLE', /OWNERS_ONLY = '([^']+)'/.exec(readFileSync(`${ROOT}packages/domain/core/execute.ts`, 'utf8'))![1]!), HAN)
})
