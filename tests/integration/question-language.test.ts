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
test('what holds for one region only is named with that limit for the whole language, and one code is one language', async () => {
  const lin = await someone()
  const k = kind(); await method(k, { languages: ['zh-TW'] }); const ask = (language: string) => lin.call('leave_question', { task_kind: k, text: '中文字幕怎么核对？', language })
  assert.equal((await ask('zh-CN')).before_sending, undefined); assert.ok((await ask('zh-TW')).before_sending.method)
  assert.ok((await ask('zh')).before_sending.method.limits.includes('仅限语言：zh-TW'), 'told less exactly, it is named with its limit, as the lookup does')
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
test('an addition may tell what was left out, or put it right while nobody has answered', async () => {
  const lin = await someone(), k = kind(), id = await leaves(lin, k, '字幕怎么核对？'); assert.equal((await row(id))['language'], null)
  await adds(lin, id, '补充：说的是法语', { language: 'fr' }); assert.equal((await row(id))['language'], 'fr'); const v = (await row(id))['version']
  const p = await lin.call('leave_question', { question_id: id, text: '写错了，是日语，在新加坡', language: 'ja', market: 'sg' }); assert.equal(p.preview['语言'], 'ja'); assert.equal(p.preview['原来的语言'], 'fr'); assert.equal(p.preview['原来的市场'], undefined); await lin.approve(p.intent_id); await lin.call('leave_question', {}, { intentId: p.intent_id })
  const q = await row(id); assert.deepEqual([q['language'], q['market'], q['version']], ['ja', 'sg', v + 1]); await rejects(answer(amy, id, v, { outcome: 'no_conclusion', text: '还没有定' }), 'CONFLICT')
  const open = await lin.call('leave_question', { question_id: id, text: '还是法语', language: 'fr' }); await lin.approve(open.intent_id); await answer(amy, id, v + 1, { outcome: 'no_conclusion', text: '还没有定' })
  await assert.rejects(lin.call('leave_question', {}, { intentId: open.intent_id })); assert.match((await rejects(lin.call('leave_question', { question_id: id, text: '再改一次', language: 'fr' }), 'INVALID')).message, /已经有人答复/); assert.equal((await row(id))['language'], 'ja')
})
test('a code that is no language is refused, with the one that was probably meant', async () => {
  const lin = await someone(), ask = async (language: string) => (await rejects(lin.call('leave_question', { task_kind: kind(), text: '字幕怎么核对？', language }), 'INVALID')).message
  for (const [wrong, right] of [['jp', 'ja'], ['cn', 'zh'], ['kr', 'ko'], ['JP', 'ja'], ['vn', 'vi'], ['ua', 'uk']] as const) assert.match(await ask(wrong), new RegExp(`“${wrong}”.*“${right}”`, 'i'))
  for (const none of ['any', 'all', 'xx', 'und', 'mul']) assert.match(await ask(none), /一个语言代码/)
  for (const fine of ['ja', 'zh-TW', 'zh_cn', 'yue', 'ms', 'eng', 'pt-BR']) assert.ok((await lin.call('leave_question', { task_kind: kind(), text: '字幕怎么核对？', language: fine })).intent_id)
})
test('a method for one region answers a question about the whole language, and both read the limit', async () => {
  const lin = await someone(), k = kind(), ref = await method(k, { languages: ['zh-CN'] }), id = await leaves(lin, k, '中文字幕怎么核对？', { language: 'zh' }), d = await desk(amy)
  const p = await d.call('handle_question', { question_id: id, version: 1, action: 'answer', outcome: 'already_answered', ref }); assert.deepEqual(p.preview['适用限制'], ['仅限语言：zh-CN']); await amy.approve(p.intent_id); await d.call('handle_question', {}, { intentId: p.intent_id }); assert.deepEqual((await receipt(lin, id))['limits'], ['仅限语言：zh-CN'])
  const tw = await leaves(lin, k, '繁体字幕怎么核对？', { language: 'zh-TW' }); await rejects(answer(amy, tw, 1, { outcome: 'already_answered', ref }), 'PRECONDITION')
})
test('a corrected condition may be the reason why it does not hold for them: both read for what it holds', async () => {
  const lin = await someone(), k = kind(), ref = await method(k, { languages: ['ja'], markets: ['JP'] }), id = await leaves(lin, k, '法语字幕怎么核对？', { language: 'fr', market: 'FR' }), d = await desk(amy), limits = ['仅限语言：ja', '仅限市场：JP']
  const p = await d.call('handle_question', { question_id: id, version: 1, action: 'answer', outcome: 'condition_corrected', ref }); assert.deepEqual(p.preview['适用限制'], limits); await amy.approve(p.intent_id); await d.call('handle_question', {}, { intentId: p.intent_id }); assert.deepEqual((await receipt(lin, id))['limits'], limits)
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

test('Singapore is a country and no language, and the preview says in words what an unlikely code stands for', async () => {
  const lin = await someone(), k = kind(), ask = (language: string) => lin.call('leave_question', { task_kind: k, text: '字幕怎么核对？', language }), named = async (language: string) => (await ask(language)).preview['语言名称']
  for (const sg of ['sg', 'SG']) assert.match((await rejects(ask(sg), 'INVALID')).message, /国家或地区.*语言/)
  assert.equal(await named('my'), '缅甸语（Burmese）'); assert.equal(await named('br'), '布列塔尼语（Breton）'); assert.equal(await named('sag'), '桑戈语（Sango）'); assert.equal(await named('sin'), '僧伽罗语（Sinhala）'); assert.equal(await named('mal'), '马拉雅拉姆语（Malayalam）')
  for (const usual of ['zh', 'zh-CN', 'zh_TW', 'en', 'ja', 'ko', 'fr', 'th', 'id', 'vi', 'fil', 'yue']) assert.equal(await named(usual), undefined, usual)
  const id = await leaves(lin, k, '字幕怎么核对？'), p = await lin.call('leave_question', { question_id: id, text: '说的是缅甸语', language: 'my-MM' }); assert.match(p.preview['语言名称'], /缅甸语/); assert.equal(p.preview['语言'], 'my-MM')
})
