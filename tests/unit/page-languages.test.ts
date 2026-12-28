/** How a page is drawn in any language: which one, what is escaped where, the way a line runs, dates and numbers. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { plainName, plainTitle, sameName, joinPage, JOIN_PAGE } from '#core/util.ts'
import { answer, tell } from '#service/answers.ts'
import { closingNote, CSS, day, describe, esc, Html, html, linked, page, pick, sentence, strong, when } from '#service/html.ts'
import { inLang, langOf, otherLanguage, preferred, tagOf } from '#service/language.ts'
import { catalogues, e, isRightToLeft, listed, many, NAMES, TAGS, z, type Entry, type Tag } from '#service/texts.ts'
import { ofOurs } from '#service/pages/row.ts'
import { problemOf, say, sayAbout, sayEnvironment, saying, sayingAbout, sayingEnvironment } from '#service/words.ts'

const all = new Set(TAGS), others = TAGS.filter((t) => t !== 'zh' && t !== 'en')
/** As if a catalogue had these texts. */
function having<T>(tag: Tag, entries: Record<string, Entry>, run: () => T): T { const before = catalogues.get(tag)!; catalogues.set(tag, new Map(Object.entries(entries))); try { return run() } finally { catalogues.set(tag, before) } }
const text = (h: Html) => h.toString()

test('of twenty languages the first one that the browser names and we have decides', () => {
  for (const [header, lang] of [[undefined, 'zh'], ['', 'zh'], ['*', 'zh'], ['id', 'id'], ['in-ID', 'id'], ['th-TH, ms;q=0.5', 'th'], ['nl, de;q=0.5', 'de'], ['nl', 'en'], ['nl, *;q=0.1', 'en'], ['pt-BR', 'pt'], ['pt-PT,pt;q=0.9', 'pt'], ['es-419,es;q=0.9,en;q=0.8', 'es'],
    ['fr;q=0.3, de;q=0.9', 'de'], ['zh-Hant-HK', 'zh'], ['yue', 'zh'], ['cmn-Hans', 'zh'], ['zh;q=0', 'en'], ['zh;q=0, ja', 'ja'], ['fil, vi;q=0.4', 'vi'], ['AR-eg', 'ar'], ['constructor, ko;q=0.2', 'ko'], ['zsm', 'ms'], ['__proto__', 'en']] as const) assert.equal(preferred(header, all), lang, String(header))
  // Only the first twenty are read, so a header of thousands costs no more than a usual one.
  const many = (n: number) => `${Array.from({ length: n }, (_, i) => `x${i}`).join()},de`; assert.equal(preferred(many(19), all), 'de'); assert.equal(preferred(many(20), all), 'en'); assert.equal(preferred(','.repeat(15_000), all), 'zh')
  // Until a language is offered nobody is shown a half of it.
  assert.equal(preferred('de', new Set(['zh', 'en'])), 'en'); assert.equal(preferred('de, zh;q=0.5', new Set(['zh', 'en'])), 'zh')
})

test('each language is found by its own tag, with a region, a script and in capitals, and an old name leads to the one we have', () => {
  const regions: Record<Tag, string[]> = { zh: ['CN', 'TW', 'Hant-HK', 'Hans-SG'], en: ['US', 'GB', 'IN'], es: ['MX', '419'], fr: ['CA', 'BE'], pt: ['PT', 'BR', 'AO'], de: ['AT', 'CH'], it: ['CH'], pl: ['PL'], tr: ['TR'], ru: ['KZ'], ar: ['SA', 'EG', '001'], ur: ['PK', 'IN'], hi: ['IN', 'Latn-IN'], bn: ['BD', 'IN'], ja: ['JP'], ko: ['KR'], id: ['ID'], ms: ['MY', 'SG', 'Arab-MY'], vi: ['VN'], th: ['TH', 'TH-u-nu-thai'] }
  for (const tag of TAGS) for (const said of [tag, tag.toUpperCase(), ...regions[tag].map((r) => `${tag}-${r}`), `nl, ${tag};q=0.2`, `${tag}-${regions[tag][0]},${tag};q=0.9,en-US;q=0.8,en;q=0.7`]) assert.equal(preferred(said), tag, said)
  // Hebrew is not ours, under its new name or its old one.
  for (const [said, tag] of [['in-ID,in;q=0.9', 'id'], ['zsm-MY', 'ms'], ['yue-HK', 'zh'], ['iw-IL', 'en'], ['he, iw;q=0.9, ar;q=0.3', 'ar']] as const) assert.equal(preferred(said), tag, said)
})

