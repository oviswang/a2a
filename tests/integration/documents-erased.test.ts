/** What an owner erases of a shared table or long text is in no table of the database afterwards, and everybody hears in one sentence that it is gone. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewSteps, takeStep, viewFilledIn } from '#domain/act.ts'
import { startTestService } from '#service/testing.ts'
import { traces } from './assets-fixtures.ts'
import { rejects, type Session } from '../harness.ts'
import { main, press, readerOf } from './every-page.kit.ts'
import { ann, fresh, kim, lin, mei, not, type Obj, use, w, zhou } from './yes.kit.ts'
w.env.keepDocuments = true

const YES = { person_said_yes: true }, MARKS = ['青釉杯', '拿铜价', '绛色栏', '撤走的灰陶', '等确认的锡壶', '另起的同名表', '铅笔改的漆盒'] as const
let n = 0
/** A mark in a cell, in the first cell that names the row, in the name of a column and in a row that goes again. */
const table = (more: Obj = {}): Obj => { n += 1; return { title: `器物价目${n}`, about: '报价时查单价', task_kinds: ['price_quote'], text: '品名,单价,绛色栏\n青釉杯,10,拿铜价\n撤走的灰陶,20,\n漆盒,30,\n', rows: 3, ...YES, ...more } }
const keeps = async (s: Session, more: Obj = {}): Promise<{ ref: string; title: string }> => { await fresh(); const input = table(more), r = await s.call('keep_document', input); assert.equal(r.status, 'kept', JSON.stringify(r)); return { ref: r.ref, title: input['title'] } }
const change = (s: Session, ref: string, old: string, now: string): Promise<Obj> => s.call('keep_document', { ref, edits: [{ old, new: now }], ...YES })
const fill = (ref: string, s: Session = mei): Promise<Obj> => s.call('prepare_step', { step: 'erase_document', ref })
/** As the page does it: look, then press. */
const look = async (id: string) => { const x = (await viewFilledIn(w.env, 'user_mei', id))!, { digest, previews } = await previewSteps(w.env, 'user_mei', x.place.id, x.step, x.inputs); return { preview: previews[0]!, press: () => takeStep(w.env, 'user_mei', x.place.id, x.step, x.inputs, { seen: digest, once: id, prepared: id }) } }
const erase = async (ref: string): Promise<Obj> => (await look((await fill(ref))['intent_id'])).press()
/** Where any of these words stand: in every table there is, in the log and in the files. */
const left = async (words: readonly string[] = MARKS): Promise<string[]> => { const out: string[] = []; for (const x of words) for (const t of await traces(w, x)) out.push(`${t}: ${x}`); return out }

test('no cell, heading, column, removed row or open confirmation is in any table afterwards, and who changed it when still is', async () => {
  const name = '器物价目，同名'
  // Somebody has a new one of the same name open on a page, somebody else a change of it, and a third one has agreed to one already.
  await not(); await ann.call('keep_document', table({ title: ` ${name}`, text: '品名,单价\n另起的同名表,1\n', rows: 1 }))
  const { ref } = await keeps(lin, { title: name }); await change(zhou, ref, '撤走的灰陶,20,', ''); await change(zhou, ref, '漆盒,30,', '铅笔改的漆盒,30,')
  const text = await lin.call('keep_document', { title: '交接说明', about: '交接时照着做', task_kinds: ['handover'], text: '# 拿铜价\n\n青釉杯放在上层。\n\n## 绛色栏\n\n撤走的灰陶不用登记。\n', ...YES }) as Obj; assert.equal(text['status'], 'kept')
  await not(); const add = (price: number): Obj => ({ ref, edits: [{ old: '', new: `等确认的锡壶,${price},` }], ...YES }), waits = await kim.call('keep_document', add(40)), agreed = await zhou.call('keep_document', add(41)); await zhou.approve(agreed.intent_id); await fresh()
  for (const x of MARKS) assert.notDeepEqual(await left([x]), [], x)
  const record = () => w.sql(`SELECT change, by_id, at, count FROM asset_text_changes WHERE asset_id||'@1'=$1 ORDER BY change`, [ref]), before = await record()
  await kim.call('keep_document', { ref, task_kinds: ['等确认的锡壶'], ...YES }); before.push((await record()).at(-1)!)      // a code of the work may be somebody's own words
  const done = await erase(ref); assert.equal(done['done'][0].status, 'erased'); assert.deepEqual((await left()).filter((x) => !x.startsWith('asset_texts')), []); await erase(text['ref'])
  assert.deepEqual(await left(), []); assert.deepEqual(await record(), before); assert.equal(before.length, 4)
  for (const [s, c] of [[kim, waits], [zhou, agreed]] as const) { const e = await s.call('keep_document', {}, { intentId: c.intent_id }).then(() => assert.fail('it can still be used'), (x: Obj) => x); assert.ok(['CONFLICT', 'CONFIRMATION_REQUIRED'].includes(e['code']), e['code']) }
})

