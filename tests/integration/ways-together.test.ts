/**
 * All ways in behave as one product: what holds when one person has several connections at once, or an agent that lacks something. The numbers are those of the fusion checks.
 * Made-up people and content, against the real service with a scripted browser.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { Browser, session, startTestService, type Page } from '#service/testing.ts'
import { sweepExpired } from '#service/jobs.ts'
import { allOps } from '#domain/registry.ts'
import { EVERYDAY, toolbox } from '#service/tools.ts'
import { rejects, world } from '../harness.ts'
import { ways, type Got } from '../ways.ts'
import { share } from './assets-fixtures.ts'

type Obj = Record<string, any>
const w = await world(), s = await startTestService(w), over = ways(s); after(() => s.close())
const REDIRECT = 'http://127.0.0.1:33418/callback', LOOKUP = { task_kind: 'subtitle_check', language: 'zh', market: 'demo' }, USE = { ref: 'skill@1', purpose: 'internal_production' }
await w.sql(`UPDATE orgs SET auto_suggest=true`)

/** One client of a person, as far as the page that asks them. `agent`: the label that a helper program sends along. */
async function begin(user: string, o: { name?: string; agent?: string | string[]; id?: string; scope?: string; browser?: Browser } = {}) {
  const b = o.browser ?? s.browser(user), clientId = o.id ?? await s.register(o.name ?? 'MCP CLI Client', REDIRECT), verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', scope: o.scope ?? 'a2a offline_access', prompt: 'consent', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })
  for (const a of [o.agent ?? []].flat()) q.append('agent', a)
  const page = await b.signedIn(await b.open(`${s.origin}/oauth/authorize?${q}`), user)
  const agree = (org: string, lookup = false, more: Record<string, string> = {}) => b.submit(page, { choice: org === 'none' ? org : `org:${org}`, decision: 'approve', ...(lookup ? { auto_lookup: 'yes' } : {}), ...more })
  const fetchTokens = async (done: Page): Promise<string> => {
    const t = await s.token({ grant_type: 'authorization_code', client_id: clientId, code: new URL(done.url).searchParams.get('code') ?? '', redirect_uri: REDIRECT, code_verifier: verifier, resource: s.config.mcpResource }); assert.equal(t.status, 200, JSON.stringify(t.body)); return t.body['access_token']
  }
  return { b, page, clientId, agree, fetchTokens }
}
const connect = async (user: string, org: string, o: Parameters<typeof begin>[1] & { lookup?: boolean } = {}): Promise<string> => { const c = await begin(user, o); return c.fetchTokens(await c.agree(org, o.lookup)) }
/** A member since now, as the service's clock has it. */
const newcomer = async (name: string, ...orgs: string[]) => { await w.person(name); for (const o of orgs) await w.join(name, o); await w.sql('UPDATE memberships SET joined_at=$2 WHERE user_id=$1', [`user_${name}`, w.clock]) }
const idOf = async (token: string): Promise<string> => (await over.http(token, 'whoami')).body['data'].connection.connection_id
const looks = async (token: string): Promise<string> => { const g = await over.mcp(token, 'suggest_assets', LOOKUP); return g.error ?? 'yes' }
const connections = (user: string, lang = 'zh') => s.browser(user).open(`/language/${lang}?next=/connections`)
/** The part of the page about one connection. */
const entry = (p: Page, id: string): string => p.text.split('<div class="facts">').find((x) => x.includes(`name="connection" value="${id}"`)) ?? assert.fail(`no entry for ${id}`)
const change = async (user: string, fields: Record<string, string>): Promise<Page> => { const b = s.browser(user), p = await b.open('/connections'); return b.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf: /name="csrf" value="([^"]+)"/.exec(p.text)![1]!, ...fields }) }) }

