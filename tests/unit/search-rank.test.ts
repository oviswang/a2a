import test from 'node:test'
import assert from 'node:assert/strict'
import { MOST_TERMS, asked, fold, nearest, sameWork, scores, spellings, standsOut, type Called } from '#domain/assets/rank.ts'

const texts = (...said: string[]) => asked(said).terms.map((t) => t.text)
/** What `query` is worth for each document, as [title, body, search words]; found the way the database does it. */
function rank(said: string[], docs: [string, string, string?][]): (number | null)[] {
  const q = asked(said), at = (body: string) => q.terms.flatMap((t, i) => (t.word ? new RegExp(`(?<![a-z0-9])${t.text.replace('.', '\\.')}`).test(fold(body)) : fold(body).includes(t.text)) ? [i] : [])
  return scores(q, docs.map(([title, body, words]) => ({ head: at(title), words: at(words ?? ''), body: at(body) })), docs.length)
}

test('accents, width, capitals and compatibility letters are one spelling', () => {
  assert.equal(fold('ＱＡ Étalonné PHỤ ĐỀ ﾁｪｯｸ Ł'), 'qa etalonne phu de チェック l')
  assert.deepEqual(texts('CAPTIONS'), texts('ｃａｐｔｉｏｎ'))
})
test('letters that are left out or written in another way are one spelling too, and different words stay different', () => {
  for (const same of [['إدارة', 'ادارة', 'اداره', 'إِدَارَة'], ['کیفی', 'كيفي', 'كيفى'], ['می‌روم', 'میروم'], ['काग़ज़', 'कागज'], ['हिन्दी', 'हिंदी'], ['জাতীয়', 'জাতীয়'], ['হঠাৎ', 'হঠাত্'], ['Straße', 'STRASSE', 'STRAẞE', 'strasse']]) assert.equal(new Set(same.map(fold)).size, 1, same.join())
  assert.equal(new Set(['ساب', 'صاب', 'কাল', 'খাল', 'काल', 'खाल', 'জাতীয', 'জাতীয়'].map(fold)).size, 8)
  assert.deepEqual([spellings(['Häufigkeit']), spellings(['Haeufigkeit', 'Steuer']), spellings(['caption overlap', 'Tuer', 'queue'])], [['Haeufigkeit'], ['Haufigkeit'], []])
  assert.deepEqual(nearest(['Prüfung'], ['beleg_pruefung', 'andere']).near, ['beleg_pruefung']); assert.deepEqual(nearest(['pruefung'], ['beleg_prüfung', 'andere']).near, ['beleg_prüfung'])
})
test('endings do not matter, words of grammar do not count, and scripts without spaces are cut into pieces', () => {
  assert.deepEqual([texts('expiry')[0], texts('overlapping')[0], texts('deliveries')[0]], ['expir', 'overlap', 'deliver'])
  assert.deepEqual(texts('What is the rule for this?'), ['rule']); assert.deepEqual(texts('the who').slice(0, 2), ['the', 'who'], 'unless there is nothing else')
  assert.deepEqual(texts('字幕检查'), ['字幕', '幕检', '检查']); assert(texts('คำบรรยาย').every((t) => [...t].length === 3))
  const long = asked(['春夏秋冬梅兰竹菊'.repeat(30) + [...Array(200)].map((_, i) => ` w${i}x`).join(''), 'caption overlap'])
  assert(long.terms.length <= MOST_TERMS); assert(long.terms.some((t) => t.text === 'overlap'), 'a long question leaves room for the other wordings')
})
test('rare words count more than common ones, a title more than a body, and neighbours more than scattered words', () => {
  const many = (n: number): [string, string][] => Array.from({ length: n }, (_, i) => [`设备检查 ${i}`, '逐项检查'])
  const [rare, common] = rank(['押韵 检查'], [['押韵', ''], ['检查', ''], ...many(12)]); assert(rare! > (common ?? 0))
  const [title, body] = rank(['押韵'], [['押韵', ''], ['其他', '押韵'], ...many(12)]); assert(title! > body!)
  const [near, far] = rank(['caption overlap'], [['caption overlap', ''], ['overlap in a caption', ''], ...many(12)]); assert(near! > far!)
})
test('one weak word in common shows nothing, unless it is all that was asked for', () => {
  const docs: [string, string][] = [['咖啡豆烘焙记录', ''], ...Array.from({ length: 14 }, (_, i): [string, string] => [`设备检查 ${i}`, ''])]
  assert(rank(['检查太阳能板的清洗周期', '太阳能 检查'], docs).every((s) => s === null))
  assert.equal(rank(['检查'], docs).filter((s) => s !== null).length, 14)
  assert.deepEqual(rank(['停车场在哪里'], docs).filter((s) => s !== null), [])
})
test('with only a few methods, no word is called common: a new organization finds its first method by a good part of its name', () => {
  const first: [string, string] = ['字幕时轴校验', '上一句没有消失，下一句已经出现，标出时间码重叠的两条字幕'], english: [string, string] = ['Caption timing check', 'Mark two captions that overlap in time']
  for (const said of ['检查字幕时轴', '字幕时间码重叠', '时轴校验怎么做']) { const [s] = rank([said], [first]); assert(s !== null, said) }
  for (const said of ['how to check caption overlap', 'captions overlapping']) { const [s] = rank([said], [english]); assert(s !== null, said) }
  const [timing, font] = rank(['字幕时轴 检查'], [first, ['字幕导出格式', '导出字幕时用 srt'], ['字幕字体规范', '统一用思源黑体']]); assert(timing! > (font ?? 0))
  assert.deepEqual(rank(['停车场在哪里', 'parking'], [first, english]), [null, null], 'still nothing for something else')
})
test('what every method says is found when nothing else was asked for', () => {
  const all = Array.from({ length: 30 }, (_, i): [string, string] => [`方法 ${i}`, '字幕时间码重叠要标出']); assert(rank(['字幕重叠'], all).every((s) => s !== null))
})
test('words that a method carries to be found by never pass one that is called so', () => {
  const others = Array.from({ length: 20 }, (_, i): [string, string] => [`设备领用登记 ${i}`, '登记姓名'])
  for (const said of [['字幕时轴校验'], ['caption timing'], ['字幕时轴校验', '片尾名单核对']]) {
    const [carries, called] = rank(said, [['我的方法', '', '字幕时轴校验 | 片尾名单核对 | caption timing check'], ['字幕时轴校验 caption timing check 片尾名单核对', ''], ...others]); assert(called! > carries!, said.join()); assert(carries! > 0)
  }
  const [carries, body] = rank(['字幕时轴校验'], [['我的方法', '', '字幕时轴校验'], ['另一个方法', '字幕时轴校验'], ...others]); assert(carries! > body!, 'but it does pass one that only mentions them')
})