const GONE = /所有者已经彻底删除，找不回来/
test('afterwards reading, changing and taking back say so in one sentence to everybody, no lookup speaks of it, and nobody brings it back', async () => {
  const { ref, title } = await keeps(lin); await change(zhou, ref, '漆盒,30,', '漆盒,31,'); await use(kim, ref); await erase(ref)
  for (const s of [ann, lin]) { const v = await s.call('get_version', { ref }); assert.equal(v.usable, false); assert.match(v.notice, GONE); assert.equal(v.document.text, null); assert.deepEqual(v.document.changed, []); assert.match(v.document.how, /erased all of it for good/); assert.equal(v.document.last_change.by, 'zhou') }
  // Kim used it, Zhou changed a row of it, and Pia, who came later, has only heard of it.
  await w.join('pia', 'studio'); const pia = await w.connect('pia', 'other', { singleOrg: 'studio' })
  for (const s of [kim, zhou, pia]) for (const op of ['get_version', 'request_download']) assert.match((await rejects(s.call(op, { ref }), 'PRECONDITION')).message, GONE)
  for (const more of [{ edits: [{ old: '漆盒,31,', new: '漆盒,32,' }] }, { undo: 2 }]) { assert.match((await rejects(zhou.call('keep_document', { ref, ...more, ...YES }), 'PRECONDITION')).message, GONE); assert.match((await rejects(lin.call('keep_document', { ref, ...more, ...YES }), 'CONFLICT')).message, /已经删除/) }
  // Whoever kept it can put nothing right, so nothing waits for them.
  assert.deepEqual((await lin.call('list_waiting', {})).items.filter((x: Obj) => String(x['ref']).includes(ref)), [])
  const seen = await zhou.call('search_assets', { query: title }); assert.deepEqual(seen.items, []); assert.ok(!JSON.stringify(seen).includes(ref), 'nothing was wrong with it, so nobody is told that it was stopped')
  await rejects(mei.call('suspend_version', { ref, reason: 'other', go_back_to: ref }), 'INVALID')
  // The name is free again, and that is a new one.
  await fresh(); const again = await lin.call('keep_document', table({ title })) as Obj; assert.equal(again['status'], 'kept'); assert.notEqual(again['ref'], ref)
})

