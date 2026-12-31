/** The language and the market a question is about: told beside it, never read from its words, kept with it, and in the way of an answer that does not hold for them. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { put, traces } from './assets-fixtures.ts'
import { rejects } from '../harness.ts'
import { about, office, type Obj } from './office.kit.ts'

const { w, amy, mei, desk, someone, leaves, adds, answer, receipt, row } = await office()
const left = async (id: string): Promise<Obj> => (await amy.call('list_questions')).questions.find((q: Obj) => q['question_id'] === id)
let n = 0
const kind = (): string => `cut_${n += 1}`
const method = (k: string, more: Obj): Promise<string> => put(w, `m-${k.replace('_', '-')}@1`, { title: `${k} 的核对`, about: about(k, more) })

test('a method for Japanese is not named for a question about French, nor while nobody said which language', async () => {
  const yang = await someone()
  const k = kind(), ref = await method(k, { languages: ['ja'] }), before = async (more: Obj = {}) => (await yang.call('leave_question', { task_kind: k, text: '法语节目的字幕怎么核对？', ...more })).before_sending
  const untold = await before(); assert.equal(untold?.method, undefined); assert.deepEqual(untold?.tell_first, ['language']); assert.doesNotMatch(JSON.stringify(untold), new RegExp(ref.split('@')[0]!))
  assert.equal(await before({ language: 'fr' }), undefined, 'told, and nothing fits')
  assert.equal((await before({ language: 'ja' })).method.ref, ref); assert.equal((await before({ language: 'JA_jp' })).method.ref, ref, 'the language covers its region')
})
test('what holds for one region only does not fit the whole language, and one code is one language', async () => {
  const lin = await someone()
  const k = kind(); await method(k, { languages: ['zh-TW'] }); const ask = (language: string) => lin.call('leave_question', { task_kind: k, text: '中文字幕怎么核对？', language })
  assert.equal((await ask('zh')).before_sending, undefined); assert.equal((await ask('zh-CN')).before_sending, undefined); assert.ok((await ask('zh-TW')).before_sending.method)
  for (const several of ['ja, fr', 'ja和fr', '日语']) assert.match((await rejects(ask(several), 'INVALID')).message, /一个语言代码/)
})
test('the condition is asked for only where telling it leads to one method', async () => {
  const lin = await someone()
  const both = kind(); await method(both, { languages: ['ja'] }); await put(w, `${both.replace('_', '-')}-b@1`, { title: '另一个', about: about(both, { languages: ['ja'] }) })
  assert.equal((await lin.call('leave_question', { task_kind: both, text: '字幕怎么核对？' })).before_sending, undefined)
  const market = kind(), ref = await method(market, { markets: ['sg'] }), ask = async (more: Obj = {}) => (await lin.call('leave_question', { task_kind: market, text: '字幕怎么核对？', ...more })).before_sending
  assert.equal(await ask(), undefined); assert.equal(await ask({ market: 'hk' }), undefined); assert.equal((await ask({ market: 'SG' })).method.ref, ref)
  const twice = kind(); await method(twice, { markets: ['sg'], languages: ['ja'] }); assert.equal((await lin.call('leave_question', { task_kind: twice, text: '字幕怎么核对？' })).before_sending, undefined, 'the market would still be missing')
})
test('both are shown before the yes, kept with the question, and gone when it is taken back or erased', async () => {
  const lin = await someone()
  const k = kind(), p = await lin.call('leave_question', { task_kind: k, text: '字幕怎么核对？', language: 'fr', market: 'fr-paris-only' }); assert.equal(p.preview['语言'], 'fr'); assert.equal(p.preview['市场'], 'fr-paris-only')
  await lin.approve(p.intent_id); const { question_id: id } = await lin.call('leave_question', {}, { intentId: p.intent_id }), q = await left(id); assert.equal(q['language'], 'fr'); assert.equal(q['market'], 'fr-paris-only')
  const mine = await receipt(lin, id); assert.equal(mine['language'], 'fr'); assert.equal(mine['market'], 'fr-paris-only')
  await lin.call('withdraw_question', { question_id: id }); const gone = await row(id); assert.equal(gone['language'], null); assert.equal(gone['market'], null); assert.deepEqual((await traces(w, 'fr-paris-only')).filter((t) => t !== 'logs'), [])
  const other = await leaves(lin, k, '字幕怎么核对？', { language: 'fr', market: 'erased-market' }); await (await desk(amy)).confirmed('handle_question', { question_id: other, version: 1, action: 'erase' }); assert.deepEqual(await traces(w, 'erased-market'), []); assert.equal((await row(other))['language'], null)
})
test('an addition may tell what was left out, and never changes what was told', async () => {
  const lin = await someone()
  const k = kind(), id = await leaves(lin, k, '字幕怎么核对？'); assert.equal((await row(id))['language'], null)
  await adds(lin, id, '补充：说的是法语', { language: 'fr' }); assert.equal((await row(id))['language'], 'fr')
  await rejects(lin.call('leave_question', { question_id: id, text: '再补充一句', language: 'ja' }), 'INVALID'); assert.equal((await row(id))['language'], 'fr')
})
test('the same words about another language take the place of the earlier preview', async () => {
  const lin = await someone()
  const k = kind(), one = await lin.call('leave_question', { task_kind: k, text: '这一种怎么核对？', language: 'fr' }), two = await lin.call('leave_question', { task_kind: k, text: '这一种怎么核对？', language: 'ja' })
  assert.notEqual(two.intent_id, one.intent_id); assert.equal((await w.sql('SELECT status FROM confirmations WHERE id=$1', [one.intent_id]))[0]!['status'], 'cancelled')
})
test('a method that does not hold for what was asked is no answer, and it is said what is missing', async () => {
  const yang = await someone()
  const k = kind(), ja = await method(k, { languages: ['ja'], markets: ['jp'] }), id = await leaves(yang, k, '字幕怎么核对？', { language: 'fr', market: 'jp' })
  assert.match((await rejects(answer(amy, id, 1, { outcome: 'already_answered', ref: ja }), 'PRECONDITION')).message, /语言 fr/)
  const market = await leaves(yang, k, '另一处怎么核对？', { language: 'ja', market: 'fr' }); assert.match((await rejects(answer(amy, market, 1, { outcome: 'already_answered', ref: ja }), 'PRECONDITION')).message, /市场 fr/)
  const fits = await leaves(yang, k, '第三处怎么核对？', { language: 'ja-JP', market: 'JP' }); assert.equal((await answer(amy, fits, 1, { outcome: 'already_answered', ref: ja })).status, 'answered'); assert.equal((await receipt(yang, fits))['limits'], undefined, 'both were named and both fit')
})
test('questions about two languages dealt with together need a method for both', async () => {
  const lin = await someone(), yang = await someone()
  const k = kind(), ja = await method(k, { languages: ['ja'] }), a = await leaves(yang, k, '日语字幕怎么核对？', { language: 'ja' }), b = await leaves(lin, k, '法语字幕怎么核对？', { language: 'fr' })
  await (await desk(amy)).confirmed('handle_question', { question_id: a, version: 1, action: 'merge', with_question_id: b, text: '同一类问题' }); const v = (await row(a))['version']
  await rejects(answer(amy, a, v, { outcome: 'already_answered', ref: ja }), 'PRECONDITION'); assert.equal((await row(b))['status'], 'being_looked_at')
})
test('where nobody said it, whoever answers and whoever asked read for what the method holds', async () => {
  const yang = await someone()
  const k = kind(), ja = await method(k, { languages: ['ja'], markets: ['jp', 'sg'] }), id = await leaves(yang, k, '字幕怎么核对？', { market: 'jp' })
  const d = await desk(mei), p = await d.call('handle_question', { question_id: id, version: 1, action: 'answer', outcome: 'already_answered', ref: ja }); assert.deepEqual(p.preview['适用限制'], ['仅限语言：ja'])
  await mei.approve(p.intent_id); await d.call('handle_question', {}, { intentId: p.intent_id }); assert.deepEqual((await receipt(yang, id))['limits'], ['仅限语言：ja'])
})
