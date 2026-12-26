/** One word that people write in more than one way is one word for a search. Made-up content. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { FOLD, fold } from '#domain/assets/rank.ts'
import { put, world } from './assets-fixtures.ts'

type Obj = Record<string, any>
/** In the title, and as it is asked for. */
const WAYS: Record<string, [string, string]> = {
  hamza: ['إدارة الأرشيف', 'ادارة الارشيف'], vowels: ['تدقيق النُّصوص', 'تدقيق النصوص'], stretched: ['مـــراجعة الفواتير', 'مراجعة الفواتير'], ending: ['خدمة الضيافه', 'الضيافة'], persian: ['بررسی کیفیت', 'بررسي كيفيت'], joiner: ['کتاب‌خانه', 'کتابخانه'],
  nukta: ['काग़ज़ की जाँच', 'कागज की जांच'], nasal: ['हिन्दी अनुवाद', 'हिंदी'], bengali: ['র‍্যাক পরিদর্শন', 'র্যাক'], khanda: ['হঠাৎ বন্ধ', 'হঠাত্'],
  umlaut: ['Häufigkeit messen', 'Haeufigkeit'], written: ['Pruefung der Belege', 'Prüfung'], sharp: ['Straßenplan zeichnen', 'Strassenplan'], both: ['Größentabelle', 'groessentabelle'], bare: ['Kündigungsfrist', 'kundigungsfrist'],
}
test('a method is found however its letters are written, in Arabic, Persian, Hindi, Bengali and German', async () => {
  const w = await world(), s = await w.session('zhou', 'codex', 'studio'); for (const [id, [title]] of Object.entries(WAYS)) await put(w, `${id}@1`, { title })
  const refs = async (q: Obj): Promise<string[]> => (await s.call('search_assets', q)).items.map((x: Obj) => x['ref'])
  for (const [id, [title, said]] of Object.entries(WAYS)) for (const query of [said, title]) assert.equal((await refs({ query }))[0], `${id}@1`, `${id}: ${query}`)
  assert.equal((await refs({ query: '没有这个词', also: ['Haeufigkeit'] }))[0], 'umlaut@1', 'other wordings as well')
  for (const query of ['Tuer', 'duty', 'value']) assert.deepEqual(await refs({ query }), [], query)
  for (const v of Object.values(WAYS).flat()) for (const text of [v, v.normalize('NFD'), v.toUpperCase()]) assert.equal((await w.sql(`SELECT ${FOLD('$1::text')} AS t`, [text]))[0]!['t'], fold(text), text)
})
