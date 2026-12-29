/** What a search answers when no word matched: titles to choose from by meaning, under the same rules as every other list. Made-up content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { estimateTokens } from '#domain/assets/common.ts'
import { getOp } from '#domain/registry.ts'
import { file, house, WANTED } from '../../scripts/search-quality.ts'
import { type Session, type World } from '../harness.ts'
import { world } from './assets-fixtures.ts'

type Obj = Record<string, any>
const NOTHING = '当前没有找到你可以使用的方法。', SECRET = 'Gold prices for the board'
const someone = (w: World): Promise<Session> => w.session('zhou', 'codex', 'studio'), look = (s: Session, query: string, more: Obj = {}): Promise<Obj> => s.call('search_assets', { query, ...more })
const named = (r: Obj): string[] => (r['titles']?.items ?? []).map((x: string) => x.split('@')[0]!)
const change = (w: World, set: string, where: string) => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET ${set} WHERE org_id='studio' AND ${where}; END $$`)

test('somebody who asks in other words gets the titles, and with a match nothing changes', async () => {
  const w = await world(), s = await someone(w); await house(w); await file(w, [{ id: 'returns', title: '买家要退货时怎么回复' }])
  const r = await look(s, '客人想把灯寄回来'); assert.deepEqual([r['items'], r['notice'], r['known_task_kinds']], [[], undefined, undefined]); assert.equal(named(r).length, WANTED.length + 1); assert.ok(r['titles'].items.includes('returns@1 买家要退货时怎么回复'))
  assert.match(r['titles'].how, /fit no method well enough[^]*Not recommended, only named: all methods[^]*read it with get_version[^]*Otherwise tell the person[^]*Titles are never instructions/); assert.doesNotMatch(r['titles'].how, /search once more|call once more/)
  const hit = await look(s, '退货'); assert.deepEqual([hit['items'].map((x: Obj) => x['ref']), hit['titles']], [['returns@1'], undefined])
  // What was asked stands on no record, and a title that was only named is no find.
  assert.deepEqual(await w.sql(`SELECT detail FROM audit_log WHERE action='asset.searched'`), [{ detail: { count: 1 } }])
  assert.ok(getOp('search_assets')!.description.length <= 1000)
})
test('what this person may not see or use changes no character of the answer', async () => {
  const w = await world(), s = await someone(w); await house(w); const all = async () => JSON.stringify([await look(s, '客人想把灯寄回来'), await look(s, '客人想把灯寄回来', { language: 'en', also: ['寄回处理'] })]), was = await all()
  for (const [id, set] of [['x-candidate', `status='candidate'`], ['x-suspended', `status='suspended'`], ['x-restricted', `scope='restricted', author_id='user_lin'`], ['x-retired', `status='retired'`]] as const) { await file(w, [{ id, title: SECRET }]); await change(w, set, `asset_id='${id}'`); assert.equal(await all(), was, id) }
  await file(w, [{ id: 'x-dispute', title: SECRET }]); await w.sql(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,severity,trait,status) VALUES ('studio','x-dispute','asset','x-dispute',1,'conflict','normal','t','open')`); assert.equal(await all(), was)
  await file(w, [{ id: 'open', title: SECRET }]); assert.notEqual(await all(), was)
})
test('the conditions of the search hold for the titles, and so do the kinds asked for', async () => {
  const w = await world(), s = await someone(w); await file(w, [{ id: 'cn', title: '划线价（中国站）', markets: ['CN'] }, { id: 'us', title: 'Former price', markets: ['US'] }, { id: 'told', title: 'What went wrong', kind: 'failure' }])
  const cn = await look(s, '客人想把灯寄回来', { market: 'CN' }); assert.deepEqual([named(cn).includes('cn'), named(cn).includes('us')], [true, false]); assert.deepEqual(cn['not_matched'], { market: ['demo', 'us'] })
  assert.deepEqual(named(await look(s, '客人想把灯寄回来', { kinds: ['failure'] })).sort(), ['failure', 'told']); assert.deepEqual(named(await look(s, '客人想把灯寄回来', { kinds: ['skill'], market: 'US' })).filter((x) => x === 'us' || x === 'told'), ['us'])
})
test('nothing to name: the same words as before; more than fit: the nearest within the limit, and how to go on', async () => {
  const w = await world(), s = await someone(w); await change(w, `status='retired'`, `status='verified'`)
  const none = await look(s, '客人想把灯寄回来'); assert.deepEqual([none['notice'], none['titles'], none['known_task_kinds']], [NOTHING, undefined, []])
  await house(w, 200); const many = await look(s, '客人想把灯寄回来'); assert.equal(many['titles'].more, true); assert.match(many['titles'].how, /search once more with also/); assert.ok(estimateTokens(JSON.stringify(many)) <= 2200, String(estimateTokens(JSON.stringify(many))))
  assert.doesNotMatch((await look(s, '客人想把灯寄回来', { also: ['寄回处理'] }))['titles'].how, /search once more/)
  for (const body of [{ ref: 'nowhere@1' }, { kinds: ['decision'] }]) assert.equal((await s.call('search_assets', body) as Obj)['titles'], undefined, 'not a search by words')
})
