/** What waits for a person, asked in the conversation: all of it, each once, only theirs, and asking changes nothing. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startTestService } from '#service/testing.ts'
import { accept, share, submit } from './assets-fixtures.ts'
import { toolbox } from '#service/tools.ts'
import { allOps } from '#domain/registry.ts'
import { rejects, world, type Session, type World } from '../harness.ts'

type Page = { total: number | null; complete: boolean; has_more: boolean; next_cursor?: string; items: { kind: string; ref: string; group: string; duty: string; title: string; why: string }[]; counts: object | null; confirmations?: { count: number } }
const ask = async (s: Session, input = {}): Promise<Page> => { const r = await s.raw('list_waiting', input); return { ...r.data as Page, ...(r.next_cursor ? { next_cursor: r.next_cursor } : {}) } }
/** Every page of it, one after the other. */
const all = async (s: Session, input = {}): Promise<Page['items']> => { const out: Page['items'] = []; for (let p = await ask(s, input); ; p = await ask(s, { ...input, cursor: p.next_cursor })) { out.push(...p.items); if (!p.has_more) return out } }
const offer = (s: Session, title: string, more = {}) => submit(s, share('skill', { title, export_allowed: false, origin: undefined, ...more }))
const on = (w: World, who: string, org = 'studio') => w.connect(who, 'other', { singleOrg: org })
/** All that asking could have changed. */
const traces = async (w: World): Promise<unknown> => Promise.all(['submissions', 'asset_versions', 'confirmations', 'issues', 'questions', 'reviews', 'feedback', 'attention_told'].map((t) => w.sql(`SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM ${t} x`)))

test('24 of them come as 20 and 4, none twice and none missing, and what is decided first comes first', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), made: string[] = []
  const before = (await all(mei)).map((x) => x.ref)
  for (let i = 0; i < 24; i++) made.push((await offer(lin, i % 2 ? '同名方法' : `方法 ${i}`, { payload: { ...(share('skill')['payload'] as object), steps: `第 ${i} 种做法` } })).submission_id)
  const named = (await offer(lin, '请你检查这一份', { reviewer_id: 'user_mei', payload: { ...(share('skill')['payload'] as object), steps: '最后一种做法' } })).submission_id
  const first = await ask(mei); assert.equal(first.items.length, 20); assert.equal(first.total, before.length + 25); assert.equal(first.has_more, true)
  assert.deepEqual([first.items[0]!.ref, first.items[0]!.group, first.items[0]!.duty], [named, 'decide', 'yours'])
  const got = (await all(mei)).map((x) => x.ref); assert.equal(new Set(got).size, got.length); assert.deepEqual([...made, named].filter((id) => !got.includes(id)), [])
  const mine = await ask(mei, { view: 'decisions', limit: 1 }); assert.deepEqual([mine.total, mine.items.map((x) => x.ref), mine.has_more], [1, [named], false])
  assert.ok((await all(mei)).filter((x) => made.includes(x.ref)).every((x) => x.duty === 'can_help'), 'any maintainer may take it, so nobody is told that it is theirs')
  // Whoever submitted them sees them as theirs, with somebody else now.
  const own = (await all(lin)).filter((x) => made.includes(x.ref)); assert.equal(own.length, 24); assert.ok(own.every((x) => x.group === 'waiting')); assert.equal((await ask(lin, { view: 'decisions' })).total, 0)
})

test('asking changes nothing, over either of two connections, and uses up no reminder', async () => {
  const w = await world(), lin = await on(w, 'lin'), one = await on(w, 'mei'), two = await on(w, 'mei'); await offer(lin, '等着的提案')
  const { offer: once, ...a } = await ask(one) as Page & { offer?: object }, before = await traces(w); assert.ok(once, 'said with the first answer only, see reminders.test.ts'); assert.deepEqual(await ask(two), a); await ask(one, { view: 'decisions' }); assert.deepEqual(await traces(w), before)
  await w.sql(`UPDATE orgs SET auto_suggest=true`); assert.ok((await two.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).attention, 'the reminder is still there')
  assert.deepEqual((await ask(one)).items, a.items, 'and asked again after it, all is still said')
})