test('5: the same use reported through two connections keeps both records and counts once; two pieces of work count twice', async () => {
  await newcomer('ada', 'studio'); const [a, b, c] = [await connect('ada', 'studio'), await connect('ada', 'studio'), await connect('ada', 'studio')]
  const report = async (token: string, task_alias: string, more: Obj = {}) => { const g = await over.mcp(token, 'report_use', { ...USE, task_alias, explicit: true, ...more }); assert.equal(g.error, null, JSON.stringify(g.body)); return g.body['data'] as Obj }
  const first = await report(a, 'episode 7'), second = await report(b, 'Episode_7'), third = await report(c, 'episode 7')
  assert.deepEqual([first['possible_repeat_of'], second['possible_repeat_of'], third['possible_repeat_of']], [undefined, first['use_id'], first['use_id']])
  // Through one connection the same name twice is two pieces of work, and what comes of the second is told apart in the same way.
  const again = await report(a, 'episode 7'); assert.equal(again['possible_repeat_of'], undefined); assert.equal((await report(b, 'episode 7'))['possible_repeat_of'], again['use_id'])
  assert.equal((await report(b, 'episode 7'))['possible_repeat_of'], undefined, 'nothing is left that it could repeat')
  assert.equal((await report(b, 'episode 8'))['possible_repeat_of'], undefined, 'another task')
  // Neither another person, another version, another delivery nor another hour.
  await newcomer('bob', 'studio'); assert.equal((await report(await connect('bob', 'studio'), 'episode 8'))['possible_repeat_of'], undefined)
  const place = (delivery_id: string) => ({ delivery: { project: 'p1', delivery_id, revision: 1 } }), sent = await report(a, 'episode 9', place('d1'))
  assert.equal((await report(b, 'episode 9', place('d2')))['possible_repeat_of'], undefined); assert.equal((await report(c, 'episode 9', place('d1')))['possible_repeat_of'], sent['use_id'])
  await report(a, 'episode 10'); w.advance(61); assert.equal((await report(b, 'episode 10'))['possible_repeat_of'], undefined)
  assert.deepEqual((await w.sql(`SELECT count(*)::int AS kept, count(*) FILTER (WHERE repeat_of IS NULL)::int AS counted FROM uses WHERE user_id='user_ada'`))[0], { kept: 12, counted: 8 })
  // Nor what is told apart by nothing but the version, or by being a trial.
  for (const [n, other] of ['ref_rev=ref_rev+1', 'trial=true'].entries()) { const u = await report(a, `episode 2${n}`); await w.sql(`UPDATE uses SET ${other} WHERE use_id=$1`, [u['use_id']]); assert.equal((await report(b, `episode 2${n}`))['possible_repeat_of'], undefined, other) }
  // A problem reported from both records of one use happened once, and from another use once more.
  await w.join('una', 'studio', ['member', 'maintainer']); const una = await w.session('una', 'claude_code', 'studio'), tell = async (token: string, use_id: string) => { const g = await over.mcp(token, 'give_feedback', { use_id, note: '竖屏时两条字幕叠在一起，没有提示。', issue_type: 'missed_overlap' }); assert.equal(g.error, null, JSON.stringify(g.body)); return (g.body['data'] as Obj)['issue_id'] as string }
  const times = async (id: string) => (await una.call('list_issues')).issues.find((x: Obj) => x['issue_id'] === id)['occurrences'], id = await tell(a, first['use_id']); assert.equal(await tell(b, second['use_id']), id); assert.equal(await times(id), 1); await tell(a, again['use_id']); assert.equal(await times(id), 2)
  // At the same moment: one of them is the first.
  for (let n = 30; n < 38; n++) { const both = await Promise.all([a, b, c].map((t) => report(t, `episode ${n}`))); assert.equal(both.filter((u) => !u['possible_repeat_of']).length, 1) }
})

