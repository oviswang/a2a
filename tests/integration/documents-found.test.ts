/** Whole tables and long texts are found by whoever starts a piece of work or looks something up, beside the cards and never in their place. Where none is kept for the work, the agent hears that one could be. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AppError } from '#core/errors.ts'
import { answer, tell } from '#service/answers.ts'
import { MESSAGES } from '#service/messages.ts'
import { estimateHigh } from '#domain/assets/common.ts'
import { put } from './assets-fixtures.ts'
import { ann, fact, fresh, keep, kim, lin, mei, type Obj, w, zhou } from './yes.kit.ts'
import { fixedRef } from '#domain/assets/common.ts'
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
  const r = await ask(zhou, 'shipping_plan'); assert.deepEqual(refs(r), [own, ...all.slice(2).reverse()]); assert.equal(r['more_documents'], 2); assert.doesNotMatch(r['how'], /call once more/, 'the one for this work is there'); assert.ok(r['documents'][0].last_change); assert.deepEqual(Object.keys(r['documents'][1]), ['ref', 'title'], 'the others by their titles alone')
  // Another call is only worth it where none is for this work, and nothing else is either.
  assert.match((await ask(zhou, 'glue_drying'))['how'], /call once more with the short category/); const carded = await ask(zhou, 'subtitle_check'); assert.ok(carded['cards'].length); assert.doesNotMatch(carded['how'], /call once more/)
  // The names that lead to what is not there are told, and no others.
  assert.deepEqual((r['known_task_kinds'] ?? []).filter((k: string) => /^other_work|^shipping/.test(k)).sort(), r['titles'] ? [] : ['other_work_0', 'other_work_1'])
  assert.deepEqual(refs(await ask(zhou, 'other_work_0'))[0], all[0])
  // In a budget that was named they have what room the cards leave, and never the other way round.
  const small = await ask(zhou, 'shipping_plan', { budget_tokens: 190 }); assert.ok(refs(small).length < 5 && refs(small)[0] === own); assert.equal(refs(small).length + small['more_documents'], 7); assert.ok(estimateHigh(JSON.stringify({ documents: small['documents'], how: small['how'] })) <= 190)
  const none = await ask(zhou, 'shipping_plan', { budget_tokens: 20 }); assert.deepEqual([refs(none), none['more_documents'], none['reduced_by_budget']], [[], 7, true]); assert.ok(!(none['known_task_kinds'] ?? []).includes('shipping_plan'), 'it would lead back here')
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

test('one without a code of the work is found by its title and purpose, by words, and never hides what is filed', async () => {
  await clear(); const ref = await keeps('海运纸箱尺寸', [], undefined, { about: '订纸箱时查尺寸' }), search = async (input: Obj): Promise<Obj> => answer(await zhou.call('search_assets', input)) as Obj, items = (r: Obj): string[] => r['items'].map((x: Obj) => x['ref'])
  // Named beside the cards for the work its title or purpose speaks of, and by its title alone for any other.
  const own = await ask(zhou, '海运纸箱尺寸'); assert.equal(own['documents'][0].ref, ref); assert.equal(own['documents'][0].for, '订纸箱时查尺寸'); assert.ok(!own['how'].endsWith(LINE)); assert.deepEqual((await ask(zhou, 'glue_drying'))['documents'], [{ ref, title: '海运纸箱尺寸' }]); assert.ok(!(own['known_task_kinds'] ?? []).includes('*'))
  for (const query of ['海运纸箱', '纸箱尺寸', '木卡车']) assert.ok(items(await search({ query })).includes(ref), query); assert.ok(items(await search({ query: '海运纸箱', task_kind: 'box_sizes' })).includes(ref))
  const filed = await search({ task_kind: 'subtitle_check' }); assert.notEqual(items(filed)[0], ref, 'what is filed under it comes first')
  // Where nothing is filed under the name, the titles stand beside it, as if nothing had been found.
  const none = await search({ task_kind: 'glue_drying' }); assert.deepEqual(items(none), [ref]); assert.ok(none['titles'], JSON.stringify(none)); assert.equal((await search({ kinds: ['knowledge'] }))['titles'], undefined)
  // Among the others it goes before newer ones that are filed for other work, for it may be for this one.
  w.advance(60); for (let i = 0; i < 5; i++) await keeps(`别的清单${i}`, [`other_work_${i}`]); assert.equal(refs(await ask(zhou, 'glue_drying'))[0], ref)
  // With a code it is for that work.
  await lin.call('keep_document', { ref, task_kinds: ['box_sizes'], ...YES }); assert.deepEqual(items(await search({ task_kind: 'glue_drying' })), []); assert.equal(items(await search({ task_kind: 'box_sizes' }))[0], ref); assert.ok((await ask(zhou, 'box_sizes'))['documents'][0].for)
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

const offers = (r: Obj): boolean => (r['how'] ?? '').endsWith(LINE)
test('no offer where one for this work is there under another name, in its title or in what it is for', async () => {
  await clear(); await keeps('批发价目表', ['price_quote']); for (const k of ['quotation', 'quote_preparation', 'customer_quote', 'pricing', 'price_list', 'sales_quote', '报价']) { const r = await ask(zhou, k); assert.equal(offers(r), false, k); assert.ok(r['documents'][0].last_change, k) }
  const away = await ask(zhou, 'glue_drying'); assert.ok(away['how'].endsWith(`If none of these is what this work goes by: ${LINE}`))
  // A word that many kinds of work here end in says nothing of the work.
  await clear(); for (const k of ['stock_check', 'invoice_check', 'label_check']) await put(w, `${k.replace('_', '-')}@1`, { kind: 'skill', title: k, about: { task_kinds: [k], languages: ['*'], markets: ['*'] } })
  await keeps('库存表', ['stock_check'], undefined, { about: '盘点' }); assert.equal(offers(await ask(zhou, 'cover_check')), true); assert.equal(offers(await ask(zhou, 'stock_count')), false)
})

test('the offer goes before a table does, and one for this work is named as long as its title fits', async () => {
  await clear(); const ref = await keeps('木料清单', ['wood_stock'], undefined, { about: '进货时看' })
  for (const budget_tokens of [150, 250]) { const r = await ask(zhou, 'glue_drying', { budget_tokens }); assert.deepEqual(refs(r), [ref]); assert.equal(offers(r), false) } assert.equal(offers(await ask(zhou, 'glue_drying', { budget_tokens: 300 })), true)
  const own = await ask(zhou, 'wood_stock', { budget_tokens: 60 }); assert.deepEqual(own['documents'], [{ ref, title: '木料清单' }]); assert.equal(own['how'], undefined)
  const none = await ask(zhou, 'wood_stock', { budget_tokens: 25 }); assert.deepEqual([refs(none), none['more_documents'], none['reduced_by_budget']], [[], 1, true]); assert.ok(!(none['known_task_kinds'] ?? []).includes('wood_stock'))
})

test('one that is held back or not licensed for the purpose is not asked for again, and whoever puts it right hears that it still waits', async () => {
  await clear(); const ref = await keeps('价目表戊', ['price_quote']), other = await ask(zhou, 'price_quote', { purpose: 'client_delivery' }); assert.deepEqual([refs(other), other['how']], [[], undefined])
  const keeper = await w.session('mei', 'claude_code', 'studio'); await keeper.call('record_learning_event', { source: 'manual', event_id: 'held-1', target: `asset:${ref}`, issue_type: 'content_error', severity: 'critical', attempt_alias: 'a1', evidence: { expected: '70', observed: '68' } })
  const r = await ask(lin, 'price_quote'); assert.deepEqual([refs(r), r['how']], [[], undefined])
  const change = async (from: string, to: string): Promise<string> => (answer(await lin.call('keep_document', { ref, edits: [{ old: `木火车,${from}`, new: `木火车,${to}` }], ...YES })) as Obj)['next']
  // Whatever follows the number of the change is told in English as well.
  const covers = Object.keys(MESSAGES).find((k) => k.startsWith('另外请告诉本人一次'))!; assert.doesNotMatch(tell(`已经改好。请说出改了什么、从什么改成什么。要退回这一次，用 undo，编号是 12。${covers}`)!, /\p{Script=Han}/u)
  assert.match(await change('68', '70'), /on hold and colleagues cannot use it yet\. Tell the person: a maintainer has to settle that problem with close_issue first/)
  for (const i of (await keeper.call('list_issues', { target: `asset:${ref}` })).issues) await keeper.call('close_issue', { issue_id: i.issue_id, changed: '改了那一格', follow_up_by: 'mei', watch_until: '2027-02-01T00:00:00Z' })
  assert.doesNotMatch(await change('70', '71'), /on hold/); assert.deepEqual(refs(await ask(lin, 'price_quote')), [ref])
})

test('somebody who is alone in an organization has nobody to keep it for', async () => {
  await clear(); const only = (status: string) => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; UPDATE memberships SET status='${status}' WHERE org_id='studio' AND user_id<>'user_ann' AND user_id=ANY('{user_lin,user_mei,user_kim,user_zhou}'); END $$`), n = (await w.sql(`SELECT count(*)::int AS n FROM memberships WHERE org_id='studio' AND status='active' AND user_id NOT IN ('user_ann','user_lin','user_mei','user_kim','user_zhou')`))[0]!['n']; assert.equal(n, 0)
  assert.equal(offers(await ask(ann, 'glue_drying')), true); await only('removed'); const r = await ask(ann, 'glue_drying').finally(() => only('active')); assert.equal(r['how'], undefined)
})

const HAND = '# 开店手册\n\n早上八点半到店，先开灯，再开空调。看一下昨天的交接本，有没有客人留的话。\n\n## 收银\n\n每天开始前点一遍零钱。收到坏的纸币，放进信封，写上日期。客人要发票，当场开。\n\n## 陈列\n\n玩具按年龄摆放，坏的样品马上收起来。价签朝外。\n\n## 关店\n\n怎么关灯写在门后。钥匙交给当班的人。电话响了要回，客人的名字要记下来。\n'
test('a handbook or a table that only has the words of a question here and there hides no method', async () => {
  await clear(); await put(w, 'broken-toy@1', { kind: 'skill', title: '木火车掉漆或断裂时的答复', about: { task_kinds: ['complaint_reply'], languages: ['*'], markets: ['*'] } })
  const search = (query: string): Promise<Obj> => zhou.call('search_assets', { query }), leads = (r: Obj): boolean => (r['titles']?.items ?? []).some((x: string) => x.startsWith('broken-toy@1 ')); for (const q of ['玩具坏了怎么回客人', '客人收到坏的玩具']) assert.ok(leads(await search(q)), q)
  await fresh(); const book = (await lin.call('keep_document', { title: '开店手册', about: '早上开门照着做', task_kinds: ['opening'], text: HAND, ...YES })).ref
  assert.deepEqual((await search('玩具坏了怎么回客人'))['items'], [], 'its words stand in four sections')
  for (const q of ['玩具坏了怎么回客人', '客人收到坏的玩具', '发票日期']) assert.ok(leads(await search(q)), q)
  // Found by what stands in it: named, with the titles beside it and not among them. Found by what it is called: no titles.
  const inside = await search('坏的样品'); assert.deepEqual(inside['items'].map((x: Obj) => x['ref']), [book]); assert.ok(leads(inside)); assert.match(inside['titles'].how, /only has these words somewhere in its text/); assert.doesNotMatch(inside['titles'].how, /nothing approved was found/); assert.ok(!inside['titles'].items.some((x: string) => x.startsWith(book))); assert.equal(inside['notice'], undefined)
  assert.equal((await search('开店手册'))['titles'], undefined)
  const parts = await keeps('配件对照', ['part_lookup'], '编号,配件名,库位\nJ014,圆头木销,A3\nJ015,铜铃铛,B2\nJ020,红色车轮,C4\n'); for (const q of ['红色铃铛', '圆头车轮']) assert.deepEqual((await search(q))['items'], [], q)
  assert.equal((await search('红色车轮 库位'))['items'][0].ref, parts, 'a row with its headings')
})

test('tables for other work leave the titles of methods their room', async () => {
  await clear(); for (let i = 0; i < 70; i++) await put(w, `m${i}@1`, { kind: 'skill', title: `做法第${i}号：客户来信怎么答复`, about: { task_kinds: [`reply_kind_${i}`], languages: ['*'], markets: ['*'] } })
  const titles = async (): Promise<string[]> => { const r = await ask(zhou, 'glue_drying'); assert.ok(estimateHigh(JSON.stringify(r)) <= 2000); return r['titles'].items.map((x: string) => fixedRef(x.split(' ')[0]!).id) }, before = await titles(); assert.ok(before.length > 40)
  for (const [i, t] of ['配件对照表', '批发价目表', '供应商联系表', '打磨上油手册', '发货时间表'].entries()) await keeps(t, [`stock_${i}`], undefined, { about: '每次进货和出货的时候查，仓库和客服都看这一张' })
  const short = await titles(); assert.ok(short.length >= before.length * 0.7, `${short.length} of ${before.length}`); assert.deepEqual(short, before.slice(0, short.length)); assert.ok(refs(await ask(zhou, 'glue_drying')).length >= 4)
  await clear(); for (let i = 0; i < 5; i++) await keeps(`${'木料和配件的库存对照总表'.repeat(4)}${i}`, [`stock_${i}`], undefined, { about: '每次进货和出货的时候查库存数量和库位用，仓库和客服都要看这一张表' }); const long = await titles(); assert.ok(long.length >= before.length * 0.7, `${long.length} of ${before.length}`)
})

test('a version that the service before this one put over a table is no table, and only the one that holds it is named', async () => {
  const ref = await keeps('箱子价目表', ['crate_quote']), id = ref.split('@')[0]!
  await w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica; INSERT INTO asset_versions SELECT (jsonb_populate_record(v, '{"revision":2,"submission_id":null}')).* FROM asset_versions v WHERE asset_id='${id}'; INSERT INTO asset_details SELECT (jsonb_populate_record(d, '{"revision":2}')).* FROM asset_details d WHERE asset_id='${id}'; END $$`)
  assert.deepEqual((await w.sql('SELECT revision, status FROM asset_versions WHERE asset_id=$1 ORDER BY 1', [id])).map((v) => [v['revision'], v['status']]), [[1, 'verified'], [2, 'verified']]); assert.deepEqual(refs(await ask(zhou, 'crate_quote')).filter((r) => r.startsWith(id)), [ref])
  await clear()
})
