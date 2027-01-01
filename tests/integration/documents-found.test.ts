/** Whole tables and long texts are found by whoever starts a piece of work or looks something up, beside the cards and never in their place. Where none is kept for the work, the agent hears that one could be. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '#core/errors.ts'
import { answer } from '#service/answers.ts'
import { estimateHigh } from '#domain/assets/common.ts'
import { put } from './assets-fixtures.ts'
import { ann, fact, fresh, keep, kim, lin, mei, type Obj, w, zhou } from './yes.kit.ts'
import type { Session } from '../harness.ts'
w.env.keepDocuments = true

const YES = { person_said_yes: true }, LINE = 'Does the team work by a file in this job? Colleagues may not see it. At the end offer to keep all of it, besides any short fact, even if the job only used it. Never drafts, one-off output, pay or private data.'
const keeps = async (title: string, kinds: string[], text = '品名,单价\n木火车,68\n木卡车,75\n', more: Obj = {}): Promise<string> => { await fresh(); const r = await lin.call('keep_document', { title, about: '报价时查单价', task_kinds: kinds, text, rows: text.trim().split('\n').length - 1, ...YES, ...more }); assert.equal(r.status, 'kept'); return r.ref }
const ask = async (s: Session, task_kind: string, more: Obj = {}): Promise<Obj> => answer(await s.call('suggest_assets', { task_kind, explicit: true, ...more })) as Obj
const refs = (r: Obj): string[] => (r['documents'] ?? []).map((d: Obj) => d['ref'])
const stop = (ref: string) => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE asset_id||'@1'='${ref}'; END $$`)
const clear = () => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE asset_versions SET status='suspended' WHERE asset_id IN (SELECT asset_id FROM asset_texts); END $$`)

test('where nothing is kept for the work, the agent hears once that the file could be, and only where it could', async () => {
  const r = await ask(zhou, 'price_quote'); assert.equal(r['how'], LINE); assert.equal(r['documents'], undefined); assert.ok(estimateHigh(JSON.stringify({ how: LINE })) < 90)
  // Not while the work goes on, and not where the answer would be a refusal.
  assert.equal((await ask(zhou, 'price_quote', { in_progress_ref: 'skill@2' }))['how'], undefined)
  w.env.keepDocuments = false; assert.equal((await ask(zhou, 'price_quote'))['how'], undefined); w.env.keepDocuments = true
  await w.sql(`UPDATE orgs SET use_first=false WHERE id='studio'`); assert.equal((await ask(zhou, 'price_quote'))['how'], undefined); assert.equal((await ask(ann, 'price_quote'))['how'], LINE); await w.sql(`UPDATE orgs SET use_first=true WHERE id='studio'`)
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); assert.equal((await ask(mei, 'price_quote'))['how'], undefined); await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`)
  await w.sql(`UPDATE licenses SET can_modify=false WHERE org_id='studio'`); assert.equal((await ask(zhou, 'price_quote'))['how'], undefined); await w.sql(`UPDATE licenses SET can_modify=true WHERE org_id='studio'`)
  // Whoever did not agree to automatic lookup gets a refusal, and no word of this.
  const e = await zhou.call('suggest_assets', { task_kind: 'price_quote' }).then(() => assert.fail('not refused'), (x: unknown) => x as AppError); assert.doesNotMatch(JSON.stringify([e.message, e.details]), /file|文件/)
})

test('a kept table stands beside the cards with its rows and who changed it last, and the offer stops', async () => {
  const ref = await keeps('批发价目表', ['price_quote']), r = await ask(zhou, 'price_quote'), name = (await w.sql(`SELECT alias FROM memberships WHERE org_id='studio' AND user_id='user_lin'`))[0]!['alias']
  assert.deepEqual(r['documents'], [{ ref, title: '批发价目表', for: '报价时查单价', rows: 2, last_change: `24 December, ${name}` }]); assert.match(r['how'], /as they are now/); assert.doesNotMatch(r['how'], /offer to keep/); assert.equal(r['notice'], undefined)
  assert.doesNotMatch(JSON.stringify(r), /木火车/); assert.deepEqual(r['cards'].map((c: Obj) => c['ref']).filter((x: string) => x === ref), []); assert.ok(!(r['known_task_kinds'] ?? []).includes('price_quote'), 'it would only lead back here')
  // Another spelling, and another name for the same work: the title says it.
  for (const other of ['Price-Quote', 'price quote', '批发价目表']) { const x = await ask(zhou, other); assert.equal(refs(x)[0], ref, other); assert.doesNotMatch(x['how'], /offer to keep/, other) }
  await kim.call('keep_document', { ref, edits: [{ old: '', new: '木飞机,90' }], ...YES }); const now = (await ask(zhou, 'price_quote'))['documents'][0]; assert.equal(now.rows, 3); assert.match(now.last_change, /, kim$/)
  // For other work it is named all the same, and what that work goes by could still be kept.
  const away = await ask(zhou, 'glue_drying'); assert.deepEqual(refs(away), [ref]); assert.ok(away['how'].endsWith(LINE))
  // With the switch off what is there can still be found, and nothing speaks of keeping more.
  w.env.keepDocuments = false; const off = await ask(zhou, 'glue_drying'); w.env.keepDocuments = true; assert.deepEqual(refs(off), [ref]); assert.doesNotMatch(off['how'], /offer/)
})

test('more than five: those for this work first, then the latest changed, and the number of the rest', async () => {
  await clear(); const own = await keeps('发货时间表', ['shipping_plan']), all: string[] = []; for (let i = 0; i < 6; i++) { w.advance(60); all.push(await keeps(`清单${i}`, [`other_work_${i}`])) }
  const r = await ask(zhou, 'shipping_plan'); assert.deepEqual(refs(r), [own, ...all.slice(2).reverse()]); assert.equal(r['more_documents'], 2); assert.match(r['how'], /call once more with the short category/)
  // The names that lead to what is not there are told, and no others.
  assert.deepEqual((r['known_task_kinds'] ?? []).filter((k: string) => /^other_work|^shipping/.test(k)).sort(), r['titles'] ? [] : ['other_work_0', 'other_work_1'])
  assert.deepEqual(refs(await ask(zhou, 'other_work_0'))[0], all[0])
  // In a budget that was named they have what room the cards leave, and never the other way round.
  const small = await ask(zhou, 'shipping_plan', { budget_tokens: 250 }); assert.ok(refs(small).length < 5 && refs(small)[0] === own); assert.equal(refs(small).length + small['more_documents'], 7); assert.ok(estimateHigh(JSON.stringify({ documents: small['documents'], how: small['how'] })) <= 250)
  assert.deepEqual(refs(await ask(zhou, 'shipping_plan', { budget_tokens: 20 })), [])
})

test('a card keeps its place, and the same card comes with and without tables', async () => {
  await clear(); const cards = async () => { const r = await ask(zhou, 'subtitle_check'); return [r['cards'], r['omitted'], r['too_wide']] }, before = await cards(); assert.ok((before[0] as Obj[]).length)
  for (let i = 0; i < 6; i++) await keeps(`字幕对照${i}`, ['subtitle_check', `subtitle_part_${i}`])
  assert.deepEqual(await cards(), before); const r = await ask(zhou, 'subtitle_check'); assert.equal(refs(r).length, 5); assert.ok(estimateHigh(JSON.stringify(r)) <= 2000)
  // Nor does a method that is close by name give way to one.
  assert.ok(!(r['titles']?.items ?? []).some((x: string) => x.startsWith('doc')))
})

test('a stopped table, one of another organization and one whose license is over are not named', async () => {
  await clear(); const ref = await keeps('色卡', ['colour_match']); assert.deepEqual(refs(await ask(zhou, 'colour_match')), [ref])
  assert.deepEqual(refs(await ask(zhou, 'colour_match', { purpose: 'nobody_allowed_this' })), [])
  const guild = await w.connect('lin', 'other', { singleOrg: 'guild' }); assert.deepEqual(refs(await ask(guild, 'colour_match')), []); assert.doesNotMatch(JSON.stringify(await guild.call('search_assets', { query: '色卡 木火车' })), /色卡|doc/)
  await stop(ref); const r = await ask(zhou, 'colour_match'); assert.deepEqual(refs(r), []); assert.ok(r['how'].endsWith(LINE)); assert.ok(!(await zhou.call('search_assets', { query: '木火车' })).items.some((x: Obj) => x['ref'] === ref))
})

test('a search finds a table by a word in a cell, and quotes none', async () => {
  await clear(); const ref = await keeps('配件对照', ['part_lookup'], '编号,配件名\nJ014,圆头木销\nJ015,铜铃铛\n'), text = (await lin.call('keep_document', { title: '打磨手册', about: '新人照着打磨', task_kinds: ['sanding'], text: '# 打磨\n\n先粗磨。\n\n## 晾干\n\n平放二十四小时，翻面一次。\n', ...YES })).ref
  for (const [query, want] of [['圆头木销', ref], ['J014', ref], ['翻面一次', text]] as const) { const r = await zhou.call('search_assets', { query }); assert.equal(r.items[0]?.ref, want, query); assert.equal(r.items[0].usable, true); assert.doesNotMatch(JSON.stringify(r.items), /圆头木销|翻面|J014/) }
  await kim.call('keep_document', { ref, edits: [{ old: 'J015,铜铃铛', new: 'J015,木哨子' }], ...YES }); assert.equal((await zhou.call('search_assets', { query: '木哨子' })).items[0]?.ref, ref); assert.ok(!(await zhou.call('search_assets', { query: '铜铃铛' })).items.some((x: Obj) => x['ref'] === ref), 'the text as it is now')
  // The conditions of a search hold as for anything else, and where no word matches they are among the titles.
  assert.deepEqual((await zhou.call('search_assets', { query: '圆头木销', task_kind: 'sanding' })).items, []); assert.deepEqual((await zhou.call('search_assets', { query: '圆头木销', kinds: ['skill'] })).items, [])
  const none = await zhou.call('search_assets', { query: 'zzqqxx' }); assert.ok(none.titles.items.includes(`${ref} 配件对照 (table)`), JSON.stringify(none.titles.items)); assert.ok(none.titles.items.includes(`${text} 打磨手册 (text)`))
  // What a member is not to read is not found by what stands in it.
  await put(w, 'plain-note@1', { kind: 'knowledge', title: '别的事' }); assert.equal((await zhou.call('search_assets', { query: '圆头木销' })).items.length, 1)
})

test('a password in the title or in what it is for is refused, and nothing is kept', async () => {
  for (const x of [{ title: '开店 密码 Mugo2027!' }, { about: '开门用，密码是 mugo2027' }]) { const before = (await w.sql('SELECT count(*)::int AS n FROM asset_texts'))[0]!['n'], e = await lin.call('keep_document', { title: '开店手册', about: '早上开门', task_kinds: ['opening'], text: '# 开店\n\n先开灯。\n', ...YES, ...x }).then(() => assert.fail('not refused'), (y: unknown) => y as AppError)
    assert.equal(e.code, 'SENSITIVE_CONTENT'); assert.doesNotMatch(JSON.stringify([e.message, e.details]), /ugo2027/); assert.equal((await w.sql('SELECT count(*)::int AS n FROM asset_texts'))[0]!['n'], before) }
})

test('a short fact called like a table is no second one of it', async () => {
  await clear(); await keeps('加急费说明', ['rush_fee']); const p = fact('加急费 50 元', { title: '加急费说明' }); await fresh()
  const x = await zhou.call('prepare_share', { ...p, applicability: { task_kinds: ['rush_fee'], languages: ['*'], markets: ['*'] } }); assert.equal(x['already_there'], undefined); void keep
})