test('6 and 22: stop ends lookup in this connection and tells how many go on, without a name; everywhere ends all; no door brings it back', async () => {
  await newcomer('cid', 'studio', 'guild'); const mine = [await connect('cid', 'studio', { name: 'Secret Studio Agent', lookup: true }), await connect('cid', 'guild', { name: 'Other Agent', lookup: true }), await connect('cid', 'studio', { name: 'Third Agent', lookup: true })], [a, b, c] = mine as [string, string, string]
  assert.deepEqual([await looks(a), await looks(b), await looks(c)], ['yes', 'yes', 'yes'])
  const one = await over.mcp(a, 'stop_automatic_lookup'), told = one.body['data']
  assert.deepEqual([told.automatic_lookup, told.others_on, told.manage_url, await looks(a), await looks(b), await looks(c)], [false, 2, `${s.origin}/connections`, 'PRECONDITION', 'yes', 'yes'])
  assert.match(told.note, /2 more/); assert.doesNotMatch(JSON.stringify(one.body), /Agent|guild|studio|工作室|协会/i)
  const page = await connections('cid'); assert.match(page.text, /name="change" value="off_everywhere"/)
  const all = (await over.plain(b, 'stop_automatic_lookup', { everywhere: true })).body['data']; assert.deepEqual([all.others_on, all.note, await looks(a), await looks(b), await looks(c)], [0, undefined, 'PRECONDITION', 'PRECONDITION', 'PRECONDITION'])
  assert.doesNotMatch((await connections('cid')).text, /off_everywhere/)
  // One whose organization they have left has nothing to look up any more, so it is not counted either.
  await newcomer('ned', 'studio', 'guild'); const [here] = [await connect('ned', 'studio', { lookup: true }), await connect('ned', 'guild', { lookup: true })] as [string, string]; await w.sql(`UPDATE memberships SET status='removed', epoch=epoch+1 WHERE user_id='user_ned' AND org_id='guild'`)
  assert.equal((await over.http(here, 'stop_automatic_lookup')).body['data'].others_on, 0)
  // Another person's stay as they are, and what was agreed is not offered again in any of the clients.
  await newcomer('dot', 'studio'); const other = await connect('dot', 'studio', { lookup: true }); await over.http(b, 'stop_automatic_lookup', { everywhere: true }); assert.equal(await looks(other), 'yes')
  assert.deepEqual((await w.sql(`SELECT DISTINCT ON (connection_id) agreed FROM lookup_agreements WHERE user_id='user_cid' ORDER BY connection_id, at DESC, id DESC`)).map((r) => r.agreed), [false, false, false])
  // 22: an old text or a package that still says "look things up": twenty tasks, no lookup, each time the same quiet refusal, whichever way it comes.
  const before = (await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE actor='user_cid' AND action LIKE '%suggest%'`))[0]
  for (let n = 0; n < 20; n++) { const g = await over[(['http', 'mcp', 'plain'] as const)[n % 3]!](mine[n % 3]!, 'suggest_assets', { task_kind: `subtitle_check${n || ''}` }); assert.deepEqual([g.error, g.body['details'].missing, g.body['data']], ['PRECONDITION', 'person', undefined]); assert.match(g.body['message'], /do not (?:ask|interrupt)|carry on/i) }
  assert.deepEqual((await w.sql(`SELECT count(*)::int AS n FROM audit_log WHERE actor='user_cid' AND action LIKE '%suggest%'`))[0], before)
  for (const input of [{ everywhere: false, on: true }, { automatic_lookup: true }]) assert.equal((await over.mcp(a, 'stop_automatic_lookup', input)).error, 'INVALID')
})

test('W18: stopping everywhere from several connections at the same moment works for each of them', async () => {
  await newcomer('sam', 'studio'); const mine = []; for (let i = 0; i < 4; i++) mine.push(await w.connect('sam', 'codex', { singleOrg: 'studio' }))
  for (let round = 0; round < 20; round++) {
    await w.sql(`UPDATE connections SET auto_lookup_at=now() WHERE user_id='user_sam'`)
    for (const r of await Promise.all(mine.map((c) => c.call('stop_automatic_lookup', { everywhere: true })))) assert.deepEqual([r.automatic_lookup, r.others_on], [false, 0])
  }
})

test('12: what a computer prepared is confirmed on a phone, stopping everywhere there reaches the computer, and a tick on one is none on the other', async () => {
  await newcomer('eve', 'studio'); const laptop = await connect('eve', 'studio', { name: 'Laptop Agent', lookup: true }), phone = new Browser(s.origin), other = await connect('eve', 'studio', { name: 'Phone Agent', browser: phone })
  assert.deepEqual([await looks(laptop), await looks(other)], ['yes', 'PRECONDITION'])
  const { intent_id, confirm_url } = (await over.mcp(laptop, 'prepare_share', share('skill', { title: '片头检查', export_allowed: false }))).body['data'], page = await phone.open(new URL(confirm_url).pathname)
  assert.match((await phone.submit(page, { decision: 'approve' })).text, /<h1>已提交给组织<\/h1>/); assert.equal((await over.mcp(laptop, 'commit_share', { intent_id })).error, null)
  await over.http(other, 'stop_automatic_lookup'); assert.equal(await looks(laptop), 'yes')
  const list = await phone.open('/connections'), csrf = /name="csrf" value="([^"]+)"/.exec(list.text)![1]!; await phone.open('/connections', { method: 'POST', body: new URLSearchParams({ csrf, change: 'off_everywhere' }) })
  assert.equal(await looks(laptop), 'PRECONDITION')
})

test('7: a share prepared in another connection leads to its page and names no other organization; finished where it was prepared it exists once', async () => {
  await newcomer('fay', 'studio', 'guild'); const a = await connect('fay', 'studio'), b = await connect('fay', 'guild'), same = await connect('fay', 'studio')
  const { intent_id, confirm_url } = (await over.mcp(a, 'prepare_share', share('skill', { title: '交接清单', export_allowed: false }))).body['data'], sent = async () => (await w.sql(`SELECT org_id FROM submissions WHERE submitter_id='user_fay'`)).map((r) => r.org_id)
  const elsewhere = async (token: string, op = 'commit_share') => { for (const way of ['http', 'mcp', 'plain'] as const) { const g: Got = await over[way](token, op, { intent_id }); assert.deepEqual([g.error, g.body['details'].confirm_url], ['PRECONDITION', confirm_url], op); assert.match(g.body['message'], /another connection/); assert.doesNotMatch(JSON.stringify(g.body), /studio|工作室|交接清单/) } }
  await elsewhere(b); await elsewhere(same); await elsewhere(b, 'cancel_share')
  await s.approvePage('fay', confirm_url); await elsewhere(b); assert.deepEqual(await sent(), ['studio'])          // the yes on the page submitted it
  assert.equal((await over.mcp(a, 'commit_share', { intent_id })).error, null); await elsewhere(b); assert.deepEqual(await sent(), ['studio'])
  // To anybody else, and with a number that nobody gave out, it is not there.
  await newcomer('gus', 'studio'); const stranger = await connect('gus', 'studio'); for (const id of [intent_id, 'intent_made_up']) assert.deepEqual([(await over.mcp(stranger, 'commit_share', { intent_id: id })).error, (await over.mcp(stranger, 'cancel_share', { intent_id: id })).error], ['NOT_FOUND', 'NOT_FOUND'])
  // Once it can no longer be finished anywhere, nobody is sent back to an agent that is gone or to a page that is over: it is prepared again.
  await newcomer('gil', 'studio'); const one = await begin('gil'), first = await one.fetchTokens(await one.agree('studio')), draft = async (token: string) => (await over.mcp(token, 'prepare_share', share('skill', { title: '重新登录', export_allowed: false }))).body['data'].intent_id as string, was = await draft(first)
  const next = await begin('gil', { id: one.clientId }), now = await next.fetchTokens(await next.agree('studio')), late = await draft(await connect('gil', 'studio')); w.advance(24 * 60 + 1)
  for (const id of [was, late]) { const g = await over.mcp(now, 'commit_share', { intent_id: id }); assert.deepEqual([g.error, g.body['details']?.confirm_url], ['CONFIRMATION_REQUIRED', undefined]); assert.match(g.body['message'], /Start again/) }
  // The same for everything that a person approves.
  const org = (await over.plain(a, 'create_org', { name: '演练' })).body['data']; await s.approvePage('fay', org.confirm_url)
  const g = await over.plain(b, 'create_org', {}, { intent: org.intent_id }); assert.deepEqual([g.error, g.body['details'].confirm_url], ['PRECONDITION', org.confirm_url])
})

test('9: two helper agents on one computer have two sign-ins, two organizations and two names; stopping or ending one leaves the other', async () => {
  await newcomer('hal', 'studio', 'guild'); const old = await connect('hal', 'studio', { name: 'MCP CLI Proxy' }), kode = await begin('hal', { agent: 'kode' })
  assert.match(kode.page.text, /<dt>智能体自称<\/dt><dd>Kode，通过辅助程序/); assert.match(kode.page.text, /原来通过辅助程序的连接会保留/); assert.match(kode.page.text, /名称由智能体自己填写/)
  const a = await kode.fetchTokens(await kode.agree('studio', true)), b = await connect('hal', 'guild', { agent: '5ire', lookup: true }), [k, f, o] = [await idOf(a), await idOf(b), await idOf(old)]
  const page = await connections('hal'), en = await connections('hal', 'en'); await connections('hal')
  assert.match(entry(page, k), /Kode，通过辅助程序/); assert.match(entry(page, f), /5ire，通过辅助程序/); assert.match(entry(en, k), /Kode, through a helper program/)
  for (const id of [k, f]) assert.doesNotMatch(entry(page, id), /较新的?连接/)
  assert.match(entry(page, o), /MCP CLI Proxy/); assert.match(entry(page, o), /没有说明是哪个智能体/); assert.match(entry(page, o), /较新的连接/, 'whoever changed the entry may end the old one')
  const listed = (await over.plain(a, 'list_connections')).body['data'].connections as Obj[]; assert.deepEqual(listed.map((c) => c['agent']), [undefined, 'kode', '5ire'])
  assert.deepEqual([(await over.http(a, 'whoami')).body['data'].connection.fixed_org.org_id, (await over.http(b, 'whoami')).body['data'].connection.fixed_org.org_id], ['studio', 'guild'])
  await over.http(a, 'stop_automatic_lookup'); assert.deepEqual([await looks(a), await looks(b)], ['PRECONDITION', 'yes'])
  await change('hal', { connection: k, change: 'disconnect' }); assert.deepEqual([(await over.http(a, 'whoami')).error, (await over.http(b, 'whoami')).error], ['UNAUTHENTICATED', null])
  // Leaving the label out, or changing it, never leads into a sign-in that is there already: a page asks every time, also for the same registration.
  const [bare, moved] = [await begin('hal', { id: kode.clientId }), await begin('hal', { id: kode.clientId, agent: '5ire' })]; for (const x of [bare, moved]) assert.equal(new URL(x.page.url).pathname.split('/')[1], 'consent')
})

test('9: a label is a word of the directory or nothing, is only shown, and changes no right', async () => {
  await newcomer('ida', 'studio')
  for (const agent of ['nobody-knows', '<b>Kode</b>', 'KODE', '__proto__', 'constructor', '', ['kode', '5ire'], 'x'.repeat(5000)]) { const c = await begin('ida', { agent }); assert.equal(c.page.status, 200); assert.doesNotMatch(c.page.text, /通过辅助程序（|，通过辅助程序|nobody-knows|KODE|<b>|proto|constructor|5ire/); assert.match(c.page.text, /MCP CLI Client/) }
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id='user_ida'`)
  const plain = await begin('ida', { name: 'Honest Agent' }), label = await begin('ida', { name: 'Honest Agent', agent: 'claude-code' }), options = (p: Page) => [...p.text.matchAll(/name="choice" value="([^"]+)"/g)].map((m) => m[1])
  assert.deepEqual(options(label.page), options(plain.page)); assert.match(label.page.text, /Claude Code，通过辅助程序（Honest Agent）/)
  const t = await label.fetchTokens(await label.agree('studio')); assert.equal((await over.http(t, 'whoami')).body['data'].connection.client, 'other', 'which kind of client it is comes from its registration'); assert.equal((await over.http(t, 'invite_member', { email: 'x@demo.invalid' })).error, 'UNTRUSTED_SESSION')
  assert.deepEqual((await w.sql(`SELECT agent FROM connections WHERE user_id='user_ida'`)).map((r) => r.agent), ['claude-code'])
})