test('one organization at a time: a cursor is good for one person, one organization and one way of asking, and nothing is read after leaving', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), zhou = await on(w, 'zhou')
  for (let i = 0; i < 3; i++) await offer(lin, '同名方法', { payload: { ...(share('skill')['payload'] as object), steps: `做法 ${i}` } })
  const { next_cursor: cursor } = await ask(mei, { limit: 1 }); assert.ok(cursor)
  for (const [s, input] of [[lin, {}], [zhou, {}], [mei, { view: 'decisions' }]] as const) await rejects(ask(s, { ...input, cursor }), 'INVALID')
  await w.join('mei', 'guild', ['member', 'maintainer']); const there = await on(w, 'mei', 'guild'); await rejects(ask(there, { cursor }), 'INVALID')
  const here = new Set((await all(mei)).map((x) => x.ref)); assert.ok((await all(there)).every((x) => !here.has(x.ref)))
  await rejects(ask(await w.connect('mei')), 'ORG_NOT_SELECTED')
  await w.sql(`UPDATE memberships SET status='removed', ended_at=now() WHERE org_id='studio' AND user_id='user_lin'`); await assert.rejects(ask(lin))
})

test('what a person may not see leaves no trace, neither in the number nor in the words', async () => {
  const w = await world(), lin = await on(w, 'lin'), kim = (await w.join('kim', 'studio'), await on(w, 'kim')), empty = (await ask(kim), await ask(kim))
  assert.deepEqual([empty.total, empty.complete, empty.items], [0, true, []])
  const local = await w.session('lin', 'claude_code', 'studio'); await offer(local, '只给周看', { audience: 'restricted', reader_ids: ['user_zhou'] }); await offer(lin, '等维护人看')
  assert.deepEqual(await ask(kim), empty)
})

test('previews are counted and nothing more: not those that ran out, were refused, belong elsewhere or are somebody else\'s', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), ready = (title: string) => lin.call('prepare_share', share('skill', { title, export_allowed: false, origin: undefined, payload: { ...(share('skill')['payload'] as object), steps: title } }))
  await ready('甲的做法'); const gone = await ready('乙的做法'); await lin.call('cancel_share', { intent_id: gone.intent_id })
  const p = await ask(lin); assert.equal(p.confirmations?.count, 1); assert.doesNotMatch(JSON.stringify(p), /甲的做法|乙的做法/); assert.equal((await ask(mei)).confirmations, undefined)
  w.advance(60 * 25); assert.equal((await ask(lin)).confirmations, undefined)
})

test('sources that hold more than one screen of the page are read to their end', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), keeper = await w.session('mei', 'claude_code', 'studio'), made: string[] = []
  for (let i = 0; i < 60; i++) made.push((await offer(lin, `提案 ${i}`, { payload: { ...(share('skill')['payload'] as object), steps: `做法 ${i}` } })).submission_id)
  for (const id of made.splice(0, 12)) made.push((await accept(keeper, id)).ref)
  const p = await ask(mei, { limit: 50 }); assert.equal(p.complete, true); const got = (await all(mei, { limit: 50 })).map((x) => x.ref); assert.deepEqual(made.filter((x) => !got.includes(x)), []); assert.equal(p.total, got.length)
})

test('an ordinary client finds it in its list and gets the same answer', async () => {
  const w = await world(), s = await startTestService(w)
  try {
    const { accessToken } = await s.authorize({ user: 'mei', clientName: 'Claude', singleOrg: 'studio' }), c = new Client({ name: 'agent', version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(s.config.mcpResource), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }) as Parameters<Client['connect']>[0])
    assert.ok((await c.listTools()).tools.some((t: { name: string }) => t.name === 'list_waiting')); const r = await c.callTool({ name: 'list_waiting', arguments: {} }) as { isError?: boolean; structuredContent?: { data: Page } }
    assert.ok(!r.isError, JSON.stringify(r).slice(0, 400)); await c.close()
  } finally { await s.close() }
})

/** Copies of a seeded version, to have many of them at once. */
const copies = async (w: World, n: number, status: string, tag: string) => { await w.sql(`INSERT INTO assets(org_id,asset_id,kind,maintainer_id) SELECT 'studio','${tag}-'||g,'skill','user_mei' FROM generate_series(1,${n}) g`)
  await w.sql(`INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,payload,digest,applicability,status,verified_at) SELECT v.org_id,'${tag}-'||g,1,v.kind,'${tag} '||g,v.author_id,v.author_alias,'org',v.rights,v.license_id,v.payload,'d-${tag}-'||g,v.applicability,'${status}',$1 FROM (SELECT * FROM asset_versions WHERE org_id='studio' AND kind='skill' AND status='verified' AND scope='org' LIMIT 1) v, generate_series(1,${n}) g`, [w.clock]) }
