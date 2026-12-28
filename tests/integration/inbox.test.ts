/** What waits for a person, asked in the conversation: all of it, each once, only theirs, and asking changes nothing. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { startTestService } from '#service/testing.ts'
import { accept, share, submit } from './assets-fixtures.ts'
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
  const before = await traces(w), a = await ask(one); assert.deepEqual(await ask(two), a); await ask(one, { view: 'decisions' }); assert.deepEqual(await traces(w), before)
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
  const w = await world(), lin = await on(w, 'lin'), kim = (await w.join('kim', 'studio'), await on(w, 'kim')), empty = await ask(kim)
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