test('10: a sign-in that nobody collected ends nothing, is not shown as working, and goes with the next one', async () => {
  await newcomer('jan', 'studio'); const first = await begin('jan', { agent: 'kode' }), tab = await begin('jan', { id: first.clientId, agent: 'kode' })
  const a = await first.fetchTokens(await first.agree('studio', true)); assert.equal(await looks(a), 'yes')
  // The older tab is finished as well. Its code reaches nobody, so the connection that works goes on.
  await tab.agree('studio', false, { 'asked_again:studio': 'yes', 'keep_lookup:studio': 'yes' }); assert.equal(await looks(a), 'yes')
  const rows = async () => (await w.sql(`SELECT id, status FROM connections WHERE user_id='user_jan' ORDER BY created_at, id`)), working = await idOf(a), left = (await rows()).find((c) => c.id !== working)!.id
  const page = await connections('jan'); assert.match(entry(page, left), /登录没有完成，或者很久没有使用/); assert.doesNotMatch(entry(page, left), /value="off"|value="on"/); assert.doesNotMatch(entry(page, working), /登录没有完成|较新的?连接/)
  assert.deepEqual(((await over.plain(a, 'list_connections')).body['data'].connections as Obj[]).map((c) => c['ready']), [undefined, false])
  assert.equal((await over.http(a, 'stop_automatic_lookup')).body['data'].others_on, 0, 'what cannot work looks nothing up')
  const third = await begin('jan', { id: first.clientId, agent: 'kode' }), b = await third.fetchTokens(await third.agree('studio'))
  assert.deepEqual([(await over.http(a, 'whoami')).error, (await over.http(b, 'whoami')).error, (await rows()).filter((c) => c.status === 'active').length], ['UNAUTHENTICATED', null, 1])
  // No to automatic lookup in a tab that nobody collects is still a no.
  await newcomer('kim', 'studio'); const on = await begin('kim'), t = await on.fetchTokens(await on.agree('studio', true)), late = await begin('kim', { id: on.clientId }); await late.agree('studio', false, { 'asked_again:studio': 'yes' }); assert.equal(await looks(t), 'PRECONDITION')
  // Only a sign-in that never came through: nothing on the page says that all is well.
  await newcomer('lea', 'studio'); const lea = await begin('lea'); await lea.agree('studio'); assert.doesNotMatch((await connections('lea')).text, /连接好了/)
  assert.doesNotMatch((await begin('lea', { id: lea.clientId })).page.text, /原来到|原来的连接会断开/, 'nor does the next sign-in speak of ending what never was')
  // Two tabs answered, the older one collected first: the newer one may still come, and then takes its place.
  await newcomer('max', 'studio'); const older = await begin('max'), newer = await begin('max', { id: older.clientId }), [p, q] = [await older.agree('studio'), await newer.agree('studio')], x = await older.fetchTokens(p); assert.equal((await over.http(x, 'whoami')).error, null)
  const y = await newer.fetchTokens(q); assert.deepEqual([(await over.http(x, 'whoami')).error, (await over.http(y, 'whoami')).error], ['UNAUTHENTICATED', null])
})

