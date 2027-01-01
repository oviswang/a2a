/** The page behind an invitation, connecting the same client again, and the made-up example for an organization that has nothing yet. All people and content are invented. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Browser, startTestService, type Page } from '#service/testing.ts'
import { AGENTS } from '#service/pages/join.ts'
import { safeNext } from '#service/login.ts'
import { control } from '../../scripts/service-control.ts'
import { world } from '../harness.ts'
import { accept, complete, share, submit } from './assets-fixtures.ts'

const w = await world(), s = await startTestService(w)
after(() => s.close())
const mei = await w.session('mei', 'claude_code', 'studio')
await w.sql(`UPDATE orgs SET auto_suggest=true, name='Demo studio' WHERE id='studio'`)
const invite = async (user: string, more = {}): Promise<{ id: string; text: { zh: string; en: string } }> => { await w.person(user); const i = await mei.confirmed('invite_member', { email: `${user}@demo.invalid`, ...more }); return { id: i.invitation_id, text: i.invitation_text } }
const signed = async (user: string): Promise<Browser> => { await w.person(user); const b = new Browser(s.origin); await b.signedIn(await b.open('/login'), user); return b }
const main = (p: Page): string => /<main>([\s\S]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
const csrf = (p: Page): string => /name="csrf" value="([^"]+)"/.exec(p.text)?.[1] ?? assert.fail(main(p))
const press = (b: Browser, page: Page, answer: 'join' | 'decline') => b.open(page.url, { method: 'POST', body: new URLSearchParams({ csrf: csrf(page), answer }) })
const at = (id: string) => `/do/join/${id}`
/** Whatever differs from one visit to the next, whoever it is about. */
const alike = (p: Page) => p.text.replace(/req_[0-9a-f]+/g, '').replace(/inv_\w+/g, '').replace(/name="csrf" value="[^"]*"/g, '')
const about = async (user: string) => (await w.sql(`SELECT (SELECT count(*)::int FROM memberships WHERE user_id=$1 AND status='active') AS memberships, (SELECT count(*)::int FROM connections WHERE user_id=$1) AS connections, (SELECT count(*)::int FROM lookup_agreements WHERE user_id=$1) AS agreements`, [`user_${user}`]))[0]

const REDIRECT = 'http://127.0.0.1:33418/callback'
/** One client that asks to be connected. The same `id` is the same installation. */
async function asks(b: Browser, user: string, id: string, scope = 'a2a', redirect = REDIRECT) {
  const verifier = randomBytes(32).toString('base64url')
  const page = await b.signedIn(await b.open(`${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: 'code', scope, state: 'st', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`), user)
  assert.equal(page.status, 200, page.text)
  const answer = (fields: Record<string, string>) => b.submit(page, { decision: 'approve', ...fields })
  const token = async (choice: string, more: Record<string, string> = {}): Promise<string> => {
    const code = new URL((await answer({ choice, ...more })).url).searchParams.get('code'); assert.ok(code)
    return (await s.token({ grant_type: 'authorization_code', client_id: id, code, redirect_uri: redirect, code_verifier: verifier, resource: s.config.mcpResource })).body['access_token'] as string
  }
  return { page, answer, token }
}
const open = (user: string) => w.sql(`SELECT id, bound_org, mode, auto_lookup_at IS NOT NULL AS lookup FROM connections WHERE user_id=$1 AND status='active' ORDER BY created_at, id`, [`user_${user}`])
const works = async (token: string) => (await s.http(token, 'whoami')).status === 200

// ── The page behind an invitation ───────────────────────────────────────────────────────────

test('the text to pass on leads to this one invitation', async () => {
  const { id, text } = await invite('ada')
  assert.match(text.zh, /^mei 邀请你加入 A2A\.FUN 上的「Demo studio」。请用 ada@demo\.invalid 登录，.+前有效。打开链接查看并加入：/); assert.match(text.en, /^mei invited you to join "Demo studio" on A2A\.FUN\. Sign in with ada@demo\.invalid\. Valid until .+ \(UTC\+8\)\. Open the link to see it and join: /)
  for (const x of [text.zh, text.en]) assert.ok(x.split('\n')[0]!.endsWith(`https://a2a.test/do/join/${id}`), x)
})

