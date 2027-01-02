/** Every page of the service, opened one after the other by made-up people. The tests that need all of them bring the language, what the people write, and what is done with each page. Contains no tests. */
import { isPrepared } from '#core/util.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Browser, type Page, type TestService } from '#service/testing.ts'
import type { Tag } from '#service/texts.ts'
import type { Kind } from '#contracts/kinds.ts'
import { drainOutbox } from '#domain/worker.ts'
import { control } from '../../scripts/service-control.ts'
import type { Session, World } from '../harness.ts'
import type { MadeUp } from '../made-up.ts'
import type { AppError } from '#core/errors.ts'
import { allOps } from '#domain/registry.ts'
import { accept, complete, put, share, submit } from './assets-fixtures.ts'
import { connect, EXPERIMENT, FIELDS, GRANT, register } from './business.kit.ts'
import { byColleague } from './second-author.ts'

export type Look = (p: Page, name: string) => Page
/** Whoever is signed out by mistake would be shown the sign-in page again and again, and no test would miss the others. */
const inside = (look: Look): Look => (p, name) => { assert.ok(name === 'sign in' || new URL(p.url).pathname !== '/login', `${name}: signed out`); return look(p, name) }
const REDIRECT = 'http://127.0.0.1:33418/callback'
export const main = (p: Page): string => /<main>([^]*)<\/main>/.exec(p.text)?.[1] ?? assert.fail(`${p.status} without a page`)
export const read = (x: string): string => x.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
/** Presses a button of the form that holds it, with what the browser would send along: hidden fields, what is ticked and what is filled in. */
export function press(b: Browser, page: Page, step: string, fields: Record<string, string | null> = {}): Promise<Page> {
  const [name, value] = ['accept', 'return', 'reject'].includes(step) ? ['decision', step] : ['step', step]
  const form = [...main(page).matchAll(/<form([^>]*)>([^]*?)<\/form>/g)].find((f) => f[2]!.includes(`name="${name}" value="${value}"`) && (!fields['do'] || f[2]!.includes(`name="do" value="${fields['do']}"`))) ?? assert.fail(`no button ${step} on ${page.url}: ${main(page)}`), now = new Map<string, string>()
  for (const [tag] of form[2]!.matchAll(/<input[^>]*>/g)) { const of = (a: string) => new RegExp(` ${a}="([^"]*)"`).exec(tag)?.[1]; if (!['radio', 'checkbox'].includes(of('type')!) || / checked/.test(tag)) now.set(of('name')!, read(of('value') ?? '')) }
  for (const [, n, inner] of form[2]!.matchAll(/<select name="([^"]+)"[^>]*>([^]*?)<\/select>/g)) now.set(n!, read((/<option value="([^"]*)" selected/.exec(inner!) ?? /<option value="([^"]*)"/.exec(inner!))?.[1] ?? ''))
  for (const [, n, inner] of form[2]!.matchAll(/<textarea name="([^"]+)"[^>]*>([^]*?)<\/textarea>/g)) now.set(n!, read(inner!))
  for (const [k, v] of Object.entries(fields)) if (v === null) now.delete(k); else now.set(k, v)
  now.set(name!, value!)
  return b.open(new URL(read(/action="([^"]+)"/.exec(form[1]!)?.[1] ?? page.url), page.url).href, { method: 'POST', body: new URLSearchParams([...now]) })
}
export const points = (page: Page): Record<string, string> => Object.fromEntries([...new Set([...main(page).matchAll(/name="(point:\d+)"/g)].map((m) => m[1]!))].map((n) => [n, 'pass']))
/** The list of what waits for a yes: `name` is the button, `values` the lines it is for. */
export const ticks = (p: Page): string[] => [...p.text.matchAll(/name="yes" value="([^"]+)"/g)].map((m) => m[1]!)
export const ticked = (b: Browser, p: Page, name: string, values: string[]): Promise<Page> => b.open('/confirm', { method: 'POST', body: new URLSearchParams([['csrf', /name="csrf" value="([^"]+)"/.exec(p.text)![1]!], ...values.map((v): [string, string] => [name, v])]) })
/** Somebody who chose this language. */
export const readerOf = (s: TestService, tag: Tag) => async (user?: string): Promise<Browser> => { const b = new Browser(s.origin); await b.open(`/language/${tag}?next=/`); if (user) await b.signedIn(await b.open('/signed-in'), user); return b }

/** The demo organizations as people of one language would have them: names, titles and texts. mei owns and keeps, ana keeps, lin, kim and zhou only belong, pat and cid belong to none. */
export async function peopled(w: World, t: MadeUp, joined: string[] = ['ana', 'kim']): Promise<void> {
  if (joined.includes('ana')) await w.join('ana', 'studio', ['member', 'maintainer']); else await w.person('ana')
  if (joined.includes('kim')) await w.join('kim', 'studio'); else await w.person('kim')
  await w.person('pat'); await w.person('cid')
  await w.sql(`UPDATE orgs SET name=CASE id WHEN 'studio' THEN $1 ELSE $2 END`, [t.org, t.guild]); await w.sql(`UPDATE licenses SET label='仅限组织内部使用'`)
  for (const [u, name] of Object.entries(t.people)) { await w.sql(`UPDATE users SET alias=$2 WHERE id=$1`, [`user_${u}`, name]); await w.sql(`UPDATE memberships SET alias=$2 WHERE user_id=$1`, [`user_${u}`, name]) }
  // A version never changes once it is there. This is before the walk begins.
  const c = await w.admin.connect()
  try {
    await c.query('BEGIN'); await c.query('SET LOCAL session_replication_role=replica')
    for (const [id, title, payload] of [['skill', t.titles[0], { inputs: t.inputs, steps: t.steps, outputs: t.outputs }], ['judgment', t.rule, { rubric: t.rubric, pass_example: t.pass, fail_example: t.fail }], ['knowledge', t.titles[1], undefined], ['workflow', t.titles[2], undefined]] as const) await c.query(`UPDATE asset_versions SET title=$2, payload=coalesce($3,payload) WHERE asset_id=$1`, [id, title, payload ?? null])
    await c.query(`UPDATE asset_versions SET title=$1 WHERE asset_id NOT IN ('skill','judgment','knowledge','workflow')`, [t.titles[3]]); await c.query('UPDATE capability_versions SET title=$1', [t.titles[0]]); await c.query(`UPDATE asset_versions v SET author_alias=u.alias FROM users u WHERE u.id=v.author_id`); await c.query('COMMIT')
  } finally { c.release() }
}
/** Something to share, in the words of the language. */
export const pieces = (t: MadeUp) => (kind: 'skill' | 'knowledge', title: number, more: Record<string, unknown> = {}) => share(kind as Kind, { title: t.titles[title], ...(kind === 'skill' ? { payload: { inputs: t.inputs, steps: t.steps, outputs: t.outputs } } : { payload: { source: t.rule, valid_from: '2026-12-10T00:00:00+08:00', scope: t.project }, details: { statement: t.rubric, source_digest: 'a'.repeat(64) } }), ...more })

/** Signing in, connecting, joining, one's connections and saying yes. */
export async function signingIn(w: World, s: TestService, tag: Tag, t: MadeUp, show: Look): Promise<void> {
  const look = inside(show)
  const reader = readerOf(s, tag), piece = pieces(t)
  const authorize = async (name: string) => `/oauth/authorize?${new URLSearchParams({ client_id: await s.register(name, REDIRECT), redirect_uri: REDIRECT, response_type: 'code', scope: 'a2a', code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256' })}`
  // Signing in, connecting, and a form that comes back.
  const stranger = await reader(); look(await stranger.open('/'), 'start'); look(await stranger.open('/login/callback?code=x'), 'failed sign-in'); look(await stranger.open('/do/join/inv_x'), 'invited'); look(await stranger.open('/oauth/authorize?client_id=none'), 'authorization')
  const mei = await w.session('mei', 'codex', 'studio');
  const first = (await mei.confirmed('invite_member', { email: 'pat@demo.invalid', permissions: ['maintainer'] })).invitation_id as string, pat = await reader('pat')
  const asked = look(await pat.open(await authorize('')), 'consent'); look(await pat.submit(asked, { decision: 'approve', choice: 'new' }), 'consent, no name'); look(await pat.submit(asked, { decision: 'approve' }), 'consent, no choice')
  // Somebody of one organization, and somebody of none.
  const zhou = await reader('zhou'), cid = await reader('cid'); look(await zhou.open(await authorize('Claude Code')), 'consent, one organization'); const fresh = look(await cid.open(await authorize('Claude Code')), 'consent, a new organization'); look(await cid.submit(fresh, { decision: 'approve', choice: 'new' }), 'consent, the new one has no name')
  look(await pat.open(await authorize('MCP CLI Client')), 'consent of a helper'); look(await pat.open(`${await authorize('MCP CLI Client')}&agent=codex-cli`), 'consent of a named helper')
  // Joining: open, joined, connected, over.
  const door = `/do/join/${first}`, open = look(await pat.open(door), 'join'); look(await pat.submit(open, { answer: 'join' }), 'joined'); look(await pat.open('/do/join/inv_none'), 'unknown invitation')
  await w.connect('pat', 'codex', { singleOrg: 'studio' }); look(await pat.open(door), 'connected'); await w.connect('pat', 'cursor'); await w.sql(`UPDATE connections SET revoked_at=now(), status='revoked' WHERE user_id='user_pat' AND bound_org IS NOT NULL`); look(await pat.open(door), 'joined with another agent')
  const no = (await mei.confirmed('invite_member', { email: 'kim@demo.invalid' })).invitation_id as string, kim = await reader('kim'); look(await kim.submit(await kim.open(`/do/join/${no}`), { answer: 'join' }), 'joined without an agent')
  // One's connections, with each state that has words of its own.
  await w.connect('pat', 'claude_code', { singleOrg: 'studio', autoLookup: true }); await w.connect('pat', 'other', { singleOrg: 'studio', autoLookup: true }); look(await pat.open('/connections'), 'connections')
  await w.sql(`UPDATE orgs SET auto_suggest=false WHERE id='studio'`); look(await pat.open('/connections'), 'connections, not allowed'); await w.sql(`UPDATE orgs SET auto_suggest=true WHERE id='studio'`)
  const lin = await w.connect('lin', 'other', { autoLookup: true }), l = await reader('lin'), bind = `/bind/${(await lin.call('select_org', { org_id: 'studio', challenge: 'A'.repeat(43) })).binding_id}`; look(await l.submit(look(await l.open(bind), 'binding'), { decision: 'approve' }), 'bound')
  // Confirming: a list, a press, one of them, what replaced another, what ended, and nothing left.
  const own = await w.connect('ana', 'other', { singleOrg: 'studio' }), a = await reader('ana'), one = await own.call('prepare_share', piece('knowledge', 1))
  const same = await w.session('ana', 'claude_code', 'studio'); await same.call('prepare_share', piece('knowledge', 2, { audience: 'restricted', reader_ids: ['user_zhou', 'user_lin'] })); await own.call('prepare_share', piece('knowledge', 3)); await own.call('leave_question', { text: t.question, task_kind: 'subtitle_check' }); await own.call('create_org', { name: t.third })
  look(await a.open('/do'), 'what waits'); const list = look(await a.open('/confirm'), 'list'); look(await ticked(a, list, 'yes', []), 'nothing ticked'); const single = look(await a.open(`/confirm/${one.intent_id}`), 'one of them')
  look(await ticked(a, list, 'yes', [ticks(list)[0]!, 'none.x']), 'one done, one not'); look(await ticked(a, list, 'refuse', [ticks(list)[1]!]), 'one refused'); look(await a.submit(single, { decision: 'approve' }), 'done already')
  const next = await own.call('prepare_share', piece('knowledge', 4)); look(await a.submit(await a.open(`/confirm/${next.intent_id}`), { decision: 'approve' }), 'done here')
  const kept = await same.call('prepare_share', piece('knowledge', 0)); look(await a.submit(await a.open(`/confirm/${kept.intent_id}`), { decision: 'approve' }), 'agreed'); look(await a.open('/confirm'), 'list with one agreed to'); look(await a.open(`/confirm/${kept.intent_id}`), 'take it back')
  const newer = await same.call('prepare_share', piece('knowledge', 0, { applicability: { task_kinds: ['subtitle_check'], languages: ['en'], markets: ['demo'] } })); look(await a.open(`/confirm/${newer.intent_id}`), 'one beside it'); look(await a.open('/do'), 'what waits and what is kept')
  await control(w.url, 'stop-writes'); try { look(await a.open('/confirm'), 'list while all is stopped'); look(await a.open(`/confirm/${newer.intent_id}`), 'one while all is stopped') } finally { await control(w.url, 'resume-writes') }
  w.advance(25 * 60); const later = await reader('ana'); look(await later.open('/confirm'), 'list of what ended'); look(await later.open(`/confirm/${newer.intent_id}`), 'too late'); look(await later.open('/do'), 'nothing waits')
}

/** What a page says when something is over, missing, not allowed or too much, and the pages for a package and for a key. */
export async function aside(w: World, s: TestService, tag: Tag, show: Look): Promise<void> {
  const look = inside(show)
  const reader = readerOf(s, tag), web = { headers: { accept: 'text/html' } }, nobody = await reader(), m = await reader('mei'), z = await reader('zhou'), mei = await w.session('mei', 'codex', 'studio')
  look(await nobody.open('/login'), 'sign in'); look(await nobody.open('/nothing', web), 'no such page'); look(await m.open('/'), 'start, signed in'); look(await m.open('/signed-in'), 'signed in'); look(await m.open('/consent/unknown'), 'no such consent'); look(await m.open('/mcp', web), 'the address of the service'); look(await z.open('/do/people/studio'), 'not for members'); look(await z.open('/do/proposal/none'), 'no such proposal')
  const asked = await mei.call('invite_member', { email: 'guest@demo.invalid' }), path = `/confirm/${asked.intent_id}`, open = await m.open(path); look(await z.open(path), 'of somebody else'); look(await m.submit(open, { decision: 'approve', digest: 'f'.repeat(64) }), 'changed since'); look(await m.submit(open, { decision: 'approve' }, { origin: 'https://evil.invalid' }), 'from elsewhere'); look(await m.submit(open, { decision: 'approve', csrf: 'x' }), 'out of date'); look(await m.submit(open, { decision: 'deny' }), 'refused')
  look(await m.submit(await m.open('/connections'), { change: 'x' }), 'nothing chosen')
  const { export_id } = await mei.confirmed('request_export', { scope: 'all' }), file = `/exports/${export_id}`; look(await m.open(file), 'package, not ready'); await drainOutbox(w.env); const down = look(await m.open(file), 'package'); await m.submit(down, {}); look(await m.submit(down, {}), 'package, taken already'); look(await z.open(file), 'package of others')
  const { connector_id } = await mei.confirmed('create_connector', GRANT), key = look(await m.open(`/connectors/${connector_id}`), 'key'); look(await m.submit(key, {}), 'key, shown'); look(await m.submit(key, {}), 'key, shown already')
  await w.sql(`UPDATE orgs SET access_paused=true WHERE id='studio'`); look(await z.open('/do'), 'entry stopped'); look(await z.open('/do/leave/studio'), 'leaving, entry stopped'); await w.sql(`UPDATE orgs SET access_paused=false WHERE id='studio'`)
  const front = await m.open('/'); look(await m.submit(front, {}), 'signed out'); look(await m.submit(front, {}), 'signed out before')
}

/** What people decide under /do, each step up to its last page. */
export async function underDo(w: World, s: TestService, tag: Tag, t: MadeUp, show: Look): Promise<void> {
  const look = inside(show)
  const reader = readerOf(s, tag), piece = pieces(t), check = { sample: t.sample, verdict: 'pass', reasons: t.saw, blind: 'yes', holdout: 'yes' }
  const [m, a, l, z] = [await reader('mei'), await reader('ana'), await reader('lin'), await reader('zhou')], [mei, ana, lin] = [await w.session('mei', 'claude_code', 'studio'), await w.session('ana', 'claude_code', 'studio'), await w.session('lin', 'claude_code', 'studio')]
  // Inviting, one and several, with an address that is wrong, and who may do what.
  let page = look(await m.open('/do/invite/studio'), 'invite'); look(await press(m, page, 'invite', { email: 'nobody' }), 'invite, refused')
  look(await press(m, look(await press(m, page, 'invite', { email: 'eve@demo.invalid' }), 'invite, one'), 'confirm'), 'invited one'); look(await press(m, look(await press(m, page, 'invite', { email: 'gus@demo.invalid, hal@demo.invalid, not-an-address' }), 'invite, several'), 'confirm'), 'invited several')
  page = look(await m.open('/do/invite/studio'), 'invite, pending'); look(await press(m, look(await press(m, page, 'member', { member: 'user_kim', new_level: 'maintainer' }), 'permissions'), 'confirm'), 'permissions changed'); look(await press(m, page, 'member', { member: null }), 'permissions, nobody chosen')
  // A proposal for some people, sent back, sent again, accepted, checked and approved.
  const first = await submit(lin, piece('skill', 0, { audience: 'restricted', reader_ids: ['user_zhou'], reviewer_id: 'user_ana' })), at = `/do/proposal/${first.submission_id}`
  look(await l.open(at), 'own proposal'); page = look(await a.open(at), 'proposal'); look(await press(a, page, 'accept', { reason: 'password=hunter2hunter2' }), 'proposal, refused'); look(await press(a, page, 'return', { reason: t.back }), 'sent back'); look(await l.open(at), 'own proposal, sent back'); look(await l.open('/do'), 'list with one sent back')
  const second = await submit(lin, piece('skill', 0)); await submit(lin, piece('knowledge', 1)); look(await m.open('/do'), 'list of proposals')
  page = look(await press(a, await a.open(`/do/proposal/${second.submission_id}`), 'accept', { reason: t.accept }), 'accepted'); const version = new URL(page.url).pathname.replace(/\/accepted$/, '')
  look(await press(a, page, 'review', { ...check, sample: '' }), 'check, no example'); page = await a.open(version); look(await press(a, look(await press(a, page, 'review', { ...check, ...points(page) }), 'check, looked over'), 'confirm'), 'check recorded'); look(await l.open('/do'), 'list of the author'); look(await l.open(version), 'own version'); look(await z.open(version).then((p) => (p.status === 200 ? p : a.open(version))), 'version')
  page = await a.open(version); look(await press(a, page, 'approve', { reason: t.approve }), 'approved'); look(await a.open(version), 'approved version')
  const third = (await accept(ana, (await submit(lin, piece('skill', 2))).submission_id)).ref; page = look(await a.open(`/do/version/${third}/studio`), 'version to check'); look(await press(a, page, 'ahead'), 'approve ahead'); look(await press(a, await press(a, page, 'review', { ...check, ...points(page), verdict: 'fail' }), 'confirm'), 'did not pass'); look(await l.open(`/do/version/${third}/studio`), 'own version that did not pass')
  // Exports and licenses.
  page = look(await m.open('/do/exports'), 'exports'); look(await press(m, look(await press(m, page, 'ask'), 'export'), 'confirm'), 'export asked for'); page = look(await m.open('/do/licenses'), 'licenses')
  page = look(await press(m, look(await press(m, page, 'change', { do: 'create', label: t.partners, can_read: 'yes', 'purpose:internal_review': 'yes', other: 'press' }), 'license'), 'confirm'), 'license made'); look(await press(m, look(await press(m, page, 'revoke'), 'license to revoke'), 'confirm'), 'license revoked')
  // Access and recommendations.
  await put(w, 'shut@1', { scope: 'restricted', title: t.titles[3], author: 'mei' }); look(await m.open('/do/access'), 'restricted ones'); page = look(await m.open('/do/access/shut/studio'), 'access'); look(await press(m, page, 'grant', { member: 'user_zhou', purpose: t.project }), 'access, nothing chosen')
  page = look(await press(m, look(await press(m, page, 'grant', { member: 'user_zhou', 'action:read': 'yes', 'action:review': 'yes', purpose: t.project }), 'access, looked over'), 'confirm'), 'access given'); look(await press(m, page, 'revoke'), 'access taken back')
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ('studio','env-a','p','m','r1','claude_code','1.0','t','c','reported','env-a','user_mei')`)
  look(await m.open('/do/recommend'), 'capabilities'); page = look(await m.open('/do/recommend/subtitle-check/studio'), 'recommend'); look(await press(m, page, 'promote', { reason: t.approve }), 'recommend, answered')
  // Members, and leaving.
  await put(w, 'left@1', { keeper: 'kim', title: t.titles[1] }); await put(w, 'left2@1', { keeper: 'kim', title: t.titles[2] }); page = look(await m.open('/do/people/studio'), 'people'); look(await press(m, page, 'remove', { member: null }), 'remove, nobody chosen')
  page = look(await press(m, look(await press(m, page, 'remove', { member: 'user_kim' }), 'remove'), 'confirm'), 'removed'); look(await press(m, page, 'assign'), 'keeper, nobody chosen'); look(await press(m, look(await press(m, page, 'assign', { all: 'user_ana' }), 'keeper'), 'confirm'), 'keeper chosen')
  // What somebody told the team of A2A.FUN, with every way it can go, and what an owner decides about it.
  w.env.platformFeedback = 'on'; look(await m.open('/do'), 'list with a choice for the owner'); look(await m.open('/connections'), 'connections of an owner'); look(await l.open('/do/platform'), 'nothing told')
  const teller = await w.connect('lin', 'other', { singleOrg: 'studio' }), says = (text: string, more: object = {}) => teller.call('send_platform_feedback', { kind: 'problem', text, ...more }), answer = (id: string, what: string, note: string | null = null, task: string | null = null) => w.sql('SELECT desk_answer(ARRAY[$1],$2,$3,$4)', [id, what, note, task])
  const told = async (text: string, more: object = {}) => { const p = await l.submit(await l.open(`/confirm/${(await says(text, more)).intent_id}`), { decision: 'approve' }); return { p, id: (await w.sql('SELECT report_id AS id FROM platform_reports WHERE text=$1', [text]))[0].id as string } }
  const heard = await told(t.saw, { expected: t.accept }); look(heard.p, 'told'); await answer(heard.id, 'more_needed', t.ask); look(await l.open(`/confirm/${(await says(`${t.more} skill@1`, { kind: 'idea', expected: t.steps, again_of: heard.id })).intent_id}`), 'to be told')
  const live = await told(t.back, { kind: 'security' }); await answer(live.id, 'planned', null, '2026-W52-S1'); await answer(live.id, 'released', t.approve); const no = await told(t.sample); await answer(no.id, 'declined', t.back); const works = await told(t.approve); await answer(works.id, 'planned', null, '2026-W52-1'); await answer(works.id, 'released'); await told(t.partners)
  page = look(await l.open('/do/platform'), 'what was told'); const token = /name="csrf" value="([^"]+)"/.exec(page.text)![1]!, does = (id: string, step: string) => l.open('/do/platform', { method: 'POST', body: new URLSearchParams({ csrf: token, report: id, step }) })
  look(await does(heard.id, 'works'), 'told, nothing to try'); await does(live.id, 'still_wrong'); await does(works.id, 'works'); look(await does(no.id, 'withdraw'), 'told, taken back'); look(await l.open('/do'), 'list with what was told')
  await w.sql(`UPDATE orgs SET platform_feedback=false WHERE id='studio'`); look(await m.open('/connections'), 'connections of an owner who said no'); await w.sql(`UPDATE orgs SET platform_feedback=true WHERE id='studio'`)
  // A request to one colleague, from both sides: the owner's switch, the press, every answer, changed and taken back.
  await w.sql(`UPDATE orgs SET ask_colleagues=true WHERE id='studio'`); look(await m.open('/connections'), 'connections of an owner who lets members ask'); look(await l.open('/connections'), 'connections where asking is allowed')
  const asking = async (text: string, more: object = {}) => { const p = look(await l.submit(look(await l.open(`/confirm/${(await teller.call('ask_colleague', { to: 'user_zhou', text, ...more })).intent_id}`), 'to be asked'), { decision: 'approve' }), 'asked'); return { p, at: `/do/request/${(await w.sql('SELECT request_id AS id FROM requests WHERE text=$1', [text]))[0].id as string}` } }
  const wish = (await asking(t.ask, { answer_by: '2026-12-30' })).at; look(await z.open('/do'), 'list with a request'); look(await l.open(wish), 'own request'); page = look(await z.open(wish), 'request'); look(await press(z, page, 'answer', { outcome: 'answered' }), 'request, nothing written'); look(await press(z, page, 'answer', { outcome: 'agreed', text: t.more }), 'request answered')
  look(await l.open('/do'), 'list with an answer to it'); look(await l.open(wish), 'own request, answered'); look(await press(z, await z.open(wish), 'answer', { outcome: 'other_person', name: 'user_ana' }), 'request, somebody else'); look(await l.open(wish), 'own request, changed')
  look(await press(l, look(await press(l, await l.open(wish), 'withdraw'), 'request to take back'), 'confirm'), 'request taken back')
  const typed = (await asking(t.more)).at.slice('/do/request/'.length), zed = await w.connect('zhou', 'other', { singleOrg: 'studio' }), filled = await zed.call('send_reply', { to: 'request', id: typed, version: 1, outcome: 'declined', text: t.back }); look(await z.submit(look(await z.open(`/confirm/${filled.intent_id}`), 'answer filled in'), { step: 'yes' }), 'answer pressed')
  // A question, from both sides.
  const question = (await (await w.session('lin', 'claude_code', 'studio')).confirmed('leave_question', { task_kind: 'burn_in', text: t.question })).question_id as string, path = `/do/question/${question}`; look(await l.open(path), 'own question'); page = look(await a.open(path), 'question')
  page = look(await press(a, page, 'claim'), 'question taken'); look(await press(a, page, 'answer', { outcome: 'other_name', ref: 'skill@1', name: t.titles[3], text: null }), 'answer, refused'); look(await press(a, look(await press(a, page, 'ask', { text: t.ask }), 'asked back, looked over'), 'confirm'), 'asked back'); look(await l.open(path), 'own question, asked back'); look(await press(l, look(await press(l, await l.open(path), 'add', { text: t.more }), 'more about it'), 'confirm'), 'added'); look(await a.open(path), 'question, added to')
  look(await a.open('/do'), 'list with a question'); look(await l.open('/do/leave/studio'), 'leave'); look(await press(l, await l.open('/do/leave/studio'), 'leave'), 'left')
  // Closing: alone in it, and from there back into use. Then what an owner sees where others belong to it.
  await w.person('sol'); await w.sql(`INSERT INTO orgs(id,name,created_by) VALUES ('solo',$1,'user_sol')`, [t.guild]); await w.join('sol', 'solo', ['member', 'maintainer', 'owner']); const sol = await reader('sol'), end = '/do/close/solo'
  look(await sol.open('/do/leave/solo'), 'leave, alone'); look(await press(sol, look(await sol.open(end), 'close'), 'close'), 'close, refused'); page = look(await press(sol, await sol.open(end), 'close', { days: '30' }), 'close, looked over'); look(await press(sol, page, 'confirm', { days: '30' }), 'closing')
  look(await sol.open(end), 'cancel closing'); page = look(await press(sol, await sol.open(end), 'cancel'), 'closing cancelled'); look(await press(sol, page, 'resume'), 'used again'); look(await m.open('/do/close/studio'), 'close, with others')
  // A report.
  const user = await w.session('zhou', 'claude_code', 'studio'), { use_id } = await user.call('report_use', { explicit: true, ref: 'asset:skill@1', purpose: 'internal_production', task_alias: 'episode_7' }), { issue_id } = await user.call('give_feedback', { use_id, note: t.more, issue_type: 'missed_overlap' })
  look(await m.open(`/do/report/${issue_id}`), 'report'); look(await m.open('/do'), 'list with a report')
  w.advance(8 * 24 * 60); for (const u of ['ana', 'mei']) look(await (await reader(u)).open('/do'), `list of ${u} a week later`)
}

/** Asks for something and looks at the page for it. `parts` are what stands there in English. */
export type Ask = (who: Session, op: string, input: object, ...parts: string[]) => Promise<any>
/** The confirm page of every operation that needs a yes, and of every form that such a page has. */
export async function previews(w: World, look: Ask): Promise<void> {
  await byColleague(w); await w.sql(`UPDATE orgs SET name='Demo studio' WHERE id='studio'`)
  for (const u of ['ana', 'bo']) await w.join(u, 'studio', ['member', 'maintainer']); await w.join('kim', 'studio')
  const at = (u: string) => w.session(u, 'claude_code', 'studio'), [mei, ana, bo, lin, zhou] = [await at('mei'), await at('ana'), await at('bo'), await at('lin'), await at('zhou')]
  const go = async (who: Session, op: string, input: object, ...parts: string[]) => { const asked = await look(who, op, input, ...parts); await who.approve(asked.intent_id); return who.call(op === 'prepare_share' ? 'commit_share' : op, op === 'prepare_share' ? { intent_id: asked.intent_id } : {}, op === 'prepare_share' ? {} : { intentId: asked.intent_id }) }

  await look(lin, 'create_org', { name: 'Export allowed' }, 'Create an organization', '<dt>Organization name</dt><dd>Export allowed</dd>', 'Can be read and changed within the organization. Export is not allowed')
  await look(mei, 'invite_member', { email: 'new@demo.invalid', permissions: ['maintainer'] }, 'Invite a member', '<dt>Valid for (hours)</dt><dd>72</dd>', '<li>Maintainer</li>', 'No message is sent.')
  await w.person('ned'); const { invitation_id } = await mei.confirmed('invite_member', { user_id: 'user_ned' }), joining = ['Accept an invitation', '<dt>Organization</dt><dd>Demo studio</dd>', '<dt>Invited by</dt><dd>mei</dd>', '<dt>Address of the inviter</dt><dd>mei@demo.invalid</dd>', '<li>Member</li>', '<dt>Invitation expires</dt><dd>27 Dec 2026, 16:00']
  await look(await w.connect('ned'), 'accept_invite', { invitation_id }, ...joining, 'After that you can choose it in a new session.')
  await w.join('ned', 'guild'); const fixed = await w.connect('ned', 'other', { singleOrg: 'guild' }); await look(fixed, 'accept_invite', { invitation_id }, ...joining, 'To use this organization, connect again in the agent afterwards')
  await w.sql('UPDATE connections SET bound_org=NULL WHERE id=$1', [fixed.principal.connectionId]); await look(fixed, 'accept_invite', { invitation_id }, ...joining, 'the connection that asked always uses it from then on. Automatic lookup stays off.')
  await look(mei, 'set_member_permissions', { user_id: 'user_lin', permissions: ['owner'] }, 'Current permissions', 'New permissions', 'agents can go on')
  await look(mei, 'assign_maintainer', { type: 'asset', id: 'skill', user_id: 'user_ana' }, '<dt>Maintainer from now on</dt><dd>ana</dd>', 'Versions and history stay as they are.'); await look(mei, 'remove_member', { user_id: 'user_zhou' }, '<dt>Member to remove</dt><dd>zhou</dd>', 'ends at once. Versions already accepted are kept. What they have already read, copied or downloaded cannot be taken back.')
  await look(lin, 'leave_org', { org_id: 'studio' }, 'Leave an organization', 'Versions you can download first', '<dt>Version</dt><dd>skill@1</dd>', 'Your access to this organization ends at once. Versions already accepted are kept and go on showing your name. What you sent is kept too: feedback, issue records, results of follow-ups, notes on workflow checks, and results of trying out a method. Questions you left, and your proposals that nobody has accepted yet, are withdrawn, and their text is erased. Notes you wrote when you looked at old work again are erased. What you', 'After you leave you cannot')
  await mei.call('set_org_controls', { exports_paused: true })
  await look(mei, 'set_org_controls', { exports_paused: false, auto_suggest: true }, 'Pause exports: on', 'Pause exports: off', 'Automatic lookup by members: on', 'Takes effect as soon as you confirm.')
  await go(mei, 'set_org_controls', { exports_paused: false, auto_archive: true }, 'still waiting will be archived automatically too')
  await look(mei, 'request_org_closure', { keep_days: 30 }, 'Nothing is deleted right after you confirm.', 'members can no longer read the content, and the service operator deletes it', 'backups are kept for 30 days at most', '<li>Unused invitations</li>')
  await go(mei, 'manage_license', { action: 'create', license_id: 'new-license', label: 'Teaching', purposes: ['internal_review', 'teaching'], can_read: true, can_modify: true, valid_until: '2027-06-01T00:00:00Z' }, 'Create a license', '<dd>Added: Teaching</dd>', '<li>Internal review</li><li>teaching</li>', '<dt>Reading allowed</dt><dd>Added: Yes</dd>', 'Added: 1 Jun 2027, 08:00 (UTC+8, Singapore time)')
  w.env.keepDocuments = true
  const suppliers = ['Item,Phone', ...['Crates', 'Tape', 'Film'].map((x, i) => `${x},+65 6123 456${i}`)].join('\n'), kept = await go(mei, 'keep_document', { title: 'Suppliers', about: 'Whom to call', task_kinds: ['buying'], text: suppliers, rows: 3, told: ['contacts'], person_said_yes: true }, 'Keep “Suppliers” for everybody?', '<th scope="row">Crates</th><td>+65 6123 4560</td>', 'phone numbers or mail addresses in 3 rows', 'Colleagues see it at once')
  await look(mei, 'keep_document', { ref: kept.ref, edits: [{ old: 'Tape,+65 6123 4561', new: 'Tape,+65 6123 4999' }], person_said_yes: true }, 'Change “Suppliers”?', '+65 6123 4561 becomes <strong>+65 6123 4999</strong>')
  delete w.env.keepDocuments
  await look(mei, 'manage_license', { action: 'update', license_id: 'new-license', valid_until: null }, 'Allow more under a license', '08:00 (UTC+8, Singapore time) changes to No end date', 'Takes effect for every version under this license')
  await look(mei, 'grant_access', { asset_id: 'skill', user_id: 'user_zhou', actions: ['read', 'download'], purpose: 'share' }, '<dt>Member</dt><dd>zhou</dd>', '<li>Read</li><li>Download</li>', '<dt>Purpose</dt><dd>share</dd>', 'All versions', 'No end date')

  // Sharing: complete and new, for chosen people, unfinished, and a change to what exists.
  const inEnglish = (kind: 'skill' | 'knowledge') => ({ ...share(kind), title: `Example ${kind}`, ...(kind === 'skill' ? { payload: { inputs: 'two spans', steps: 'compare them', outputs: 'overlap or not' } } : { payload: { source: 'Delivery specs', valid_from: '2026-12-10T00:00:00+08:00', scope: 'org' }, details: { statement: 'The frame rate is 25', source_digest: 'a'.repeat(64) } }) })
  await look(lin, 'prepare_share', inEnglish('skill'), 'Submit a proposal', '<dt>Purpose</dt><dd>Share</dd>', '<dt>Type</dt><dd>Skill</dd>', 'Everyone in the organization', 'You and the maintainers', 'All of it is new. It is listed below.', '<code>{"type":"boolean"}</code>', '<li>Chinese</li>')
  await look(lin, 'prepare_share', { ...inEnglish('knowledge'), audience: 'restricted', reader_ids: ['user_zhou'], reviewer_id: 'user_ana' }, 'Only people who were given access', '<li>zhou</li>', '<dd>You and ana</dd>', '<dt>Scope</dt><dd>org</dd>', '10 Dec 2026, 00:00 (UTC+8, Singapore time)')
  await look(lin, 'prepare_share', { ...inEnglish('skill'), title: 'Unfinished', details: { ...complete.skill.details, search_words: ['caption\u2060'] }, origin: undefined, reviewer_id: 'user_ana' }, '<dt>Still missing</dt>', 'You, ana and the maintainers', 'Incomplete. It must be completed before review', 'We cannot verify which organization the content comes from')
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
  await look(mei, 'set_connector_state', { connector_id: c.id, action: 'revoke' }, 'it is revoked for good'); await look(mei, 'suspend_version', { ref: 'skill@1', reason: 'wrong_content' }, 'can no longer use it')
  await mei.call('register_experiment', EXPERIMENT); await register(mei, 'clip-one'); await look(mei, 'mark_contamination', { experiment_id: 'exp', opportunity_id: 'clip-one', reason: 'Heard of the other group' }, '<dt>Pilot task</dt>', 'which cannot be undone')
  await look(mei, 'request_export', { scope: 'all' }, 'Everything that may be exported', '<dt>Skill</dt>', 'No data that can be calculated'); await look(mei, 'request_export', { scope: { kinds: ['knowledge', 'skill'], exclude: ['skill@1'] } }, '<dt>Knowledge</dt><dd>2</dd>', '<dt>Shared tables</dt><dd>1</dd>', 'You chose to leave it out')
  await look(mei, 'erase_document', { ref: kept.ref }, '<dd>Suppliers</dd>', '<dt>Rows</dt><dd>3</dd>', 'Nothing brings it back.')
  // A question without a method: left, asked back with an addition, and answered.
  w.env.orgLearning = 'on'
  const asks = { task_kind: 'dubbing', text: 'Do we keep the text on screen?' }, everyone = '<dt>Who can see it</dt><dd>You and the maintainers and owners of this organization</dd>'
  // What goes to the team of A2A.FUN stands on a page of its own kind.
  w.env.platformFeedback = 'on'; const words = { kind: 'problem', text: 'The page stayed empty.' }, told = await go(lin, 'send_platform_feedback', { ...words, expected: 'A list of methods.' }, 'Tell the A2A.FUN team', '<strong>Problem</strong>', 'The page stayed empty.', 'What should have happened', 'not to your organization <strong>Demo studio</strong>', 'The kind of agent goes along: Claude Code', 'the team gets it only after your yes', 'Confirm and send it to the A2A.FUN team')
  await look(lin, 'send_platform_feedback', { kind: 'idea', text: 'Demo studio wants more room.', again_of: told.report_id }, '<strong>Idea</strong>', 'Goes with your feedback of', 'The text holds your name, that of your organization, or an internal number.')
  await look(zhou, 'leave_question', { ...asks, audience: 'owners', about_ref: 'skill@1' }, '<dd>You and the owners of this organization</dd>', '<dt>About this version</dt>'); const { question_id } = await go(zhou, 'leave_question', asks, 'Leave a question for the maintainers or owners', '<dt>Question (exact text)</dt><dd>Do we keep the text on screen?</dd>', everyone, 'Your name is not shown', 'If you do not confirm, it is erased when the time above runs out.'), q = { question_id, version: 1 }
  await go(ana, 'handle_question', { ...q, action: 'ask', text: 'Which language?' }, 'Deal with a question of a member', '<dd>Ask the person for more</dd>', '<dt>What you wrote</dt><dd>Which language?</dd>', 'Whoever asked, and the maintainers and owners'); await go(zhou, 'leave_question', { question_id, text: 'Thai' }, '<dt>Your question so far</dt>', everyone)
  await w.sql(`UPDATE orgs SET ask_colleagues=true WHERE id='studio'`); const { request_id } = await go(lin, 'ask_colleague', { to: 'zhou', text: 'Can you lend us the red light?', answer_by: '2026-12-30' }, 'Send this to <strong>zhou</strong>?', '<dt>What is asked (exact text)</dt><dd>Can you lend us the red light?</dd>', '<dt>Answer wished by</dt><dd>30 Dec 2026', 'Only you and this colleague can see it, owners and maintainers cannot', 'Your colleague sees your name', 'Not now')
  await look(zhou, 'answer_request', { request_id, version: 1, outcome: 'agreed', text: 'Yes, on Friday' }, 'Answer what a colleague asks of you', '<dd>I agree</dd>', '<dd>Yes, on Friday</dd>', 'becomes no rule of the organization'); await look(zhou, 'answer_request', { request_id, version: 1, outcome: 'other_person', name: 'bo' }, '<dd>Somebody else should be asked: bo</dd>', 'Nothing is passed on')
  const like = await go(lin, 'leave_question', asks); await look(ana, 'handle_question', { ...q, version: 3, action: 'merge', with_question_id: like.question_id, text: 'The same' }, 'Dealt with together', 'does not learn that somebody else asked too'); await look(ana, 'handle_question', { ...q, version: 3, action: 'erase' }, '<dd>Erase the text</dd>', 'cannot be restored')
  for (const [outcome, said] of [['already_answered', 'There is a method: '], ['condition_corrected', 'The conditions were corrected: ']]) await look(ana, 'handle_question', { ...q, version: 3, action: 'answer', outcome, ref: 'skill@1' }, `<dt>Result</dt><dd>${said}`); await look(ana, 'handle_question', { ...q, version: 3, action: 'answer', outcome: 'condition_corrected' }, 'A correction has been proposed and is not approved yet.')
  for (const [outcome, said] of [['conflict', 'The evidence contradicts itself.'], ['no_conclusion', 'There is no method for this yet.']]) await look(ana, 'handle_question', { ...q, version: 3, action: 'answer', outcome, text: 'Two rules' }, said!)
}
/** Those that `previews` has to show. */
/** A prepared approval has a page of its own, /do/ready/<id>, which one-press.test.ts opens. */
export const CONFIRMED: string[] = allOps.filter((o) => o.confirm && !isPrepared(o.name)).map((o) => o.name)