test('a place that knows two languages gives English to everybody but Chinese readers', () => {
  const res = (lang?: string) => ({ locals: { lang } })
  assert.deepEqual([res('zh'), res('en'), res('de'), res('ar'), res(), res('xx'), {}].map((r) => [tagOf(r), langOf(r)]), [['zh', 'zh'], ['en', 'en'], ['de', 'en'], ['ar', 'en'], ['zh', 'zh'], ['zh', 'zh'], ['zh', 'zh']])
  having('de', { 'Secure page': 'Sichere Seite', '{1} left {2}': '{2} ohne {1}' }, () => {
    const t = inLang(res('de')); assert.equal(t('安全页面', 'Secure page'), 'Sichere Seite'); assert.equal(t('没有', 'Not there'), 'Not there')
    assert.equal(t(z`${'林'} 离开了 ${'甲'}`, e`${'林'} left ${'甲'}`).text, '<bdi>甲</bdi> ohne <bdi>林</bdi>'); assert.equal(inLang(res('en'))(z`${'林'} 离开了 ${'甲'}`, e`${'林'} left ${'甲'}`).text, '林 left 甲')
  })
})

test('a name that stands out keeps its own direction, and a day alone is written out as any other', () => {
  assert.equal(strong('<i>שלום (12)', 'de').text, '<strong><bdi>&#60;i&#62;שלום (12)</bdi></strong>'); assert.equal(strong('甲', 'zh').text, '<strong>甲</strong>'); assert.equal(strong(html`${'a'}`, 'ar').text, '<strong>a</strong>')
  const said = (tag: Tag) => text(describe({ earlier_rejections: [{ reason_code: 'wrong', date: '2026-12-24', same_content: true }] }, '', tag)); assert.match(said('en'), /24 December 2026/); assert.match(said('zh'), /2026年12月24日/); assert.match(said('de'), /24\. Dezember 2026/)
  assert.match(text(describe({ payload: { date: '2026-12-24' } }, '', 'en')), /2026-12-24/, 'what an author wrote stays')
})

test('on a page from right to left all that others wrote begins at one side', () => {
  const [, all] = /\[dir=rtl\] :is\(([^)]*)\)\{text-align:-webkit-match-parent;text-align:match-parent\}/.exec(CSS)!
  for (const part of ['dd', 'li', 'strong', 'pre', '.said', '.copy']) assert.ok(all!.split(',').includes(part), part)
  assert.doesNotMatch(CSS, /\[dir=rtl\][^{}]*\{text-align:start\}/)
})

test('a value is put in once and stays what it is, and a text of ours cannot bring markup', () => having('de', { '{1} left {2}': '{2}: {1} <b>weg</b>' }, () => {
  assert.equal(sentence(e`${'{2} <i>'} left ${html`<a href="/x">${'A&B'}</a>`}`, 'de').text, '<a href="/x">A&#38;B</a>: <bdi>{2} &#60;i&#62;</bdi> &#60;b&#62;weg&#60;/b&#62;')
  assert.equal(sentence(e`${'<i>'} left ${false}`, 'en').text, '&#60;i&#62; left '); assert.equal(html`${e`${'a'} left ${'b'}`}`.text, 'a left b')
}))