/** Reports on them that are dealt with, or `open`. */
const issue = (w: World, id: string, target: string, more = '') => w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity) VALUES ('studio','${id}','asset','${target}',1,'${more || 'quality'}','normal')`)
const used = (w: World, from: number, to: number, tag: string, days: number) => w.sql(`INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose,created_at) SELECT 'studio','u-${tag}-'||g,'asset','${tag}-'||g,1,'user_kim','c','other','t','internal_production',$1 FROM generate_series(${from}::int,${to}::int) g`, [new Date(w.clock.getTime() - days * 86_400_000)])

test('a stopped version is named, however many others were used since; beyond what is looked at, the answer says that it is not complete', async () => {
  const w = await world(); await w.join('kim', 'studio'); const kim = await on(w, 'kim'); await copies(w, 1, 'suspended', 'halt'); await copies(w, 2000, 'verified', 'fine')
  await used(w, 1, 1, 'halt', 30); await used(w, 1, 60, 'fine', 1); const p = await ask(kim); assert.deepEqual([p.total, p.complete, p.items.map((x) => x.ref)], [1, true, ['asset:halt-1@1']])
  await used(w, 61, 2000, 'fine', 1); const q = await ask(kim); assert.deepEqual([q.total, q.counts, q.complete], [null, null, false])
  const week = await kim.call('weekly_summary', {}); assert.deepEqual([week.waits.total, week.quiet], [null, false], 'the summary of the week does not say that nothing waits either')
})

test('of 501 follow-ups that are due, a maintainer finds the one they promised themselves', async () => {
  const w = await world(), mei = await on(w, 'mei'); await w.join('bo', 'studio'); await copies(w, 501, 'verified', 'f'); const alias = async (u: string) => (await w.sql(`SELECT alias FROM memberships WHERE org_id='studio' AND user_id=$1`, [u]))[0]!['alias']
  await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,status,resolution,follow_up_by,watch_until,closed_at) SELECT 'studio','i-'||lpad(g::text,4,'0'),'asset','f-'||g,1,'quality','normal','closed','改过了',CASE WHEN g=501 THEN $1 ELSE $2 END,$3::timestamptz-(502-g)*interval '1 minute',$3::timestamptz-interval '5 days' FROM generate_series(1,501) g`, [await alias('user_mei'), await alias('user_bo'), w.clock])
  const all501 = await all(mei); assert.deepEqual(all501.filter((x) => x.kind === 'follow_up').map((x) => x.ref), ['i-0501']); assert.equal((await ask(mei)).complete, true)
  await w.sql(`UPDATE memberships SET status='removed', ended_at=now() WHERE org_id='studio' AND user_id='user_bo'`); assert.equal((await ask(mei)).complete, false, 'now all of them are for whoever maintains it, and not all were looked at')
})

test('a list that changed between two pages is asked for again, not gone on with', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), keeper = await w.session('mei', 'claude_code', 'studio'), one = async (i: number) => (await offer(lin, `方法 ${i}`, { payload: { ...(share('skill')['payload'] as object), steps: `做法 ${i}` } })).submission_id as string
  const ids: string[] = []; for (let i = 0; i < 6; i++) { ids.push(await one(i)); w.advance(1) }
  const first = await ask(mei, { limit: 3 }); ids.push(await one(6)); assert.equal((await ask(mei, { limit: 3, cursor: first.next_cursor })).items.length, 3, 'something new further on changes nothing before')
  await accept(keeper, first.items.find((x) => ids.includes(x.ref))!.ref); await rejects(ask(mei, { limit: 3, cursor: first.next_cursor }), 'INVALID')
  const now = (await all(mei, { limit: 3 })).map((x) => x.ref); assert.equal(ids.filter((id) => now.includes(id)).length, 6)
})

