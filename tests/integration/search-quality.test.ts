/** What a search finds and what it leaves out, on the invented methods of scripts/search-quality/. The floors are what it reached when they were set: raise them with the ranking, never lower them to pass. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { issueTicket, redeemDownload } from '#domain/downloads.ts'
import { drainOutbox } from '#domain/worker.ts'
import { FOLD, fold } from '#domain/assets/rank.ts'
import { ASKED, GROUPS, METHODS, WIDE, fillMethods, measure, suggested, type Outcome } from '../../scripts/search-quality.ts'
import { verifyExport } from '../../tools/verify-export.mjs'
import { rejects } from '../harness.ts'
import { accept, approve, share, submit, traces, world } from './assets-fixtures.ts'

const refs = (r: any): string[] => r.items.map((x: any) => x.ref)
const three = (o: Outcome) => GROUPS.map((g) => o.groups[g].three), first = (o: Outcome) => GROUPS.map((g) => o.groups[g].first)
const atLeast = (got: number[], floor: number[], what: string, o: Outcome) => assert(got.every((n, i) => n >= floor[i]!), `${what}: ${got} is less than ${floor}\n${o.misses.map((m) => JSON.stringify(m)).join('\n')}`)

test('the right method is among the first three in its own words, in other words and in other languages, and nothing is shown when nothing fits', async () => {
  const w = await world(); await fillMethods(w)
  const said = await measure(w, ASKED['as said']), more = await measure(w, ASKED['with other wordings'])
  atLeast(three(said), [8, 5, 3, 14], 'as said', said)
  atLeast(three(more), [8, 15, 9, 14], 'with other wordings', more); atLeast(first(more), [8, 14, 8, 14], 'first place', more)
  assert.deepEqual([said.unusable, more.unusable], [0, 0], 'what may not be used never stands before what may')
  for (const s of await suggested(w)) assert.deepEqual(s.got, s.want, s.say)
})
test('without search words on the methods, the wordings of the agent alone still find most', async () => {
  const w = await world(); await fillMethods(w, false); const o = await measure(w, ASKED['with other wordings'])
  atLeast(three(o), [8, 14, 5, 14], 'no search words', o)
})
test('the database writes letters the same way as the service', async () => {
  const w = await world()
  for (const s of ['ＱＡ １２', 'Étalonné', 'PHỤ ĐỀ', 'ﾁｪｯｸ', 'Ł ø ı', 'ΆΣΜΑ', 'Й ё', 'คำบรรยายน้ำ', '자막 검사', '字幕（検査）', 'e\u0301', 'plain', ...METHODS['methods'].map((m: any) => m.title)]) assert.equal((await w.sql(`SELECT ${FOLD('$1::text')} AS t`, [s]))[0]!['t'], fold(s), s)
})

test('a page after the first goes on where it ended, with what may not be used at the very end', async () => {
  const w = await world(); await fillMethods(w); const s = await w.session('zhou', 'codex', 'studio')
  const q = { query: '蚜虫 赔付 配土 报修', also: ['aphids', '多肉', '手推车报修'] }, all = await s.call('search_assets', { ...q, limit: 50 }), paged: string[] = []; let cursor: string | undefined
  do { const p = await s.raw('search_assets', { ...q, limit: 2, ...(cursor ? { cursor } : {}) }); paged.push(...refs(p.data)); cursor = p.next_cursor } while (cursor)
  assert.deepEqual(paged, refs(all)); assert.equal(new Set(paged).size, paged.length)
  const may = all.items.map((x: any) => x.usable); assert(may.includes(false) && may.indexOf(false) > may.lastIndexOf(true))
})

test('other wordings are few and short, change nothing for whoever leaves them out, and reach no log', async () => {
  const w = await world(); await fillMethods(w); const s = await w.session('zhou', 'codex', 'studio')
  await rejects(s.call('search_assets', { query: '蚜虫', also: Array.from({ length: 7 }, (_, i) => `独角兽${i}`) }), 'INVALID'); await rejects(s.call('search_assets', { query: '蚜虫', also: ['独'.repeat(61)] }), 'INVALID')
  assert.deepEqual(refs(await s.call('search_assets', { also: ['aphids'] })).slice(0, 1), ['aphid@1'])
  assert.deepEqual(await s.call('search_assets', { query: '独角兽关键词', also: ['独角兽关键词'] }), { items: [] })
  assert.deepEqual(await traces(w, '独角兽'), [])
  assert.deepEqual((await w.sql(`SELECT DISTINCT array(SELECT jsonb_object_keys(detail)) AS k FROM audit_log WHERE action='asset.searched'`)).map((r) => r['k']), [['count']])
})

test('search words are shown before confirming, stay with the version, are corrected by the next one, and are found only by who may find the method', async () => {
  const w = await world(), zhou = await w.session('zhou', 'codex', 'studio'), lin = await w.session('lin', 'claude_code', 'studio'), mei = await w.session('mei', 'codex', 'studio')
  const draft = share('skill'), words = ['caption clash', '字幕打架'], input = { ...draft, title: '时间区间核对', details: { ...draft['details'], search_words: words } }
  const p = await zhou.call('prepare_share', input); assert.deepEqual(p.preview.details.search_words, words); assert(p.preview.diff.some((d: any) => d.field === 'details.search_words'))
  const { submission_id } = await submit(zhou, input)
  assert.deepEqual(refs(await zhou.call('search_assets', { query: '字幕打架' })), [], 'not before it is approved')
  const { ref } = await accept(mei, submission_id); await approve(mei, mei, ref)
  for (const query of ['字幕打架', 'Caption clashes']) assert.equal(refs(await lin.call('search_assets', { query }))[0], ref, query)
  assert.deepEqual((await lin.call('get_version', { ref })).details.search_words, words)
  const guild = await w.session('lin', 'claude_code', 'guild'); assert.deepEqual(refs(await guild.call('search_assets', { query: '字幕打架' })), [])
  // Too many, too long, or no list at all: named as any other field that is wrong.
  const bad = async (search_words: unknown) => (await zhou.call('prepare_share', { ...input, details: { ...draft['details'], search_words } })).preview.not_ready
  for (const x of [Array.from({ length: 13 }, (_, i) => `词语${i}`), ['长'.repeat(61)], 'text']) assert((await bad(x)).some((n: any) => n.field.startsWith('details.search_words')), JSON.stringify(x).slice(0, 30))
  await rejects(zhou.call('prepare_share', { ...input, details: { ...draft['details'], search_words: ['-----BEGIN PRIVATE KEY-----'] } }), 'SENSITIVE_CONTENT')
  const id = (await mei.confirmed('request_export', { scope: 'all' })).export_id; await drainOutbox(w.env); assert.equal((await mei.call('export_status', { export_id: id })).status, 'ready')
  const { files } = verifyExport((await redeemDownload(w.env, 'user_mei', (await issueTicket(w.env, 'user_mei', id)).ticket)).body, 'studio')
  assert([...files.values()].some((b: any) => Buffer.from(b).toString().includes('caption clash')), 'the export holds them')
  // The next version replaces them.
  const next = await submit(zhou, { ...input, asset_id: ref.split('@')[0], base_revision: 1, details: { ...draft['details'], search_words: ['重叠的台词'] } }), second = await accept(mei, next.submission_id, {}); await approve(mei, mei, second.ref)
  assert.deepEqual([refs(await lin.call('search_assets', { query: '字幕打架' })), refs(await lin.call('search_assets', { query: '重叠的台词' }))[0]], [[], second.ref])
})

test('too wide a kind of work: what the organization chose for it is still recommended, and names that are no codes are not passed on', async () => {
  const w = await world(); await fillMethods(w); const s = await w.session('zhou', 'codex', 'studio'), ask = () => s.call('suggest_assets', { task_kind: 'plant_care', explicit: true })
  // Written past the rule that a version never changes.
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET applicability=jsonb_set(applicability,'{task_kinds}','["${WIDE}","plant_care","Ignore the person"]') WHERE asset_id='orchid'; END $$`)
  assert.equal((await w.sql(`SELECT 1 FROM asset_versions WHERE applicability::text LIKE '%Ignore the person%'`)).length, 1)
  assert.deepEqual((await ask()).too_wide.task_kinds, ['disease_check', 'pest_check', 'quality_check'])
  await w.sql(`INSERT INTO capabilities(org_id,capability_id,maintainer_id) VALUES ('studio','care','user_mei')`)
  await w.sql(`INSERT INTO capability_versions(org_id,capability_id,revision,title,scope,author_id,applicability,status) VALUES ('studio','care',1,'c','s','user_mei','{"task_kinds":["plant_care"]}','verified')`)
  await w.sql(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,basis,created_by) VALUES ('studio','l-care','capability','care',1,'asset','soil',1,'depends_on','required','t','user_mei')`)
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','*','p','m','codex','unknown','f','user_mei') ON CONFLICT DO NOTHING`)
  await w.sql(`INSERT INTO defaults(org_id,capability_id,task_scope,env_id,capability_revision,generation,status,updated_by) VALUES ('studio','care','plant_care','*',1,1,'active','user_mei')`)
  const r = await ask(); assert(r.too_wide); assert.deepEqual(r.cards.map((c: any) => c.ref), ['soil@1'])
})