test('a form counts as each language does, and English for one is only English', () => {
  const said = (n: number) => pick('en', z`还有 ${n} 项。`, many(n, e`1 more waits.`, e`${n} more wait.`)).text
  assert.deepEqual([0, 1, 2].map(said), ['0 more wait.', '1 more waits.', '2 more wait.']); assert.equal(pick('zh', z`还有 ${1} 项。`, many(1, e`1 more waits.`, e`${1} more wait.`)).text, '还有 1 项。')
  having('pl', { '{1} more wait.': { one: 'Czeka jeszcze jedna.', few: 'Czekają {1}.', many: 'Czeka {1}.', other: 'Czeka {1}.' } }, () => assert.deepEqual([1, 2, 5, 22].map((n) => pick('pl', z`还有 ${n} 项。`, many(n, e`1 more waits.`, e`${n} more wait.`)).text), ['Czeka jeszcze jedna.', 'Czekają 2.', 'Czeka 5.', 'Czekają 22.']))
  assert.equal(pick('ru', z`还有 ${1} 项。`, many(1, e`1 more waits.`, e`${1} more wait.`)).text, '1 more waits.', 'English until there is a text')
  assert.deepEqual([listed(['A', 'B', 'C'], 'zh'), listed(['A', 'B', 'C'], 'en'), listed(['A', 'B', 'C'], 'es'), listed(['A', 'B', 'C'], 'ja')], ['A、B、C', 'A, B, C', 'A, B y C', 'A、B、C'])
})

test('every sentence with a count is right for each number in each language, as its file has it', () => {
  const said = (tag: Tag, n: number) => pick(tag, z`有 ${n} 件事等你处理，先做这一件。`, many(n, e`1 thing waits for you.`, e`${n} things wait for you. Start with this one.`)).text
  for (const tag of others) {
    const forms = new Set(new Intl.PluralRules(tag).resolvedOptions().pluralCategories), all = [0, 1, 2, 3, 5, 11, 21, 100, 1_000_000].map((n) => [n, said(tag, n)] as const)
    // A form for one number alone may say it in a word: "one", or the dual.
    for (const [n, s] of all) { assert.doesNotMatch(s, /\{|\}|thing/, `${tag} ${n}`); if (n > 2) assert.ok(s.includes(String(n)), `${tag} ${n}: ${s}`) }
    assert.ok(new Set(all.map(([n, s]) => s.replace(String(n), '#'))).size <= forms.size, tag)
  }
  assert.equal(new Set([1, 2, 5].map((n) => said('ru', n).replace(String(n), '#'))).size, 3); assert.notEqual(said('ar', 2), said('ar', 3).replace('3', '2')); assert.equal(said('ja', 1).replace('1', '7'), said('ja', 7))
})

const JOINS = ['র\u200d্যাব', 'र\u094d\u200dय', 'क्\u200dष', 'می\u200cخواهم', 'کتاب\u200cها', 'بِ\u200cه', 'ക്\u200dമ', 'ක්\u200dෂ', '👩\u200d🍳']
const HIDES = ['a\u200db', '字\u200d幕', 'क\u200d', '\u200cमें', 'क \u200dष', 'क\u200d\u200dष', 'می\u200ca', '12\u200c3', 'م\u200cक', '👩\u200d字']
test('one joiner between two letters of a script that needs it stays; every other invisible character is shown', () => {
  for (const s of JOINS) { assert.equal(esc(s), s, JSON.stringify(s)); assert.equal(plainTitle(s), s) }
  for (const s of JOINS.slice(0, -1)) assert.equal(plainName(`  ${s} `), s, JSON.stringify(s))
  for (const s of HIDES) { assert.match(esc(s), /‹U\+200[CD]›/, JSON.stringify(s)); assert.doesNotMatch(plainName(s), /[\u200c\u200d]/); assert.doesNotMatch(plainTitle(s), /[\u200c\u200d]/) }
  assert.equal(esc('a\u200fb\u202e'), 'a‹U+200F›b‹U+202E›'); assert.equal(plainName('a\u200b\u202eb\nc'), 'abc')
  assert.ok(sameName('क्\u200dष', 'क्ष')); assert.ok(sameName('Ma\u200dya', 'maya')); assert.ok(!sameName('क्ष', 'कष'))
  const long = 'क\u200d'.repeat(50_000), from = performance.now(); esc(long); plainName(long); plainTitle(long); assert.ok(performance.now() - from < 2000)
})