test('where whoever looked after something has left, it is said that it is not settled who decides', async () => {
  const w = await world(), zhou = await on(w, 'zhou'), lin = await on(w, 'lin'); await copies(w, 1, 'verified', 'alone'); await w.join('ana', 'studio', ['member', 'maintainer', 'owner']); const ana = await on(w, 'ana')
  await w.sql(`UPDATE assets SET maintainer_id='user_zhou' WHERE asset_id='alone-1'`); await w.sql(`UPDATE asset_versions SET held_at=$1, first_use_at=$1 WHERE asset_id='alone-1'`, [w.clock]); const it = async () => (await all(ana)).find((x) => x.ref === 'alone-1@1')!
  assert.deepEqual([(await it()).group, (await it()).duty], ['act', 'can_help']); await w.sql(`UPDATE memberships SET status='removed', ended_at=now() WHERE org_id='studio' AND user_id='user_zhou'`)
  assert.deepEqual([(await it()).group, (await it()).duty], ['act', 'unclear']); assert.match((await it()).why, /确认由谁负责/); assert.ok(!(await ask(ana, { view: 'decisions' })).items.some((x) => x.ref === 'alone-1@1')); void zhou; void lin
})

test('found in the words people use, and nothing of the rest needs it', async () => {
  const names = (ops: typeof allOps, query: string) => (toolbox(ops, 'https://api.a2a.example').find({ query }) as { matches: { name: string }[] }).matches.map((m) => m.name), without = allOps.filter((o) => o.name !== 'list_waiting')
  for (const q of ['等我处理', '有什么等我处理的', '今天有哪些事需要我决定', '我的待办', 'what is waiting for me', 'what do I have to decide today']) assert.equal(names(allOps, q)[0], 'list_waiting', q)
  for (const q of ['邀请同事', '等我们发布以后再说', 'invite a colleague', 'answer a question']) assert.ok(!names(allOps, q).includes('list_waiting'), q)
  assert.ok(!names(without, '等我处理').includes('list_waiting'))
  // Taken out again: the page, the notice, the questions and the summary go on as before.
  const w = await world(), s = await startTestService(w, { ops: without }), lin = await on(w, 'lin'), mei = await on(w, 'mei'); await offer(lin, '等着的提案')
  try {
    const { accessToken } = await s.authorize({ user: 'mei', clientName: 'Claude', singleOrg: 'studio' }), c = new Client({ name: 'agent', version: '1' }); await c.connect(new StreamableHTTPClientTransport(new URL(s.config.mcpResource), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }) as Parameters<Client['connect']>[0])
    const { tools } = await c.listTools(); assert.ok(!tools.some((t: { name: string }) => t.name === 'list_waiting') && tools.some((t: { name: string }) => t.name === 'list_submissions'))
    const read = async (tool: string) => { const r = await c.callTool({ name: 'run_read_tool', arguments: { tool, arguments_json: '{}' } }) as { isError?: boolean }; return !r.isError }
    assert.deepEqual([await read('weekly_summary'), await read('list_questions'), await read('list_waiting')], [true, true, false]); await c.close()
  } finally { await s.close() }
  await w.sql(`UPDATE orgs SET auto_suggest=true`); assert.ok((await mei.call('suggest_assets', { task_kind: 'subtitle_check', explicit: true })).attention)
})