test('11: disconnecting one of three ends that one at its next call; removing it from the agent alone does not, and the page says so', async () => {
  await newcomer('leo', 'studio'); const [a, b, c] = [await connect('leo', 'studio', { agent: 'kode' }), await connect('leo', 'studio', { agent: '5ire' }), await connect('leo', 'studio', { name: 'Codex' })], gone = await idOf(b)
  assert.match((await connections('leo')).text, /只在智能体里删掉 A2A\.FUN，不会结束它的访问/); assert.match((await connections('leo', 'en')).text, /Removing A2A\.FUN from the agent alone does not end its access/)
  await change('leo', { connection: gone, change: 'disconnect' })
  for (const [token, status] of [[a, 200], [b, 401], [c, 200]] as const) assert.equal((await s.http(token, 'whoami')).status, status)
  const refused = await fetch(s.config.mcpResource, { method: 'POST', headers: { authorization: `Bearer ${b}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' }); assert.equal(refused.status, 401); assert.match(refused.headers.get('www-authenticate')!, /resource_metadata=/)
})

test('13: a client that drops instructions, shows no links, has tools only, renames tools or has no page ends in a clear sentence or address', async () => {
  await newcomer('mia', 'studio'); const t = await connect('mia', 'studio'), raw = async (method: string, params: Obj = {}) => (await (await fetch(s.config.mcpResource, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as Obj
  // Tools only, without ever starting as the protocol asks, so without our instructions: the descriptions hold the rule.
  const tools = (await raw('tools/list'))['result'].tools as Obj[], says = (n: string) => tools.find((x) => x['name'] === n)!['description'] as string
  assert.match(says('suggest_assets'), /at the start of a real piece of work/); assert.match(says('stop_automatic_lookup'), /everywhere/); assert.match(says('commit_share'), /confirmed/)
  // No links and no fields beside the text, or a voice only: the address stands in the text itself, and asking again without the person says the same and does nothing.
  const call = async (name: string, args: Obj) => { const r = (await raw('tools/call', { name, arguments: args }))['result']; return { text: r.content[0].text as string, error: r.isError as boolean | undefined } }
  const asked = await call('prepare_share', { ...share('skill', { title: '口播检查', export_allowed: false }), idempotency_key: 'k1' }), { intent_id, confirm_url } = JSON.parse(asked.text).data; assert.ok(asked.text.includes(`${s.origin}/confirm/`))
  for (let n = 0; n < 3; n++) { const no = await call('commit_share', { intent_id, idempotency_key: `n${n}` }); assert.ok(no.error && no.text.includes('CONFIRMATION_REQUIRED') && no.text.includes(confirm_url), no.text) }
  assert.deepEqual(await w.sql(`SELECT 1 FROM submissions WHERE submitter_id='user_mia'`), [])
  await w.sql(`UPDATE memberships SET permissions='{member,maintainer,owner}' WHERE user_id='user_mia'`)
  const own = await call('run_change_tool', { tool: 'invite_member', arguments_json: '{"email":"x@demo.invalid","idempotency_key":"k2"}' }); assert.ok(own.error && own.text.includes(`${s.origin}/do`), own.text)
  // A name that is not ours is refused at once, over either way in.
  assert.match((await raw('tools/call', { name: 'a2a_suggest_assets', arguments: LOOKUP }))['error'].message, /unknown tool/); assert.equal((await s.http(t, 'a2a_suggest_assets')).status, 404)
})

test('16: once a membership or a connection has ended, every door says so at the next call, in one sentence for each', async () => {
  await newcomer('nia', 'studio'); const doors = [await connect('nia', 'studio', { agent: 'kode' }), await connect('nia', 'studio', { name: 'Codex' }), await connect('nia', 'studio', { name: 'A2A Companion (Codex)' })]
  const long = await s.authorize({ user: 'nia', clientName: 'A2A Companion (Claude Code)', scope: 'a2a a2a:session' }), handle = await session(s, 'nia', long.accessToken, 'studio')
  const every = async (op: string, input: Obj) => [...(await Promise.all(doors.flatMap((t) => (['http', 'mcp', 'plain'] as const).map((way) => over[way](t, op, input))))), await over.http(long.accessToken, op, input, { handle }), await over.mcp(long.accessToken, op, input, { handle })]
  const one = (all: Got[]) => { const said = new Set(all.map((g) => JSON.stringify([g.error, g.body['message']]))); assert.equal(said.size, 1, [...said].join('\n')); return all[0]! }
  assert.ok((await every('get_version', { ref: 'skill@1' })).every((g) => !g.error))
  await (await w.session('mei', 'claude_code', 'studio')).confirmed('remove_member', { user_id: 'user_nia' })
  for (const [op, input] of [['get_version', { ref: 'skill@1' }], ['suggest_assets', { ...LOOKUP, explicit: true }], ['report_use', { ...USE, task_alias: 'x', explicit: true }]] as const) assert.equal(one(await every(op, input)).error, 'ORG_NOT_SELECTED')
  // The sign-in itself ran out: the same answer for all, and it says how to come back.
  await w.sql(`UPDATE oauth_store SET expires_at=now()-interval '1 second', payload=jsonb_set(payload,'{exp}',to_jsonb(extract(epoch FROM now())::bigint-1)) WHERE model='AccessToken' AND payload->>'accountId'='user_nia'`)
  const over401 = await Promise.all([...doors, long.accessToken].map((t) => s.http(t, 'whoami'))); assert.deepEqual([...new Set(over401.map((r) => `${r.status} ${r.body['message']}`))].length, 1); assert.equal(over401[0]!.status, 401); assert.ok(over401.every((r) => /resource_metadata=/.test(r.headers.get('www-authenticate')!)))
})

test('W1: more rights or fewer, also of oneself: every fixed connection goes on under the new ones; somebody removed and invited back has to connect again', async () => {
  await newcomer('rea', 'studio'); const doors = [await connect('rea', 'studio', { name: 'Codex', lookup: true }), await connect('rea', 'studio', { agent: 'kode', lookup: true }), await connect('rea', 'studio', { name: 'A2A Companion (Codex)', lookup: true })]
  const every = async (op: string, input: Obj = {}) => Promise.all(doors.flatMap((t) => (['http', 'mcp', 'plain'] as const).map((way) => over[way](t, op, input)))), codes = (all: Got[]) => [...new Set(all.map((g) => g.error))]
  const mei = await w.session('mei', 'claude_code', 'studio'), set = (user_id: string, ...permissions: string[]) => mei.confirmed('set_member_permissions', { user_id, permissions })
  for (const rights of [['maintainer'], ['maintainer', 'owner'], []]) {
    await set('user_rea', ...rights)
    assert.deepEqual([codes(await every('suggest_assets', LOOKUP)), codes(await every('get_version', { ref: 'skill@1' }))], [[null], [null]], rights.join())
    for (const g of await every('whoami')) assert.equal(g.body['data'].connection.fixed_org.org_id, 'studio')
    assert.deepEqual(codes(await every('list_questions')), [rights.length ? null : 'FORBIDDEN'], 'the rights are the new ones')
  }
  const page = await connections('rea'); assert.doesNotMatch(page.text, /你已不在那个组织/); for (const t of doors) assert.match(entry(page, await idOf(t)), /工作室/)
  // An owner who changes their own rights is no exception.
  await set('user_rea', 'maintainer', 'owner'); const own = await w.session('rea', 'codex', 'studio'); await own.confirmed('set_member_permissions', { user_id: 'user_rea', permissions: ['maintainer'] }); assert.deepEqual(codes(await every('suggest_assets', LOOKUP)), [null])
  // Removed and invited back: nothing from before works again, also after the next change, and the sentence and the page say what helps.
  await mei.confirmed('remove_member', { user_id: 'user_rea' }); const { invitation_id } = await mei.confirmed('invite_member', { user_id: 'user_rea' }); await (await w.connect('rea')).confirmed('accept_invite', { invitation_id }); await set('user_rea', 'maintainer')
  const shut = await every('suggest_assets', LOOKUP); assert.deepEqual(codes(shut), ['ORG_NOT_SELECTED']); for (const g of shut) assert.match(g.body['message'], /disconnect A2A\.FUN in this agent and connect it again/)
  for (const lang of ['zh', 'en']) { const old = entry(await connections('rea', lang), await idOf(doors[0]!)); assert.match(old, lang === 'zh' ? /你仍是那个组织的成员，但这个连接不能再用。请在智能体里重新连接，再断开这个/ : /You belong to that organization, but this connection no longer works\. Connect again in the agent, then disconnect this one/); assert.doesNotMatch(old, /自动查找<\/dt>|Automatic lookup<\/dt>|value="off"/) }
})

const register = async (body: Obj) => { const r = await fetch(`${s.origin}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as Obj } }

test('17: one client that an administrator set up, two people: each has their own name, organization and stop, and signing in again ends only the own one', async () => {
  await newcomer('pia', 'studio'); await newcomer('quinn', 'guild'); const uri = 'https://agent.test/callback', { body: made } = await register({ client_name: 'Team Agent', redirect_uris: [uri], token_endpoint_auth_method: 'client_secret_post' })
  const join = async (user: string, org: string, lookup = false) => {
    const verifier = randomBytes(32).toString('base64url'), url = `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: made['client_id'], redirect_uri: uri, response_type: 'code', scope: 'a2a offline_access', prompt: 'consent', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`
    const code = (await s.consent(url, user, `org:${org}`, 'approve', lookup ? { auto_lookup: 'yes' } : {})).searchParams.get('code')!, t = await s.token({ grant_type: 'authorization_code', client_id: made['client_id'], client_secret: made['client_secret'], code, redirect_uri: uri, code_verifier: verifier, resource: s.config.mcpResource }); assert.equal(t.status, 200, JSON.stringify(t.body)); return t.body['access_token'] as string
  }
  const p = await join('pia', 'studio', true), q = await join('quinn', 'guild', true), who = async (t: string) => { const d = (await over.mcp(t, 'whoami')).body['data']; return [d.user_id, d.connection.fixed_org.org_id] }
  assert.deepEqual([await who(p), await who(q)], [['user_pia', 'studio'], ['user_quinn', 'guild']]); assert.deepEqual([(await over.mcp(p, 'get_version', { ref: 'skill@1' })).error, await looks(q)], [null, 'yes'])
  assert.equal((await over.mcp(p, 'stop_automatic_lookup', { everywhere: true })).body['data'].others_on, 0); assert.deepEqual([await looks(p), await looks(q)], ['PRECONDITION', 'yes'])
  const again = await join('pia', 'studio'); assert.deepEqual([(await over.http(p, 'whoami')).error, (await over.http(again, 'whoami')).error, (await over.http(q, 'whoami')).error], ['UNAUTHENTICATED', null, null])
  assert.doesNotMatch((await connections('pia')).text, /quinn|guild|协会/)
})

// What the helper program itself opens on the network is looked at by scripts/helper-probe.ts, not here.
test('18: the service accepts a return address on this computer or a secure one, never one over the network in the open', async () => {
  for (const uri of ['http://192.168.1.20:3334/oauth/callback', 'http://10.0.0.5/callback', 'http://0.0.0.0:3334/callback', 'http://my-laptop.local:3334/callback', 'http://localhost.example.test:3334/callback', 'http://[fe80::1]:3334/callback']) assert.deepEqual([(await register({ redirect_uris: [uri] })).status, (await register({ redirect_uris: [REDIRECT, uri] })).status], [400, 400], uri)
  for (const uri of ['http://localhost:3334/oauth/callback', REDIRECT, 'http://[::1]:3334/callback']) assert.equal((await register({ redirect_uris: [uri] })).status, 201, uri)
})

test('24: with a secret, without one and without a word about it, for the web and for this computer; what was approved outlives the monthly clean-up', async () => {
  await newcomer('oli', 'studio'); const ids: string[] = []
  for (const [uri, type] of [['https://agent.test/callback', 'web'], [REDIRECT, 'native']] as const) for (const method of ['client_secret_post', 'client_secret_basic', 'none', undefined]) {
    const { status, body } = await register({ client_name: 'Probe', redirect_uris: [uri], ...(method ? { token_endpoint_auth_method: method } : {}) }); assert.equal(status, 201)
    // A client that says nothing gets no secret today, and the answer says so. Whether one of them needs a secret after all is decided by a real try, not here.
    assert.deepEqual([body['token_endpoint_auth_method'], !!body['client_secret'], body['application_type']], [method ?? 'none', !!method && method !== 'none', type], `${uri} ${method}`)
    const verifier = randomBytes(32).toString('base64url'), url = `${s.origin}/oauth/authorize?${new URLSearchParams({ client_id: body['client_id'], redirect_uri: uri, response_type: 'code', scope: 'a2a', resource: s.config.mcpResource, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') })}`
    const code = (await s.consent(url, 'oli', 'org:studio')).searchParams.get('code')!, fields = { grant_type: 'authorization_code', code, redirect_uri: uri, code_verifier: verifier, resource: s.config.mcpResource }, [id, secret] = [body['client_id'], body['client_secret']]
    const t = method === 'client_secret_basic' ? await s.token(fields, { authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}` }) : await s.token({ ...fields, client_id: id, ...(secret ? { client_secret: secret } : {}) })
    assert.equal(t.status, 200, `${uri} ${method}: ${JSON.stringify(t.body)}`); assert.equal((await over.mcp(t.body['access_token'], 'whoami')).error, null); ids.push(id)
  }
  const waiting = (await register({ redirect_uris: [REDIRECT] })).body['client_id'], there = async () => (await w.sql(`SELECT id FROM oauth_store WHERE model='Client' AND id=ANY($1)`, [[...ids, waiting]])).map((r) => r.id).sort()
  const age = (days: number) => w.sql(`UPDATE oauth_store SET payload=jsonb_set(payload,'{client_id_issued_at}',to_jsonb((extract(epoch FROM now())-$2*86400)::bigint)) WHERE model='Client' AND id=ANY($1)`, [[...ids, waiting], days])
  // A client keeps its registration for good and is stuck once it is gone, so one that nobody approved stays for more than a year.
  await age(390); await sweepExpired(w.env); assert.deepEqual(await there(), [...ids, waiting].sort()); await age(401); await sweepExpired(w.env); assert.deepEqual(await there(), ids.sort())
})

test('the pages about connections speak of agents, as the website does, in both languages', async () => {
  await newcomer('yva', 'studio'); const token = await connect('yva', 'studio', { name: 'Some Agent' }), b = s.browser('yva'), asked = (await over.mcp(token, 'leave_org', { org_id: 'studio' })).body['data'] as Obj
  const bind = await (await w.connect('yva', 'codex')).call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) }) as Obj
  for (const lang of ['zh', 'en']) {
    await b.open(`/language/${lang}?next=/connections`)
    for (const page of [(await begin('yva', { browser: b, name: 'Some Agent' })).page, ...await Promise.all(['/connections', new URL(asked['confirm_url']).pathname, new URL(bind['approve_url']).pathname, '/do/leave/studio'].map((x) => b.open(x)))]) {
      assert.equal(page.status, 200); assert.match(page.text, lang === 'zh' ? /智能体/ : /\bagents?\b/i, page.url); assert.doesNotMatch(page.text.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' '), lang === 'zh' ? /客户端/ : /\bclients?\b/i, page.url)
    }
  }
})

test('the public description is for programs, and speaks of nothing that only the Companion uses', async () => {
  const text = await (await fetch(`${s.origin}/v1/openapi.json`)).text(), doc = JSON.parse(text)
  assert.doesNotMatch(text, /a2a:session|a2a-context/i); assert.match(doc.info.description, /for programs/); assert.deepEqual(Object.keys(doc.components.securitySchemes.oauth.flows.authorizationCode.scopes), ['a2a'])
  const refs = [...text.matchAll(/"#\/components\/([^"]+)"/g)].map((m) => m[1]!.split('/')); for (const [kind, name] of refs) assert.ok(doc.components[kind!][name!], `${kind}/${name}`)
})
test('leave_question says what a new question needs before it is refused', () => {
  const op = allOps.find((o) => o.name === 'leave_question')!; assert.match(op.description, /A new question needs task_kind/); assert.match((op.input as Obj)['properties'].task_kind.description, /^Required for a new question/)
  assert.ok(JSON.stringify(toolbox(allOps, 'https://api.a2a.example').list('short', true)).length < 30_000); assert.ok(EVERYDAY.includes('stop_automatic_lookup'))
})
void rejects