const call = (kind: string, title = '', ...words: string[]): Called => ({ kinds: [kind], title, words })
test('a near name leads to the one that is for the same work, however the words are put', () => {
  for (const [said, one] of [['check_jar_label', call('jar_label_check')], ['jars_labels_checking', call('jar_label_check')], ['approve_loan', call('loan_approval')], ['live_stream_plan', call('livestream_plan')], ['livestream_plan', call('live_stream_plan')], ['检查罐子标签', call('x_y', '罐子标签检查')], ['label_of_the_jar', call('label_jar')], ['etiqueta_de_frasco', call('frasco_etiqueta')], ['ラベル確認', call('x_y', 'ラベルの確認')],
    ['tin_tag_check', call('jar_label_check', '', 'tin tag')], ['jar_sticker', call('jar_label_check', '', 'jar sticker')]] as [string, Called][]) assert.equal(standsOut(sameWork(said, [call('piano_moving', '搬钢琴'), one])), 1, said)
  assert.equal(standsOut(sameWork('jar_label_fr', [call('jar_label')], ['fr'])), 0, 'the language was said already'); assert.equal(standsOut(sameWork('jar_label_fr', [call('jar_label')])), -1)
})
test('another thing, another way round, a part of a name or a search word alone is not the same work', () => {
  for (const [said, one] of [['jar_label_size', call('jar_label_colour')], ['jar_label', call('jar_label_check')], ['loan_refusal', call('loan_approval')], ['en_zh_translation', call('zh_en_translation')], ['zh_en_translation', call('translation_en_zh')], ['word_to_pdf', call('pdf_to_word')], ['text_de', call('text_en')], ['social_reply', call('social_comment_reply')],
    ['cancel_after_shipping', call('cancel_before_shipping')], ['不寄罐子标签', call('x_y', '寄罐子标签')], ['中文转英文', call('x_y', '英文转中文')], ['罐子标签颜色', call('x_y', '罐子标签尺寸')], ['final_check', call('film_cut', '', 'final check')], ['jar', call('jars')], ['cover_title_size', call('cover_title_writing', '', 'cover title', 'picture width')]] as [string, Called][]) assert.equal(standsOut(sameWork(said, [one])), -1, said)
  // The same words say nothing by themselves once enough kinds of work here end in them.
  const many = ['jar', 'loan', 'tent', 'song'].flatMap((x) => [call(`${x}_check`), call(`${x}_review`)]); assert.equal(sameWork('review_check', [...many, call('odd_review', '', 'check review')])[8], null)
  const two = [call('jar_label', ''), call('tin', 'Label the jar')]; assert.equal(standsOut(sameWork('label_jar', two)), -1, 'two that say so'); assert.deepEqual(sameWork('jar_label_size', [...two, call('piano_moving')]), ['near', 'near', null])
})
test('work in the opposite direction, or with one side of it left open, is not the same work, whichever of its names stands whole', () => {
  const lyrics = call('lyrics_translation_ko_fr', 'Lyrics from Korean into French', 'lyrics translation', '歌词翻译'), sheet = call('sheet_export_csv_to_excel', 'Opening a list', 'sheet export'), money = call('price_conversion_usd_eur', 'Prices', 'price conversion'), menu = call('menu_translation', 'Menü', 'menu translation', 'es fr menu')
  for (const [said, one, ...known] of [['lyrics_translation_fr_ko', lyrics], ['translate_lyrics_french_to_korean', lyrics], ['lyrics_translation_french_korean', lyrics], ['lyrics_translation_fr', lyrics], ['lyrics_translation_korean', lyrics], ['lyrics_translation_ko', lyrics, 'ko'], ['lyrics_translation_fr_ko', lyrics, 'fr'], ['sheet_export_excel_to_csv', sheet], ['excel_csv_sheet_export', sheet], ['sheet_export_excel', sheet], ['price_conversion_eur_to_usd', money], ['price_conversion_usd', money], ['menu_translation_fr_es', menu], ['word_pdf_conversion', call('pdf_to_word_conversion')], ['lyrics_translation_french_korean', call('lyrics_translation_korean_french')]] as [string, Called, ...string[]][]) assert.equal(standsOut(sameWork(said, [one], known)), -1, said)
  for (const [said, one, ...known] of [['lyrics_translation_ko_to_fr', lyrics], ['translate_korean_lyrics_to_french', lyrics], ['lyrics_translation_korean_french', lyrics], ['lyrics_translation_ko_fr', lyrics, 'ko'], ['sheet_export_csv_to_excel', sheet], ['csv_to_excel_sheet_export', sheet], ['reply_to_letters', call('letter_reply')], ['english_menu_wording', call('menu_wording_en')]] as [string, Called, ...string[]][]) assert.equal(standsOut(sameWork(said, [one], known)), 0, said)
})
test('two search words do not add up to other work, and a list of words lends none of them', () => {
  const tent = call('tent_check', 'Checking a tent', 'tent poles', 'repair order'); assert.equal(standsOut(sameWork('tent_poles_repair', [tent])), -1); assert.equal(standsOut(sameWork('tent_poles_check', [tent])), 0)
  const words = 'check review reply report design setup tent song loan jar letter menu poster kite'.split(' '), all = call('general_work', words.join(', '), 'kite string', 'menu card'); for (const said of ['kite_string_design', 'menu_card_check', 'kite_string_report']) assert.equal(standsOut(sameWork(said, [all])), -1, said)
  assert.equal(standsOut(sameWork('kite_string', [all])), 0, 'what it says in so many words still counts'); assert.equal(standsOut(sameWork('kite_string_design', [call('kite_work', 'Design of a kite', 'kite string')])), 0)
})
