/** One agreement that a yes in the conversation is enough: given on a page, for four things at once, and never more than what the person was told when they gave it. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { changeConnection } from '#domain/connect.ts'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { migrate } from '../../scripts/migrate.ts'
import { rejects } from '../harness.ts'
import { ROOT } from '../source.ts'
import { share, world } from './assets-fixtures.ts'
import { main, press } from './every-page.kit.ts'

type Row = Record<string, any>
const w = await world({ useFirst: true }), s = await startTestService(w); after(() => s.close())
await w.sql(`UPDATE orgs SET auto_suggest=true, ask_colleagues=true WHERE id='studio'`)
const plain = (p: Page): string => main(p).replace(/<[^>]+>/g, '').replace(/&#34;/g, '"')
const STAMPS = ['chat_yes_at', 'chat_steps_at', 'chat_asks_at', 'chat_rules_at'] as const, NONE = [false, false, false, false], ALL = [true, true, true, true]
const held = async (id: string): Promise<boolean[]> => { const [c] = await w.sql('SELECT * FROM connections WHERE id=$1', [id]); return STAMPS.map((k) => !!c![k]) }
const ledger = async (id: string): Promise<string[]> => (await w.sql(`SELECT action FROM audit_log WHERE object_ref=$1 ORDER BY id`, [`connection:${id}`])).map((r: Row) => r['action'])
const COVERS = /留下方法、向同事提问、答复同事、更新你负责的价格和规定，都先给你看内容，你说“好”才生效，说错了可以改回去。(?:<br>)?合同、邀请成员、权限、导出和删除，仍然在网页上确认。/

const REDIRECT = 'http://127.0.0.1:33418/callback'
const signed = async (user: string): Promise<Browser> => { const b = new Browser(s.origin); await b.signedIn(await b.open('/login'), user); return b }
/** One client that asks to be connected, and what comes of an answer. The same `id` is the same installation. */
async function asks(b: Browser, user: string, id: string, scope = 'a2a') {
  const verifier = randomBytes(32).toString('base64url'), page = await b.signedIn(await b.open(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: REDIRECT, response_type: 'code', scope, state: 'st', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`), user)
  const answer = async (fields: Record<string, string>): Promise<{ id: string; collect: () => Promise<string> }> => {
    const done = await b.submit(page, { decision: 'approve', ...fields }), code = new URL(done.url).searchParams.get('code'); assert.ok(code, done.text)
    return { id: (await w.sql(`SELECT id FROM connections WHERE user_id=$1 ORDER BY created_at DESC, id DESC`, [`user_${user}`])).map((r: Row) => r['id']).find((x: string) => !known.has(x) && known.add(x))!, collect: async () => (await s.token({ grant_type: 'authorization_code', client_id: id, code, redirect_uri: REDIRECT, code_verifier: verifier, resource: s.config.mcpResource })).body['access_token'] as string }
  }
  return { page, answer }
}
const known = new Set<string>((await w.sql('SELECT id FROM connections')).map((r: Row) => r['id']))
const box = (p: Page): string => /<label class="[^"]*"><input type="checkbox" name="chat"[\s\S]*?<\/label>/.exec(main(p))?.[0] ?? assert.fail('no box')

test('the page that connects asks once, with a box that is ticked and says what it covers and what it does not', async () => {
  const b = await signed('lin'), { page } = await asks(b, 'lin', await s.register('Some Agent', REDIRECT))
  assert.equal([...main(page).matchAll(/type="checkbox"/g)].length, 1); const it = box(page)
  assert.match(it, /name="chat" value="yes" checked/); assert.match(it, /小事在对话里说“好”就行/); assert.match(it, COVERS)
  // Where no organization is chosen there is nothing to agree to, so it goes out of sight with the question about looking things up.
  assert.match(it, /^<label class="option lookup">/); assert.ok(main(page).indexOf(it) < main(page).indexOf('value="lookup"'), 'above both buttons')
  // What both send and do not send is said in one line each; that either can be switched off, once below them and above the buttons.
  const below = main(page).slice(main(page).indexOf(it) + it.length, main(page).indexOf('value="lookup"')); assert.match(below, /只发送工作类别等几项简短信息，不发送对话、文件和代码。[\s\S]*<details>[\s\S]*会发送：[\s\S]*不会发送：[\s\S]*<\/details>\s*<p>两样都可以随时在“我的连接”关闭。<\/p>/); assert.equal(below.split('随时').length, 2)
  // What stands under “What it can do” stays true for somebody who leaves the tick.
  assert.doesNotMatch(main(page), /只有你在安全页面点确认后才会执行/); assert.match(main(page), /只有你同意后才会执行：在安全页面点确认；小事如果你在下面同意，也可以在对话里说“好”/)
  await b.open('/language/en'); const en = box((await asks(b, 'lin', await s.register('Some Agent', REDIRECT))).page); assert.match(en, /My yes in the chat is enough for small things/); assert.match(en, /Contracts, invitations, rights, exports and deletion stay on a page/)
})

test('where whole tables can be kept, the agreement says so in one sentence and the ledger notes that it did', async () => {
  const MORE = /说错了可以改回去。<br>大家共用的表格和长文，你说留就留下，说清楚要改什么就马上替大家改好，写上你的名字，能退回去。<br>合同、邀请成员、权限、导出和彻底删除，仍然在网页上确认。/, noted = async (id: string) => (await w.sql(`SELECT detail FROM audit_log WHERE object_ref=$1 AND action='connection.chat_on' ORDER BY id DESC LIMIT 1`, [`connection:${id}`]))[0]!['detail']?.documents
  const b = await signed('zhou'), before = await asks(b, 'zhou', await s.register('Some Agent', REDIRECT)); assert.doesNotMatch(box(before.page), /大家共用的表格/); assert.equal(await noted((await before.answer({ choice: 'org:studio', chat: 'yes' })).id), undefined)
  w.env.keepDocuments = true
  try { const now = await asks(b, 'zhou', await s.register('Some Agent', REDIRECT)); assert.match(box(now.page), MORE); assert.equal(await noted((await now.answer({ choice: 'org:studio', chat: 'yes' })).id), true) } finally { delete w.env.keepDocuments }
})

test('both ways to connect give the whole agreement with the tick and nothing without it, and nothing where no organization is chosen', async () => {
  const b = await signed('lin'), id = await s.register('Some Agent', REDIRECT)
  for (const decision of ['approve', 'lookup']) {
    const on = await (await asks(b, 'lin', id)).answer({ choice: 'org:studio', decision, chat: 'yes' }); assert.deepEqual(await held(on.id), ALL, decision); assert.deepEqual((await ledger(on.id)).filter((a) => /chat/.test(a)), ['connection.chat_on'], 'one line for one agreement')
    const off = await (await asks(b, 'lin', id)).answer({ choice: 'org:studio', decision }); assert.deepEqual(await held(off.id), NONE, decision); assert.deepEqual((await ledger(off.id)).filter((a) => /chat/.test(a)), [])
  }
  const none = await (await asks(b, 'lin', id)).answer({ choice: 'none', chat: 'yes' }); assert.deepEqual(await held(none.id), NONE); assert.deepEqual(await ledger(none.id), [])
  await rejects(changeConnection(w.env, 'user_lin', none.id, 'agree_on'), 'NOT_FOUND'); assert.deepEqual(await held(none.id), NONE, 'nor afterwards')
  // It widens nothing else: the same scope as without it.
  const scopes = await w.sql(`SELECT DISTINCT scopes FROM connections WHERE user_id='user_lin' AND client_id=$1`, [id]); assert.deepEqual(scopes, [{ scopes: ['a2a'] }])
})

test('the same client again: the box is ticked as before, and what is sent now counts, also for the connection that is still there', async () => {
  const b = await signed('zhou'), id = await s.register('Some Agent', REDIRECT), one = await (await asks(b, 'zhou', id)).answer({ choice: 'org:studio', chat: 'yes' }); await one.collect()
  const other = await (await asks(b, 'zhou', await s.register('Some Agent', REDIRECT))).answer({ choice: 'org:studio', chat: 'yes' }); await other.collect()
  const again = await asks(b, 'zhou', id); assert.match(box(again.page), / checked/); const two = await again.answer({ choice: 'org:studio' })
  // They said no for this client just now. Whether or not it fetches this sign-in, the earlier yes does not go on.
  assert.deepEqual([await held(one.id), await held(two.id), await held(other.id)], [NONE, NONE, ALL], 'another client keeps its own'); assert.deepEqual((await ledger(one.id)).filter((a) => /chat/.test(a)), ['connection.chat_on', 'connection.chat_off'])
  const third = await asks(b, 'zhou', id); assert.match(box(third.page), / checked/, 'asked anew each time'); assert.deepEqual(await held((await third.answer({ choice: 'org:studio', chat: 'yes' })).id), ALL)
})

/** One client that connects twice: the first time with the tick, then without it. lin is in studio and guild. */
async function twice(first: string, then: string) {
  const b = await signed('lin'), id = await s.register('Claude Code', REDIRECT), both = 'a2a a2a:session', one = await (await asks(b, 'lin', id, both)).answer({ choice: first, chat: 'yes' }), token = await one.collect(); assert.deepEqual(await held(one.id), ALL)
  const two = await (await asks(b, 'lin', id, both)).answer({ choice: then }); await two.collect(); return { one: one.id, two: two.id, token }
}
test('without the tick an earlier connection that chooses its organization per session stops taking a yes too', async () => {
  const c = await twice('session', 'org:studio'); assert.deepEqual([await held(c.one), await held(c.two)], [NONE, NONE]); assert.equal((await ledger(c.one)).filter((a) => a === 'connection.chat_off').length, 2, 'noted in each organization it can act in')
  // The client may still hold what it got for that one, so what matters is that a yes it passes on no longer counts.
  assert.equal((await s.http(c.token, 'whoami')).status, 200); const old = await w.session('lin', 'claude_code', 'studio', { principal: { userId: 'user_lin', connectionId: c.one } } as any)
  const p = await old.call('prepare_share', share('skill', { title: '片头节奏', export_allowed: false, details: { ...share('skill')['details'] as object, goal: '做好片头' }, origin: undefined })); assert.equal(p.status, 'confirmation_required')
  await rejects(old.call('commit_share', { intent_id: p.intent_id, digest: p.digest, person_said_yes: true }), 'CONFIRMATION_REQUIRED')
})
test('and the other way round: a session connection without the tick ends the yes of every earlier one, since it can choose each of their organizations', async () => {
  for (const org of ['studio', 'guild']) { const c = await twice(`org:${org}`, 'session'); assert.deepEqual([await held(c.one), await held(c.two)], [NONE, NONE], org); assert.deepEqual((await ledger(c.one)).filter((a) => /chat/.test(a)), ['connection.chat_on', 'connection.chat_off']) }
})
test('what this client has in another organization stays, and so does everything where no organization is chosen and nothing was asked', async () => {
  for (const [first, then] of [['org:guild', 'org:studio'], ['org:studio', 'none'], ['session', 'none']] as const) { const b = await signed('lin'), id = await s.register('Claude Code', REDIRECT), one = await (await asks(b, 'lin', id, 'a2a a2a:session')).answer({ choice: first, chat: 'yes' }); await (await asks(b, 'lin', id, 'a2a a2a:session')).answer({ choice: then }); assert.deepEqual(await held(one.id), ALL, `${first}, ${then}`) }
})

test('connecting without automatic lookup ends it in every earlier connection of this client that can act there, and nowhere else', async () => {
  const both = 'a2a a2a:session', looks = async (id: string): Promise<boolean> => !!(await w.sql('SELECT auto_lookup_at FROM connections WHERE id=$1', [id]))[0]!['auto_lookup_at']
  for (const [first, then, still] of [['session', 'org:studio', false], ['org:studio', 'session', false], ['org:studio', 'org:studio', false], ['org:guild', 'org:studio', true], ['session', 'none', true]] as const) {
    const b = await signed('lin'), id = await s.register('Claude Code', REDIRECT), one = await (await asks(b, 'lin', id, both)).answer({ choice: first, decision: 'lookup' }); assert.equal(await looks(one.id), true)
    const two = await (await asks(b, 'lin', id, both)).answer({ choice: then }); assert.deepEqual([await looks(one.id), await looks(two.id)], [still, false], `${first}, ${then}`)
  }
})

test('a choice that could not be carried out comes back with the box as it was left', async () => {
  const b = await signed('lin'), { page } = await asks(b, 'lin', await s.register('Some Agent', REDIRECT))
  assert.doesNotMatch(box(await b.submit(page, { decision: 'approve' })), / checked/); assert.match(box(await b.submit(page, { decision: 'approve', chat: 'yes' })), / checked/)
})

test('My connections has one line and one switch for it, and says truthfully what somebody agreed to before', async () => {
  const mei = await w.connect('mei', 'other', { singleOrg: 'studio' }), id = mei.principal.connectionId, b = await signed('mei'), at = async (): Promise<Page> => b.open('/connections')
  const change = async (change: string): Promise<Page> => { const page = await at(), csrf = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!; return b.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf, connection: id, change }) }) }
  const offers = (p: Page): string[] => [...main(p).matchAll(/name="change" value="((?:agree|chat|replies|asks)_\w+)"/g)].map((m) => m[1]!)
  let page = await at(); assert.deepEqual(offers(page), ['agree_on']); assert.match(plain(page), /小事在网页上确认/); assert.match(plain(page), COVERS, 'said before the press')
  // Three that were agreed to one by one, when the page still said that prices and rules are confirmed on a page.
  await w.sql(`UPDATE connections SET chat_yes_at='2026-12-01T02:00:00Z', chat_asks_at='2026-12-02T02:00:00Z' WHERE id=$1`, [id])
  page = await at(); assert.match(plain(page), /一部分在对话里说“好”就行：留下普通方法问同事、答复同事的请求其他的在网页上确认。/); assert.deepEqual(offers(page), ['agree_on', 'agree_off'], 'it can be completed, and taken back without agreeing to more first')
  await w.sql(`UPDATE connections SET chat_steps_at='2026-12-03T02:00:00Z' WHERE id=$1`, [id]); page = await at(); assert.match(plain(page), /一部分在对话里说“好”就行/); assert.deepEqual(await held(id), [true, true, true, false], 'looking at it widens nothing')
  page = await change('agree_on'); assert.deepEqual(await held(id), ALL); assert.deepEqual(offers(page), ['agree_off']); assert.match(plain(page), /小事在对话里说“好”就行，2026年12月24日同意/); assert.doesNotMatch(plain(page), /一部分/)
  assert.match(plain(page), COVERS, 'what was agreed can be read where it is switched off'); assert.doesNotMatch(plain(page), /同意以后：/)
  const [c] = await w.sql('SELECT * FROM connections WHERE id=$1', [id]); assert.equal(c['chat_yes_at'].toISOString(), '2026-12-01T02:00:00.000Z', 'what they had already counts from then')
  page = await change('agree_off'); assert.deepEqual(await held(id), NONE); assert.deepEqual(offers(page), ['agree_on']); assert.deepEqual((await ledger(id)).slice(-2), ['connection.chat_on', 'connection.chat_off'])
  await rejects(changeConnection(w.env, 'user_lin', id, 'agree_on'), 'NOT_FOUND'); await rejects(changeConnection(w.env, 'user_lin', id, 'agree_off'), 'NOT_FOUND'); assert.deepEqual(await held(id), NONE, 'nobody agrees for somebody else')
})

test('a page that was open before the change still means only what it said', async () => {
  const mei = await w.connect('mei', 'other', { singleOrg: 'studio' }), id = mei.principal.connectionId, go = (change: 'agree_on' | 'chat_on' | 'chat_off' | 'replies_on' | 'replies_off' | 'asks_on' | 'asks_off') => changeConnection(w.env, 'user_mei', id, change)
  await go('chat_on'); assert.deepEqual(await held(id), [true, false, false, false]); await go('replies_on'); assert.deepEqual(await held(id), [true, true, false, false]); await go('asks_on'); assert.deepEqual(await held(id), [true, true, true, false], 'nobody told them about prices and rules')
  await go('replies_off'); assert.deepEqual(await held(id), [true, false, true, false]); await go('agree_on'); await go('asks_off'); assert.deepEqual(await held(id), [true, true, false, true]); await go('chat_off'); assert.deepEqual(await held(id), [false, true, false, true])
  assert.deepEqual(await ledger(id), ['connection.chat_yes_on', 'connection.chat_replies_on', 'connection.chat_asks_on', 'connection.chat_replies_off', 'connection.chat_on', 'connection.chat_asks_off', 'connection.chat_yes_off'])
})

test('after a press that it would have saved, one offer with one text, until the whole agreement is there', async () => {
  const lin = await w.connect('lin', 'other', { singleOrg: 'studio' }), id = lin.principal.connectionId, b = await signed('lin')
  const piece = (title: string) => share('skill', { title, export_allowed: false, details: { ...share('skill')['details'], goal: `做好 ${title}` }, origin: undefined })
  const approve = async (url: string): Promise<Page> => b.submit(await b.open(new URL(url).pathname), { decision: 'approve' }), keeps = async (title: string) => approve((await lin.call('prepare_share', piece(title))).confirm_url)
  const offer = (p: Page): string => /<h2>以后小事在对话里说“好”就行？<\/h2>[\s\S]*?<\/form>/.exec(main(p))?.[0] ?? '', text = (x: string) => x.replace(/<input[^>]*>/g, '').replace(/<[^>]+>/g, '')
  const first = offer(await keeps('片头节奏')); assert.match(text(first), COVERS); assert.match(first, /name="change" value="agree_on"/); assert.match(first, new RegExp(`name="connection" value="${id}"`))
  const asked = offer(await approve((await lin.call('ask_colleague', { to: 'zhou', text: '你能周五借出三脚架吗？' })).confirm_url)); assert.equal(text(asked), text(first), 'the same words after asking a colleague')
  const q = await w.connect('zhou', 'other', { singleOrg: 'studio' }), [r] = await w.sql(`SELECT request_id, version FROM requests ORDER BY created_at DESC LIMIT 1`), z = await signed('zhou'), ready = await z.open(new URL((await q.call('send_reply', { to: 'request', id: r['request_id'], version: r['version'], outcome: 'agreed' })).confirm_url).pathname)
  const done = await press(z, ready, 'yes'); assert.equal(text(offer(done)), text(first), 'and after an answer')
  // Three of the four, from before: what they press for a price still has a page, so it is offered.
  await w.sql(`UPDATE connections SET chat_yes_at=now(), chat_steps_at=now(), chat_asks_at=now() WHERE id=$1`, [id]); const p = await lin.call('prepare_share', piece('片尾节奏')); assert.equal(p.status, 'yes_in_chat'); const page = await approve(p.page_url); assert.equal(text(offer(page)), text(first))
  const yes = await b.submit(page, { change: 'agree_on' }); assert.match(yes.text, /以后在对话里说“好”就行/); assert.deepEqual(await held(id), ALL)
  const last = await lin.call('prepare_share', piece('片中节奏')); assert.equal(offer(await approve(last.page_url)), '', 'nothing left to ask')
})

test('a press that kept or changed a table says so, and is offered the same', async () => {
  const mei = await w.connect('mei', 'other', { singleOrg: 'studio' }), b = await signed('mei'), approve = async (url: string): Promise<Page> => b.submit(await b.open(new URL(url).pathname), { decision: 'approve' }); w.env.keepDocuments = true
  try {
    const p = await mei.call('keep_document', { title: '包装价格', about: '报价', task_kinds: ['price_quote'], text: '品名,单价\n纸箱,6\n', rows: 1, person_said_yes: true }), kept = await approve(p.confirm_url); assert.match(kept.text, /<h1[^>]*>已经留下，同事现在就能用/); assert.match(main(kept), /以后小事在对话里说“好”就行/)
    const ref = (await w.sql(`SELECT asset_id FROM asset_texts`))[0]!['asset_id'] + '@1', q = await mei.call('keep_document', { ref, edits: [{ old: '纸箱,6', new: '纸箱,7' }], person_said_yes: true }), changed = await approve(q.confirm_url); assert.match(changed.text, /<h1[^>]*>已经改好/); assert.match(main(changed), /以后小事在对话里说“好”就行/)
    assert.match((await b.open(new URL(q.confirm_url).pathname)).text, /<h1[^>]*>已经处理好了/)
  } finally { delete w.env.keepDocuments }
})

test('only a page gives it: no operation writes it, and stopping automatic lookup leaves it as it is', async () => {
  // Everywhere else these columns are only read: to know the caller, and for the list of a person's connections.
  const named = globSync('packages/domain/**/*.ts', { cwd: ROOT }).filter((f) => /chat_(?:yes|steps|asks|rules)_at/.test(readFileSync(ROOT + f, 'utf8'))).sort(), lines = named.filter((f) => f !== 'packages/domain/connect.ts').flatMap((f) => readFileSync(ROOT + f, 'utf8').split('\n').filter((l) => /chat_(?:yes|steps|asks|rules)_at/.test(l)))
  assert.deepEqual(named, ['packages/domain/connect.ts', 'packages/domain/core/execute.ts', 'packages/domain/ops/identity.ts']); for (const l of lines) assert.doesNotMatch(l, /UPDATE|INSERT/)
  for (const f of globSync('packages/domain/{ops,assets}/*.ts', { cwd: ROOT })) assert.doesNotMatch(readFileSync(ROOT + f, 'utf8'), /from '[^']*\/connect\.ts'/, f)
  const lin = await w.connect('lin', 'other', { singleOrg: 'studio', autoLookup: true }), id = lin.principal.connectionId; await changeConnection(w.env, 'user_lin', id, 'agree_on')
  await lin.call('stop_automatic_lookup', {}); assert.deepEqual(await held(id), ALL); await changeConnection(w.env, 'user_lin', id, 'off'); assert.deepEqual(await held(id), ALL)
  await changeConnection(w.env, 'user_lin', id, 'disconnect'); await rejects(lin.call('whoami'), 'UNAUTHENTICATED')
})

test('060 gives nobody the new part, keeps what people agreed to before, and comes off again without touching that', async () => {
  const x = await world(), c = (await x.connect('mei')).principal.connectionId; await x.sql(`UPDATE connections SET chat_yes_at='2026-12-01Z', chat_steps_at='2026-12-02Z' WHERE id=$1`, [c])
  const now = async () => (await x.sql(`SELECT to_jsonb(c)-'chat_rules_at' AS c FROM connections c WHERE id=$1`, [c]))[0], before = await now(), later = (await x.sql('SELECT name FROM schema_migrations')).filter((r: Row) => r['name'] >= '060').length
  await migrate(x.url, 'down', later); assert.deepEqual(await now(), before); await migrate(x.url, 'up'); assert.deepEqual(await now(), before); assert.deepEqual(await x.sql('SELECT DISTINCT chat_rules_at FROM connections'), [{ chat_rules_at: null }])
})