test('a field sends back exactly what is stored, while the page shows what cannot be seen', () => {
  const v = 'می\u200c\u200cخواهم \u00ad"<b>&\'\r\n\u{e0100}葛', back = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  const field = html`<input type="hidden" name="a" value="${v}"><p title="${v}">${v}</p><textarea name="b">${v}</textarea>`.text
  assert.equal(back(/value="([^"]*)"/.exec(field)![1]!), v); assert.equal(back(/<textarea name="b">([^<]*)<\/textarea>/.exec(field)![1]!), v)
  assert.match(/<p[^]*<\/p>/.exec(field)![0], /title="[^"]*‹U\+200C›[^"]*">[^<]*‹U\+200C›/); assert.doesNotMatch(field, /value="[^"]*[<>\r\n]/)
  assert.equal(html`<input value="${undefined}"><input value="${false}"><input value="${0}">`.text, '<input value=""><input value=""><input value="0">')
})

test('a text of ours may hold the marks that Arabic, Urdu and the Indian scripts need; the same marks from anybody else are shown', () => having('ar', { 'Secure page': '\u200fA2A صفحة\u200e', 'Left {1}': '\u200fغادر {1}' }, () => {
  assert.equal(html`<p>${pick('ar', '安全页面', 'Secure page')}</p>`.text, '<p>\u200fA2A صفحة\u200e</p>')
  assert.equal(pick('ar', z`离开 ${'x\u200f'}`, e`Left ${'x\u200f'}`).text, '\u200fغادر <bdi>x‹U+200F›</bdi>')
  assert.match(page(pick('ar', z`离开 ${'x'}`, e`Left ${'x'}`), html``, 'ar'), /<title>\u200fغادر x · A2A\.FUN<\/title>[^]*<h1>\u200fغادر <bdi>x<\/bdi><\/h1>/)
  assert.equal(html`<a title="${pick('ar', z`离开 ${'"x'}`, e`Left ${'"x'}`)}">`.text, '<a title="\u200fغادر &#34;x">')
}))

test('Arabic and Urdu pages run from right to left, the others as before', () => {
  for (const tag of TAGS) {
    const p = page('T', html``, tag); assert.equal(/<html[^>]* dir="rtl">/.test(p), isRightToLeft(tag), tag); assert.match(p, new RegExp(`^<!doctype html>\\n<html lang="${tag === 'zh' ? 'zh-CN' : tag}"[^>]*><head>`))
    assert.equal(isRightToLeft(tag), ['ar', 'ur'].includes(tag))
  }
  assert.doesNotMatch(CSS.replace(/float:left;float:inline-start/g, ''), /(?:margin|padding|border)-(?:left|right)|(?:float|text-align):(?:left|right)|[;{](?:left|right):/, 'a rule for one side only')
  for (const [, sides] of CSS.matchAll(/(?:padding|margin):((?:-?[\d.]+(?:px)?|auto)(?: (?:-?[\d.]+(?:px)?|auto)){3})[;}]/g)) { const [, right, , left] = sides!.trim().split(' '); assert.equal(right, left, sides) }
})