test('every source of it, for a maintainer and for a member: each stands where it belongs, and what the member may not deal with is not there', async () => {
  const w = await world(), lin = await on(w, 'lin'), mei = await on(w, 'mei'), keeper = await w.session('mei', 'claude_code', 'studio'); await w.join('ana', 'studio', ['member', 'maintainer']); await w.join('kim', 'studio'); const ana = await w.session('ana', 'codex', 'studio'), kim = await on(w, 'kim')
  const make = async (title: string, more = {}) => (await offer(lin, title, { payload: { ...(share('skill')['payload'] as object), steps: title }, ...more })).submission_id as string, taken = async (title: string) => (await accept(keeper, await make(title))).ref as string
  const judge = (s: Session, ref: string, verdict: string) => s.confirmed('record_review', { target: `asset:${ref}`, sample_digest: 'one', rubric_ref: 'judgment@1', verdict, hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: verdict }], reasons: '逐条核对过。' })
  const offered = await make('等决定'), named = await make('点名检查', { reviewer_id: 'user_mei' }), returned = await make('要退回'), check = await taken('等检查'), ready = await taken('可以批准'), failed = await taken('没通过')
  await keeper.call('resolve_submission', { submission_id: returned, expected_version: 1, decision: 'return', reason: '请写明适用条件' }); for (const s of [ana, keeper]) { await judge(s, ready, 'pass'); await judge(s, failed, 'fail') }
  await copies(w, 5, 'verified', 'c'); await copies(w, 1, 'suspended', 'halt'); await w.sql(`UPDATE asset_versions SET held_at=$1, first_use_at=$1 WHERE asset_id='c-1'`, [w.clock]); await issue(w, 'clash', 'c-2', 'conflict'); await issue(w, 'told', 'c-3'); await used(w, 1, 1, 'halt', 3); await used(w, 4, 4, 'c', 3)
  await issue(w, 'again', 'c-4'); await issue(w, 'promised', 'c-5'); await w.sql(`UPDATE issues SET status='closed', resolution='改过了', closed_at=$1::timestamptz-interval '1 day' WHERE issue_id IN ('again','promised')`, [w.clock]); await w.sql(`UPDATE issues SET watch_until=$1::timestamptz-interval '1 hour', follow_up_by=(SELECT alias FROM memberships WHERE org_id='studio' AND user_id='user_kim') WHERE issue_id='promised'`, [w.clock])
  const { question_id } = await kim.confirmed('leave_question', { text: '竖版封面要留多少边？', task_kind: 'cover_check' })
  const seen = async (s: Session) => new Map((await all(s)).map((x) => [`${x.kind}:${x.ref}`, `${x.group}/${x.duty}`]))
  const has = (got: Map<string, string>, want: Record<string, string>) => assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, got.get(k)])), want)
  has(await seen(mei), { [`proposal:${offered}`]: 'act/can_help', [`proposal:${named}`]: 'decide/yours', [`check:${check}`]: 'act/can_help', [`approval:${ready}`]: 'decide/yours', 'held_method:c-1@1': 'decide/yours', 'conflict:clash': 'decide/yours', 'report:told': 'act/yours', [`question:${question_id}`]: 'act/can_help' })
  has(await seen(lin), { [`own_proposal:${offered}`]: 'waiting/yours', [`returned:${returned}`]: 'act/yours', [`own_version:${failed}`]: 'act/yours', [`own_version:${check}`]: 'waiting/yours' })
  const kims = await seen(kim); assert.deepEqual(Object.fromEntries(kims), { 'follow_up:promised': 'act/yours', 'stopped_use:asset:halt-1@1': 'act/yours', 'recheck:u-c-4': 'act/yours', [`own_question:${question_id}`]: 'waiting/yours' })
  assert.ok((await ask(mei, { view: 'decisions' })).items.every((x) => x.group === 'decide' && x.duty === 'yours'))
})

test('of 51 finished jobs to look at again none is left out', async () => {
  const w = await world(); await w.join('kim', 'studio'); await copies(w, 1, 'verified', 'c'); const kim = await on(w, 'kim')
  await w.sql(`INSERT INTO uses(org_id,use_id,ref_type,ref_id,ref_rev,user_id,connection_id,client_kind,task_alias,purpose,created_at) SELECT 'studio','j-'||g,'asset','c-1',1,'user_kim','c','other','t','internal_production',$1::timestamptz-g*interval '1 hour' FROM generate_series(48,98) g`, [w.clock])
  await issue(w, 'again', 'c-1'); await w.sql(`UPDATE issues SET status='closed', resolution='改过了', closed_at=$1::timestamptz-interval '1 day' WHERE issue_id='again'`, [w.clock])
  const p = await ask(kim); assert.deepEqual([p.total, p.complete], [51, true]); assert.equal((await all(kim)).filter((x) => x.kind === 'recheck').length, 51)
})

test('where one source cannot be read there is no answer at all, so nobody hears that nothing waits', async () => {
  const w = await world(); await w.join('kim', 'studio'); const kim = await on(w, 'kim'); assert.equal((await ask(kim)).total, 0)
  await w.sql('ALTER TABLE use_rechecks RENAME TO use_rechecks_gone'); await assert.rejects(ask(kim)); await assert.rejects(kim.call('weekly_summary', {}))
})