test('only an owner erases, only what colleagues share, once, and also what was stopped before or while writing stands still', async () => {
  const { ref } = await keeps(lin)
  // Who is no owner hears who is.
  for (const s of [lin, ann]) for (const p of [() => fill(ref, s), () => s.call('erase_document', { ref })]) assert.match((await rejects(p(), 'FORBIDDEN')).message, /只有组织所有者可以做：mei/)
  assert.match((await rejects(mei.call('erase_document', { ref }), 'UNTRUSTED_SESSION')).message, new RegExp(`prepare_step.*erase_document.*/do/version/${ref}`))
  const e = await rejects(lin.call('keep_document', { ref, edits: [{ old: '青釉杯,10,拿铜价', new: '' }, { old: '撤走的灰陶,20,', new: '' }, { old: '漆盒,30,', new: '' }], ...YES, told: ['removal'] }), 'INVALID'); assert.match(e.message, /由所有者来做.*erase_document/)
  assert.match((await rejects(fill('skill@1'), 'INVALID')).message, /不能连内容一起删除。请用 suspend_version/); await rejects(fill('doc_none@1'), 'NOT_FOUND'); await rejects(mei.call('prepare_step', { step: 'erase_document' }), 'INVALID')
  // A change in between is shown before it is pressed.
  const p = await fill(ref), go = await look(p['intent_id']); assert.deepEqual(p['preview'], { step: 'erase_document' }); w.advance(1); await change(zhou, ref, '漆盒,30,', '漆盒,33,'); await rejects(go.press(), 'CONFLICT'); assert.equal((await lin.call('get_version', { ref })).document.rows, 3)
  const newer = await fill(ref); assert.equal(await viewFilledIn(w.env, 'user_mei', p['intent_id']), null, 'the later one takes its place')
  await w.sql(`UPDATE orgs SET writes_paused=true WHERE id='studio'`); w.env.keepDocuments = false
  try { await (await look(newer['intent_id'])).press() } finally { await w.sql(`UPDATE orgs SET writes_paused=false WHERE id='studio'`); w.env.keepDocuments = true }
  await rejects(fill(ref), 'CONFLICT')
  const old = await keeps(lin, { text: '品名,单价\n早停的瓦当,1\n', rows: 1 }); await lin.call('suspend_version', { ref: old.ref, reason: 'other' }); assert.notDeepEqual(await left(['早停的瓦当']), [])
  // A colleague has one open that takes the place of the stopped one. That goes on.
  await not(); const next = await kim.call('keep_document', table({ title: old.title, text: '品名,单价\n新的瓦当,2\n', rows: 1 })) as Obj; await erase(old.ref); assert.deepEqual(await left(['早停的瓦当']), []); await kim.approve(next['intent_id']); assert.equal((await kim.call('keep_document', {}, { intentId: next['intent_id'] })).status, 'kept')
})

test('the sheet says exactly what goes and what stays, has no green button, and the press says what was done', async (t) => {
  const s = await startTestService(w); t.after(() => s.close())
  for (const [lang, text, asks, stays, yes, done] of [
    ['zh', false, /彻底删掉“<[^>]*>器物价目\d+<\/[^>]*>”的内容吗？/, /里面的内容和改动记录里的内容都会清掉，只留下名字、用途，还有谁在什么时候留过、改过。备份里的最多 30 天后也会没有/, /确认删掉/, /已经删掉，找不回来/],
    ['en', true, /Erase what “[^]*” holds for good\?/, /All that stands in it and in the record of its changes goes\. Only its name, what it is for, and who kept or changed it when are left\. Backups lose it after at most 30 days/, /Yes, erase it/, /is gone for good/],
  ] as const) {
    const { ref } = await keeps(lin, text ? { text: '# 交接\n\n页上的铜镜放好。\n', rows: undefined } : { text: '品名,单价\n页上的铜镜,1\n', rows: 1 }), b = await readerOf(s, lang)('mei'), p = await fill(ref), page = main(await b.open(`/confirm/${p['intent_id']}`))
    assert.match(page, asks); assert.match(page, stays); assert.match(page, yes); assert.equal(page.match(/<button(?! class="plain")/g), null); assert.doesNotMatch(page, /页上的铜镜|未提供|undefined|没有要填的|nothing to fill in/); if (lang === 'en') assert.doesNotMatch(page.replace(/器物价目\d+|报价时查单价|工作室（演示）/g, ''), /\p{Script=Han}/u); else assert.match(page, /<dt>行数<\/dt><dd>1<\/dd>/)
    assert.match(String(((await press(b, await b.open(`/do/ready/${p['intent_id']}`), 'yes')) as Obj)['text']), done); assert.deepEqual(await left(['页上的铜镜']), [])
  }
})