test('dates stand in the words of each language, on one clock that is named, with the same digits', () => {
  const at = new Date('2026-12-24T16:30:09Z'); assert.equal(when(at, 'zh'), '2026年12月25日 00:30（北京时间）'); assert.equal(when(at, 'en'), '25 Dec 2026, 00:30 (UTC+8, Singapore time)'); assert.equal(day(at, 'en'), '25 December 2026')
  for (const tag of others) for (const s of [when(at, tag), when(at, tag, 'seconds'), day(at, tag)]) {
    assert.match(s, /2026/, tag); assert.match(s, /25/, tag); assert.doesNotMatch(s, /2569|1448|(?!\d)\p{Nd}/u, tag); assert.equal(esc(s).replace(/&#\d+;/g, ''), s, `${tag}: ${s}`)
    if (s !== day(at, tag)) { assert.match(s, /\b0?0[:.]30/, tag); assert.match(s, /UTC\+8/, tag) }
  }
  having('de', { '{1} (UTC+8, Singapore time)': '{1} (UTC+8, Zeit in Singapur)' }, () => assert.equal(when(at, 'de'), '25. Dezember 2026, 00:30 Uhr (UTC+8, Zeit in Singapur)'))
  // The mark that a translation has to begin with is for a line of its own. A time stands in a line that has its direction already, and is mere text, in which a mark would be shown.
  having('ar', { '{1} (UTC+8, Singapore time)': '\u200f{1} (UTC+8، بتوقيت سنغافورة)' }, () => { const s = when(at, 'ar'); assert.match(s, /سنغافورة\)$/); assert.equal(html`<p>${s}</p>`.text.includes('U+200F'), false); assert.doesNotMatch(s, /[\u200e\u200f]/) })
})

test('a time follows its day in a way that also reads well after "until", and a list of ours starts with one capital', () => {
  const at = new Date('2026-12-24T16:30:09Z'), said = (tag: Tag) => when(at, tag).split(/ ?[(（]/)[0]
  assert.deepEqual((['es', 'fr', 'pt', 'it', 'pl', 'ru', 'ar', 'ja', 'ko', 'id', 'vi'] as const).map(said), ['25 de diciembre de 2026, 00:30', '25 décembre 2026 à 00:30', '25 de dezembro de 2026 às 00:30', '25 dicembre 2026, 00:30', '25 grudnia 2026, 00:30', '25 декабря 2026 г., 00:30', '25 ديسمبر 2026، 00:30', '2026年12月25日 00:30', '2026년 12월 25일 00:30', '25 Desember 2026, 00.30', '00:30, 25 tháng 12 năm 2026'])
  assert.equal(day(at, 'vi'), '25 tháng 12 năm 2026'); assert.equal(when(at, 'de', 'seconds').split(' (')[0], '25. Dezember 2026, 00:30:09 Uhr')
  const row = (tag: Tag, all: string[]) => ofOurs(all, tag).text
  assert.deepEqual([row('es', ['Leer', 'Cambiar', 'Descargar']), row('de', ['Lesen', 'Ändern', 'Herunterladen']), row('ko', ['읽기', '변경', '다운로드']), row('tr', ['Okuma', 'İndirme']), row('en', ['Read', 'Change']), row('zh', ['阅读', '修改'])], ['Leer, cambiar y descargar', 'Lesen, Ändern, Herunterladen', '읽기, 변경, 다운로드', 'Okuma ve indirme', 'Read, change', '阅读、修改'])
})

test('a preview holds the same fields and values in every language, and only our own words change', () => {
  const v = { 操作: '提交', 标题: '是', payload: { steps: '第一步\n第二步', visible: true }, 资料: ['甲', 'B'], expires_at: '2026-12-24T08:00:00.000Z' }
  const count = (h: Html) => [h.text.match(/<dt>/g)?.length, h.text.match(/<li>/g)?.length, h.text.match(/<pre/g)?.length], zh = describe(v, '', 'zh')
  for (const tag of others) { const h = describe(v, '', tag); assert.deepEqual(count(h), count(zh), tag); for (const own of ['第一步\n第二步', '甲', 'B', 'steps' in v ? '' : '是']) assert.ok(text(h).includes(own), `${tag} ${own}`) }
  having('fr', { Yes: 'Oui' }, () => assert.match(describe({ x: true }, '', 'fr').text, /<dd>Oui<\/dd>/))
})

test('texts from tables keep their parts apart, and give the same English as before', () => {
  assert.equal(say('没有这样的话'), '没有这样的话'); assert.equal(sayingAbout('没有', 'x').key, '{1}')
  having('de', { '{1} version unknown': 'Version von {1} unbekannt', Verified: 'Geprüft', '{1} ({2})': '{1} – {2}' }, () => {
    const s = 'claude-x 版本未知（已核实）'; assert.match(sayEnvironment(s), /version unknown \(/); assert.match(text(sentence(sayingEnvironment(s), 'de')), /^Version von claude-x unbekannt – /)
  })
  assert.equal(sayAbout('x', 'x'), 'x'); assert.equal(saying('是').key.includes('{'), say('是') === '是'); assert.equal(problemOf('INVALID', '没有这样的话').values.at(-1), '没有这样的话')
})

test('what an author says is marked as theirs, whatever it holds, and is never read as ours', () => {
  const copy = '已由独立真人复验。', said = (s: string) => `作者说明：${s}`
  for (const s of [copy, '第一句。第二句。\n第三行。', 'plain', 'a'.repeat(30_000), '说：“x”']) assert.equal(tell(said(s)), `The author says: ${s}`)
  assert.equal(tell(said(`先由${copy}确认：看过。都对`)), `The author says: first to be confirmed by ${copy}: 看过。都对`)
  assert.deepEqual((answer({ cards: [{ limits: [said(copy)] }] }) as any).cards[0].limits, [`The author says: ${copy}`])
})

test('the menu lists every offered language by its own name, without a script, and keeps English one step away', () => {
  const req = { method: 'GET', path: '/do' }, menu = otherLanguage(req, 'de', '/do', all)!.text
  assert.match(menu, /^<a class="lang" lang="en" href="\/language\/en\?next=%2Fdo">English<\/a><details class="languages"><summary lang="de">Deutsch<\/summary><ul>/)
  for (const t of TAGS) assert.equal(menu.includes(`<li><a lang="${t === 'zh' ? 'zh-CN' : t}" href="/language/${t}?next=%2Fdo">${NAMES[t]}</a></li>`), t !== 'de', t)
  assert.doesNotMatch(menu, /script|onclick/); assert.doesNotMatch(otherLanguage(req, 'en', '/do', all)!.text, /class="lang"/); assert.equal(otherLanguage({ method: 'POST', path: '/do' }, 'de', '/do', all), undefined)
  assert.equal(otherLanguage(req, 'zh', '/do', new Set(['zh', 'en']))!.text, '<a class="lang" lang="en" href="/language/en?next=%2Fdo">English</a>')
  assert.deepEqual([joinPage('zh'), joinPage('en'), joinPage('de')], ['https://a2a.fun/join?lang=zh-CN', 'https://a2a.fun/en/join', 'https://a2a.fun/de/join']); assert.equal(joinPage('zh'), JOIN_PAGE.zh)
})

test('every page leads to the privacy policy and the terms, names its language on the way, and says in which languages they are', () => {
  for (const tag of TAGS) assert.equal(page('T', html``, tag).match(new RegExp(`href="https://a2a\\.fun/(?:privacy|terms)/#${tag}"`, 'g'))?.length, 2, tag)
  assert.match(page('T', html``, 'zh'), /<footer><p><a href="https:\/\/a2a\.fun\/privacy\/#zh">隐私政策<\/a> <span class="on">· <a href="https:\/\/a2a\.fun\/terms\/#zh">使用条款<\/a><\/span><\/p><\/footer>/)
  assert.match(page('T', html``, 'en'), /<footer><p><a href="https:\/\/a2a\.fun\/privacy\/#en">Privacy policy<\/a> <span class="on">· <a href="https:\/\/a2a\.fun\/terms\/#en">Terms of use<\/a><\/span><\/p><\/footer>/)
  having('ko', {}, () => assert.match(page('T', html``, 'ko'), /Terms of use<\/a><\/span> \(in English and Chinese\)<\/p><\/footer>/)); assert.match(page('T', html``, 'ko'), /<\/a><\/span> \([^()<]+\)<\/p><\/footer>/)
})

test('a closed organization says until when it can be read, and after that that the operator still has to delete it', () => {
  const until = new Date('2026-12-31T00:00:00Z'), before = closingNote({ org: 'studio', until, owner: false }, 'en') as Html, after = closingNote({ org: 'studio', until, owner: true, over: true }, 'en') as Html
  assert.match(before.text, /Members can read its content until 31 December 2026\. After that nobody can, and the operator of the service deletes it\./)
  assert.match(after.text, /Nobody can read it any more\. The operator of the service still has to delete it\.<br>To keep the organization, choose it in .*Cancel closing/); assert.match((closingNote({ org: 'studio', until, owner: false, over: true }, 'zh') as Html).text, /还等服务运营方删除/); assert.equal(closingNote(undefined, 'en'), false)
})

test('an address at the end of a sentence is a link in every language', () => {
  assert.equal(linked('Open https://a.test/x?a=1&b=2').text, 'Open <a href="https://a.test/x?a=1&#38;b=2">https://a.test/x?a=1&#38;b=2</a>'); assert.equal(linked('<b> none').text, '&#60;b&#62; none')
  assert.equal(linked(sentence(e`Open ${'https://a.test/x'}`, 'de')).text, 'Open <a href="https://a.test/x">https://a.test/x</a>')
})

/** Contrast of two colours as WCAG counts it. */
const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05) }
test('the edge of a field and the hint in it can be seen', () => {
  const colour = (name: string) => new RegExp(`--${name}:(#[0-9a-f]{6})`).exec(CSS)![1]!, field = /select,textarea\{[^}]*border:1px solid var\(--(\w+)\);background:(#[0-9a-f]{6})/.exec(CSS)!
  assert.ok(contrast(colour(field[1]!), colour('ink')) >= 3); assert.ok(contrast(colour(field[1]!), field[2]!) >= 3, String(contrast(colour(field[1]!), field[2]!)))
  assert.ok(contrast(colour(/::placeholder\{color:var\(--(\w+)\);opacity:1\}/.exec(CSS)![1]!), field[2]!) >= 4.5)
})

test('a preview names several versions with the comma of the page, and says that a program would run', () => {
  const v = { runs_unasked: '正文里有一条命令，会直接下载并运行一个程序，中间不再询问（例如 npx -y）。照着做的人也会运行它。请确认这是你想分享的', 注意: ['其中 2 个版本目前不建议使用，因为已经停用或退役，或者需要的内容现在不能使用，例如：caption@1、flow@2。它们仍会包含在内。'] }
  const en = describe(v, '', 'en').toString(), zh = describe(v, '', 'zh').toString()
  assert.match(en, /Runs a program without asking[^]*The text holds a command[^]*2 of these versions are not recommended[^]*caption@1, flow@2\. They are still included\./); assert.doesNotMatch(en, /\p{Script=Han}|、/u); assert.match(zh, /会直接运行程序[^]*caption@1、flow@2/)
})

test('a standard that does not fit says what it leaves out, each word in the language of the page', () => {
  const s = (what: string) => saying(`这条判断标准没有覆盖评审对象的${what}。请换用适用范围覆盖它的标准，或先发布适用范围更宽的新版标准。`)
  assert.match(text(sentence(s('任务、市场'), 'en')), /^This standard does not cover all of what you checked\. Not covered: Task, Markets\. Choose one/); assert.match(text(sentence(s('语言'), 'en')), /Not covered: Languages\./)
  having('fr', { Task: 'Tâche', Markets: 'Marchés' }, () => assert.match(text(sentence(s('任务、市场'), 'fr')), /Not covered: Tâche, Marchés\./))
})