test('one tap joins, connects nothing and switches nothing on; further taps change nothing', async () => {
  const { id } = await invite('ben', { permissions: ['maintainer'] }), b = await signed('ben'), page = await b.open(at(id)), text = main(page)
  assert.equal(page.status, 200)
  for (const x of ['Demo studio', '<dd>mei</dd>', '<dd>mei@demo.invalid</dd>', '<dd>成员、维护人</dd>', '2026年12月27日 16:00（北京时间）', '加入后，你可以使用这个组织的方法。你的对话、你没有选中的文件和私人内容不会交给组织。']) assert.ok(text.includes(x), `${x}: ${text}`)
  assert.deepEqual(await about('ben'), { memberships: 0, connections: 0, agreements: 0 }, 'looking joins nobody')
  const answers = await Promise.all([press(b, page, 'join'), press(b, page, 'join'), press(b, page, 'join')])
  for (const p of answers) { assert.equal(p.status, 200, main(p)); assert.match(main(p), /你已加入「Demo studio」。还差一步：让你平时用的智能体连接一次。/) }
  assert.deepEqual(await about('ben'), { memberships: 1, connections: 0, agreements: 0 })
  assert.deepEqual(await w.sql(`SELECT connection_id, detail FROM audit_log WHERE actor='user_ben' AND action='accept_invite'`), [{ connection_id: '', detail: { permissions: ['member', 'maintainer'] } }])
  const again = await b.open(at(id)); assert.match(main(again), /你已加入「Demo studio」/); assert.doesNotMatch(main(again), /name="answer"/)
  for (const a of AGENTS) assert.ok(main(again).includes(`href="https://a2a.fun/join?lang=zh-CN#way-${a.id}"`), a.id)
  // A tap on a page that was still open says the same and is no error.
  const late = await press(b, page, 'join'); assert.equal(late.status, 200); assert.match(main(late), /你已加入/)
})

test('the agents to choose from are those of the join page', () => {
  const site = JSON.parse(readFileSync(new URL('../../site/agents.json', import.meta.url), 'utf8')) as { front: string[]; agents: { id: string; name: string }[] }
  assert.deepEqual(AGENTS.filter((a) => a.id !== 'other'), site.front.map((id) => ({ id, name: site.agents.find((a) => a.id === id)!.name.replace(/ CLI$/, '') })))
})

test('once connected, the same link says with which client, how to ask, and where automatic lookup is switched on', async () => {
  const { id } = await invite('cas'), b = await signed('cas'); await press(b, await b.open(at(id)), 'join')
  const client = await s.register('Codex', REDIRECT); await (await asks(b, 'cas', client)).token('org:studio')
  const page = main(await b.open(at(id))); assert.match(page, /你已连接「Demo studio」，用的是 Codex。智能体只在你要求时查找，比如说：“看看组织里有没有适合这项工作的方法”。 <a href="\/connections">让它在工作时自己查找<\/a>/); assert.doesNotMatch(page, /还差一步|a2a\.fun\/(en\/)?join#/)
  await b.open('/language/en?next=/do'); assert.match(main(await b.open(at(id))), /You are connected to &#34;Demo studio&#34; with Codex\. Your agent looks only when you ask/)
  // Agreed and allowed, there is nothing to do.
  await w.sql(`UPDATE connections SET auto_lookup_at=$1 WHERE user_id='user_cas'`, [w.clock]); await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`); assert.match(main(await b.open(at(id))), /with Codex\. Just work as usual\./)
})

test('a client that uses another organization, none, or one for each session is told apart', async () => {
  const b = await signed('dov'); await w.join('dov', 'guild'); await (await asks(b, 'dov', await s.register('Cursor', REDIRECT))).token('org:guild')
  const { id } = await invite('dov'), page = await press(b, await b.open(at(id)), 'join'), guild = (await w.sql(`SELECT name FROM orgs WHERE id='guild'`))[0].name
  assert.match(main(page), /让 Cursor 改用「Demo studio」[^]*在 Cursor 里断开 A2A\.FUN，再连接。[^]*选「Demo studio」，再点“连接，并自动查找方法（推荐）”。[^]*在 Cursor 里新开一个对话/)
  await (await asks(b, 'dov', await s.register('Kimi', REDIRECT))).token('none'); assert.match(main(await b.open(at(id))), /让 Cursor 改用「Demo studio」/)
  // Of several, none is said to be the one in their hand. Of Claude we know where its connectors are.
  await (await asks(b, 'dov', await s.register('Claude', REDIRECT))).token('org:guild'); const two = main(await b.open(at(id)))
  assert.match(two, /<h2>你平时用哪一个？<\/h2>[^]*<summary><strong>Cursor<[^]*<summary><strong>Claude<[^]*先断开，再连接[^]*href="https:\/\/claude\.ai\/customize\/connectors"/); assert.doesNotMatch(two, /Kimi|让 Cursor 改用/)
  const c = await signed('eli'); await w.join('eli', 'guild'); await (await asks(c, 'eli', await s.register('A2A Companion (Codex)', REDIRECT), 'a2a a2a:session')).token('session')
  const other = await invite('eli'); assert.match(main(await press(c, await c.open(at(other.id)), 'join')), /在 A2A Companion \(Codex\) 里，每次会话都由你选择组织。新开会话时选「Demo studio」就可以。/)
})

test('signed out, somebody else, nobody\'s and nonsense: nothing is told, not even that the invitation exists', async () => {
  const { id } = await invite('fio'), out = new Browser(s.origin), real = await out.open(at(id)), none = await out.open(at('inv_000000000000000000000000'))
  assert.equal(real.status, 200); assert.match(main(real), /有人邀请你加入 A2A\.FUN 上的一个组织。请用收到邀请的邮箱登录，查看是谁邀请了你。/); assert.ok(main(real).includes(`href="/login?next=${encodeURIComponent(at(id))}"`))
  assert.equal(alike(real), alike(none)); assert.doesNotMatch(real.text, /Demo studio|mei/)
  const gil = await signed('gil'), theirs = await gil.open(at(id)), missing = await gil.open(at('inv_000000000000000000000000'))
  assert.equal(theirs.status, 404); assert.match(main(theirs), /没有发给 gil@demo\.invalid 的这份邀请。它可能发给了你的另一个邮箱。/); assert.match(main(theirs), /换一个账号/); assert.equal(alike(theirs), alike(missing)); assert.doesNotMatch(theirs.text, /Demo studio|mei/)
  const pressed = await gil.open(at(id), { method: 'POST', body: new URLSearchParams({ csrf: csrf(theirs), answer: 'join' }) }), nothing = await gil.open(at('inv_000000000000000000000000'), { method: 'POST', body: new URLSearchParams({ csrf: csrf(theirs), answer: 'join' }) })
  assert.equal(pressed.status, 404); assert.equal(alike(pressed), alike(nothing)); assert.deepEqual(await about('gil'), { memberships: 0, connections: 0, agreements: 0 })
  assert.equal((await gil.open(at(id), { method: 'POST', body: new URLSearchParams({ csrf: 'x', answer: 'join' }) })).status, 403)
  assert.equal((await gil.open(at(id), { method: 'POST', headers: { origin: 'https://evil.example' }, body: new URLSearchParams({ csrf: csrf(theirs), answer: 'join' }) })).status, 403)
  // Signing in leads back to this page and nowhere else.
  assert.equal(safeNext(at(id)), at(id)); for (const x of ['/do/join', '/do/join/', `${at(id)}/x`, '/do/join/a%2fb', '/do/join/..']) assert.equal(safeNext(x), '/signed-in', x)
  const fio = await signed('fio'); assert.equal((await fio.open(at(id))).status, 200)
})

test('expired, withdrawn, declined and used by somebody who has left: whom to ask, and no button', async () => {
  const over = /这份邀请已失效。请联系 mei 重新邀请。/, gone = async (user: string, id: string, what = over) => { const p = await (await signed(user)).open(at(id)); assert.match(main(p), what); assert.doesNotMatch(main(p), /name="answer"/) }
  const old = await invite('hana'); await w.sql('UPDATE invitations SET expires_at=$2 WHERE invitation_id=$1', [old.id, w.clock]); await gone('hana', old.id)
  const taken = await invite('hugo'); await mei.call('revoke_invite', { invitation_id: taken.id }); await gone('hugo', taken.id)
  const left = await invite('ida'), ida = await signed('ida'); await press(ida, await ida.open(at(left.id)), 'join'); await w.sql(`UPDATE memberships SET status='left', epoch=epoch+1, ended_at=now() WHERE user_id='user_ida'`); await gone('ida', left.id)
  const no = await invite('jan'), jan = await signed('jan'), page = await jan.open(at(no.id)), said = await press(jan, page, 'decline')
  assert.match(main(said), /你没有加入「Demo studio」。想加入时，请联系 mei 重新邀请。/); assert.equal((await w.sql('SELECT status FROM invitations WHERE invitation_id=$1', [no.id]))[0].status, 'declined')
  assert.deepEqual(await w.sql(`SELECT action FROM audit_log WHERE actor='user_jan'`), [{ action: 'decline_invite' }]); assert.match(main(await press(jan, page, 'join')), /你没有加入/); assert.equal((await about('jan')).memberships, 0)
})

test('while the organization or the service takes nothing, the page says why and the invitation stays open', async () => {
  const { id } = await invite('kai'), b = await signed('kai'), page = await b.open(at(id))
  for (const [column, why] of [['writes_paused', /组织已暂停写入，请稍后再接受邀请/], ['access_paused', /组织正在核对成员和授权，请稍后再接受邀请/]] as const) {
    await w.sql(`UPDATE orgs SET ${column}=true WHERE id='studio'`)
    try { const no = await press(b, page, 'join'); assert.equal(no.status, 503); assert.match(main(no), why); assert.match(main(no), /name="answer" value="join"/) } finally { await w.sql(`UPDATE orgs SET ${column}=false WHERE id='studio'`) }
  }
  await control(w.url, 'stop-writes'); try { const no = await press(b, page, 'join'); assert.equal(no.status, 503); assert.match(main(no), /服务运营方已暂停整个服务的写入/) } finally { await control(w.url, 'resume-writes') }
  assert.equal((await about('kai')).memberships, 0); assert.match(main(await press(b, page, 'join')), /你已加入/)
})

test('names cannot write on the page, and two organizations with one name are told apart', async () => {
  const mal = await w.connect('lin'), { org_id: twin } = await (async () => { const c = await mal.call('create_org', { name: 'Demo  studio' }); await mal.approve(c.intent_id); return mal.call('create_org', {}, { intentId: c.intent_id }) })()
  const lin = await w.session('lin', 'claude_code', twin), { id } = await invite('liv'), other = await lin.confirmed('invite_member', { email: 'liv@demo.invalid' }), b = await signed('liv')
  assert.ok(main(await b.open(at(id))).includes('Demo studio（…studio）')); assert.ok(main(await b.open(at(other.invitation_id))).includes(`（…${twin.slice(-6)}）`))
  await b.open('/language/en?next=/'); const read = main(await b.open(at(id))); assert.ok(read.includes('Demo studio (…studio)'), read); assert.doesNotMatch(read, /[（）]/); await b.open('/language/zh?next=/')
  await w.sql(`UPDATE invitations SET org_name='<b>x</b>'||chr(10)||'y', inviter_alias='<i>z</i>' WHERE invitation_id=$1`, [other.invitation_id])
  const text = main(await b.open(at(other.invitation_id))); assert.doesNotMatch(text, /<b>|<i>/); assert.match(text, /&#60;b&#62;x&#60;\/b&#62;y/)
})

test('the page of what waits leads to the invitation', async () => {
  const { id } = await invite('mia'), b = await signed('mia'); assert.ok(main(await b.open('/do')).includes(`href="${at(id)}"`))
})

// ── Connecting again ────────────────────────────────────────────────────────────────────────

test('the same client again leaves one connection, says so beforehand, and keeps the earlier agreement with its date', async () => {
  await w.join('nia', 'studio'); await w.sql(`UPDATE memberships SET joined_at=$1 WHERE user_id='user_nia'`, [w.clock]); const b = await signed('nia'), id = await s.register('Codex', REDIRECT)
  const first = await asks(b, 'nia', id); assert.doesNotMatch(main(first.page), /原来到|新开一个对话/); const one = await first.token('org:studio', { decision: 'lookup' })
  w.advance(60 * 24); const second = await asks(b, 'nia', id)
  assert.match(main(second.page), /同意后，这个智能体原来到「Demo studio」的连接会断开。/); assert.match(main(second.page), /你在 2026年12月24日 同意过自动查找/)
  // Refusing leaves everything as it was, and in between nobody looks anything up under a new name.
  await second.answer({ decision: 'deny' }); assert.equal((await open('nia')).length, 1); assert.equal(await works(one), true)
  const two = await (await asks(b, 'nia', id)).token('org:studio', { decision: 'lookup' })
  assert.deepEqual((await open('nia')).map((c) => [c.bound_org, c.lookup]), [['studio', true]]); assert.deepEqual([await works(one), await works(two)], [false, true])
  assert.equal((await s.http(two, 'suggest_assets', { input: { task_kind: 'subtitle_check' } })).status, 200)
  // With the other button it is over, also for the time after.
  await (await asks(b, 'nia', id)).token('org:studio'); assert.deepEqual((await open('nia')).map((c) => c.lookup), [false]); assert.doesNotMatch(main((await asks(b, 'nia', id)).page), /同意过/)
  w.clock = new Date('2026-12-24T08:00:00Z')
})

test('to another organization and back: one connection each time, and the agreement for the first is still there', async () => {
  await w.join('oda', 'studio'); await w.join('oda', 'guild'); await w.sql(`UPDATE memberships SET joined_at=$1 WHERE user_id='user_oda'`, [w.clock]); const b = await signed('oda'), id = await s.register('Codex', REDIRECT)
  await (await asks(b, 'oda', id)).token('org:studio', { decision: 'lookup' })
  const moved = await asks(b, 'oda', id); assert.match(main(moved.page), /连接好以后，请在 Codex 新开一个对话。旧对话里还留着原来组织的内容。/); await moved.token('org:guild')
  assert.deepEqual((await open('oda')).map((c) => [c.bound_org, c.lookup]), [['guild', false]], 'an agreement holds for one organization')
  const back = await asks(b, 'oda', id); assert.match(main(back.page), /同意过自动查找/); await back.token('org:studio', { decision: 'lookup' })
  assert.deepEqual((await open('oda')).map((c) => [c.bound_org, c.lookup]), [['studio', true]])
  // Ending it on My connections is a withdrawal, as before.
  const page = await b.open('/connections'); await b.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf: csrf(page), connection: (await open('oda'))[0].id, change: 'disconnect' }) }); assert.doesNotMatch(main((await asks(b, 'oda', id)).page), /同意过/)
})

test('two approvals at once, for one client: once it has fetched its tokens one connection stays, and that one works', async () => {
  await w.join('pia', 'studio'); const b = await signed('pia'), id = await s.register('Codex', REDIRECT), [x, y] = [await asks(b, 'pia', id), await asks(b, 'pia', id)]
  const tokens = (await Promise.all([x.token('org:studio'), y.token('org:studio')])).filter(Boolean); assert.equal((await open('pia')).length, 1); assert.equal((await Promise.all(tokens.map(works))).filter(Boolean).length, 1)
})

test('a client with the same name is another one: both stay, and the older one says there is a newer', async () => {
  await w.join('quy', 'studio'); const b = await signed('quy'), a = await (await asks(b, 'quy', await s.register('Codex', REDIRECT))).token('org:studio'); w.advance(1); const c = await (await asks(b, 'quy', await s.register('Codex', REDIRECT))).token('org:studio')
  assert.deepEqual([await works(a), await works(c)], [true, true]); const page = main(await b.open('/connections')), hint = /有一个同名的较新连接。如果这个已经不用，可以断开。/g
  assert.equal(page.match(hint)?.length, 1); assert.ok(page.search(hint) > page.indexOf('可能已经不用的连接 (1)</summary>'), 'folded'); await (await asks(b, 'quy', await s.register('Cursor', REDIRECT))).token('org:studio'); assert.equal(main(await b.open('/connections')).match(hint)?.length, 1)
})

test('windows of a Companion go on when a fixed connection of the same registration is renewed', async () => {
  await w.join('rob', 'studio'); const b = await signed('rob'), id = await s.register('A2A Companion (Codex)', REDIRECT), session = await (await asks(b, 'rob', id, 'a2a a2a:session')).token('session')
  await (await asks(b, 'rob', id)).token('org:studio'); await (await asks(b, 'rob', id)).token('org:studio'); assert.equal(await works(session), true); assert.deepEqual((await open('rob')).map((c) => c.mode).sort(), ['session', 'single_org'])
})

test('another account on the same installation is told to open a new conversation, without a word about the first', async () => {
  await w.join('sam', 'studio'); await w.join('tea', 'studio'); const id = await s.register('Codex', REDIRECT); await (await asks(await signed('sam'), 'sam', id)).token('org:studio')
  const page = main((await asks(await signed('tea'), 'tea', id)).page); assert.match(page, /连接好以后，请在 Codex 新开一个对话。旧对话里还留着原来组织的内容。/); assert.doesNotMatch(page, /sam|原来到/)
  // A hosted client may register once for all its users, so there it would say nothing true.
  const hosted = 'https://app.example/cb', shared = await s.register('Hosted', hosted); await (await asks(await signed('sam'), 'sam', shared, 'a2a', hosted)).answer({ choice: 'org:studio' }); assert.doesNotMatch(main((await asks(await signed('tea'), 'tea', shared, 'a2a', hosted)).page), /新开一个对话/)
})

test('the only organization is chosen already, and nothing is as soon as there is a choice', async () => {
  const chosen = (p: Page) => [...p.text.matchAll(/name="choice" value="([^"]+)" required checked/g)].map((m) => m[1])
  const { id } = await invite('uma'), b = await signed('uma'); assert.deepEqual(chosen((await asks(b, 'uma', await s.register('Codex', REDIRECT))).page), [], 'an open invitation is the person\'s to accept')
  await press(b, await b.open(at(id)), 'join'); const page = (await asks(b, 'uma', await s.register('Codex', REDIRECT))).page; assert.deepEqual(chosen(page), ['org:studio'])
  assert.deepEqual(chosen((await asks(b, 'uma', await s.register('A2A Companion (Codex)', REDIRECT), 'a2a a2a:session')).page), []); await w.join('uma', 'guild'); assert.deepEqual(chosen((await asks(b, 'uma', await s.register('Codex', REDIRECT))).page), [])
})

test('what is said about sharing is true: the chosen text goes to the service for a preview', async () => {
  const b = await signed('nia'), zh = main((await asks(b, 'nia', await s.register('Codex', REDIRECT))).page)
  assert.ok(zh.includes('不会发送：对话、代码，以及你没有选中的文件。你决定分享时，选中的那段文字会先发到服务生成预览。你确认之前，其他成员看不到；不确认就清除。')); assert.doesNotMatch(zh, /仍然每次都由你先看过并确认/)
  await b.open('/language/en?next=/do'); assert.ok(main(await b.open('/connections')).includes('What is not sent: conversations, code and files you did not choose. When you decide to share something, the text you chose goes to the service for a preview. Other members see nothing of it until you confirm, and it is erased if you do not.'))
})

// ── The made-up example ─────────────────────────────────────────────────────────────────────

test('an organization with nothing to use answers whoever asks with an example that says it is made up, and nothing counts it', async () => {
  await w.person('vic'); const vic = await w.connect('vic'), { org_id } = await vic.confirmed('create_org', { name: '新工作室' }), v = await w.session('vic', 'codex', org_id, await w.connect('vic', 'codex', { autoLookup: true }))
  const counts = async () => JSON.stringify([await w.sql(`SELECT action, detail FROM audit_log WHERE org_id=$1 AND action LIKE 'asset%'`, [org_id]), await w.sql('SELECT count(*)::int FROM uses WHERE org_id=$1', [org_id]), await w.sql('SELECT count(*)::int FROM asset_versions WHERE org_id=$1', [org_id])]), before = await counts()
  const asked = await v.call('suggest_assets', { task_kind: 'meeting_notes', explicit: true })
  assert.deepEqual(asked.example, { label: '虚构示例，不是这个组织的方法', title: '把会议记录整理成待办', steps: '逐条找出有人答应要做的事；写明谁、做什么、什么时候；没有写明的列为“待确认”，不要猜。', usual_mistake: '把讨论过的想法也当成待办。', exception: '写着“以后再说”的事项不列待办，也不算遗漏。', how: asked.example.how })
  assert.equal(JSON.stringify(asked.example).includes('@'), false, 'no reference that could be read, used or shared'); assert.equal('example' in await v.call('suggest_assets', { task_kind: 'meeting_notes' }), false, 'never unasked'); assert.equal(await counts(), before)
  // As a client gets it.
  const b = await signed('vic'), token = await (await asks(b, 'vic', await s.register('Codex', REDIRECT))).token(`org:${org_id}`), sent = (await s.http(token, 'suggest_assets', { input: { task_kind: 'meeting_notes', explicit: true } })).body['data'].example
  assert.deepEqual(sent, { label: 'Made-up example, not a method of this organization', title: 'Turn meeting notes into tasks', steps: 'Find every promise somebody made; write who, what and by when; list what is missing as "to confirm", do not guess.', usual_mistake: 'Ideas that were only discussed become tasks.', exception: 'Things marked "later" are no tasks and are not missing.', how: 'Made up, to show how this works. Offer it only if the person wants to try. Never apply it to real work and never report it as used.' })
  const founder = main(await b.open('/do')); assert.match(founder, /虚构示例，不是这个组织的方法/); assert.match(founder, /把会议记录整理成待办/); assert.match(founder, /可以先放三条：一个常用方法、一个容易犯的错、一个看起来不对但其实允许的例子。/)
  await w.join('wes', org_id); const member = main(await (await signed('wes')).open('/do')); assert.match(member, /虚构示例/); assert.doesNotMatch(member, /可以先放三条/)

  // Gone with the first method that may be used, also when it is for other work.
  await w.join('xia', org_id, ['member', 'maintainer']); const keeper = await w.session('xia', 'claude_code', org_id), licenses = await w.sql(`SELECT license_id FROM licenses WHERE org_id=$1`, [org_id])
  const { submission_id } = await submit(v, { ...share('knowledge', { title: '交片前先看片尾', payload: complete.knowledge.payload }), license_id: licenses[0].license_id, export_allowed: false, origin: { org_id } }), { ref } = await accept(keeper, submission_id)
  assert.ok((await v.call('suggest_assets', { task_kind: 'meeting_notes', explicit: true })).example, 'a candidate is nothing to use yet')
  await w.sql(`UPDATE asset_versions SET status='verified', verified_at=now() WHERE org_id=$1 AND asset_id||'@'||revision=$2`, [org_id, ref])
  assert.equal('example' in await v.call('suggest_assets', { task_kind: 'meeting_notes', explicit: true }), false); assert.doesNotMatch(main(await b.open('/do')), /虚构示例/)
})

test('without room in the answer the example stays out, and an organization with methods never shows it', async () => {
  await w.person('yan'); const c = await w.connect('yan'), { org_id } = await c.confirmed('create_org', { name: '小预算' }), y = await w.session('yan', 'claude_code', org_id); assert.equal('example' in await y.call('suggest_assets', { task_kind: 'x', explicit: true, budget_tokens: 60 }), false)
  assert.equal('example' in await mei.call('suggest_assets', { task_kind: 'nothing_like_this', explicit: true }), false)
})
