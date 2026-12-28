/** The texts of the pages in every language: what the source needs, what each file in apps/service/texts/ has, and which languages may be offered. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { catalogues, htmlLang, inSource, NAMES, offered, TAGS, type Entry } from '#service/texts.ts'
import { ALIKE, catalogueFile, check, digest, texts, wasChecked } from '../../scripts/texts.ts'
import { ROOT } from '../source.ts'
import { allOps } from '#domain/registry.ts'

const { needs, untagged } = texts()

test('the reader finds the texts of every page, with their Chinese, and numbers what is put into them', () => {
  assert.ok(needs.size > 1500, String(needs.size))
  for (const [en, zh] of [['Secure page', '安全页面'], ['{1} (UTC+8, Singapore time)', ''], ['{1} changes to {2}', '{} 改为 {}'], ['Confirmed. Go back to your agent to continue.', '已确认。请回到你的智能体继续。']] as const) assert.equal(needs.get(en)?.zh, zh, en)
  for (const file of ['web.ts', 'oauth.ts', 'html.ts', 'words.ts', 'messages.ts', 'pages/act.ts', 'pages/confirm.ts', 'pages/join.ts', 'pages/keeping.ts', 'pages/people.ts', 'pages/questions.ts']) assert.ok([...needs.values()].some((n) => n.where.includes(file)), file)
  assert.deepEqual([...needs.keys()].filter((k) => /\p{Script=Han}|\{\w?\}/u.test(k.replace(/\{\d+\}/g, ''))), [])
  assert.ok(needs.get('Secure page')!.agree)
  // Whatever stands on a page where somebody decides is read back by a second translator. Reasons for a refusal, which only the tables of answers hold, are not.
  for (const s of ['This version can never be used. This cannot be undone.', 'Approve', 'Record my check and approve', 'Yes, export', 'Once the file has left this place, nobody can take back what is in it. Give it only to people who should see it.', 'Yes, take it back']) assert.ok(needs.get(s)?.agree, s)
  assert.deepEqual([...needs].filter(([, n]) => !n.agree && n.where.some((f) => f.startsWith('pages/') && !['pages/refused.ts', 'pages/row.ts', 'pages/copyable.ts'].includes(f))).map(([k]) => k), []); assert.ok([...needs.values()].some((n) => !n.agree))
})

test('refusals of the steps that a page carries out are among them, and no page tells people the name of a tool', () => {
  const zh = [...needs.values()].map((n) => n.zh).join('\n')
  for (const s of ['组织正在注销，不能恢复或开启这些功能', '恢复或开启功能需要所有者重新查看并确认', '你确认之后，又有人可以看这项内容的全部版本', '指定的成员在你确认后离开并重新加入过', '不能移除自己', '对方还没有维护人权限', '你已经是该组织的成员', '还没有独立真人复验通过', '你的提案要由另一位维护人处理']) assert.ok(zh.includes(s), s)
  const tools = new RegExp(`\\b(?:${allOps.map((o) => o.name).filter((n) => n.includes('_')).join('|')})\\b`), named = [...needs].filter(([en]) => tools.test(en))
  assert.deepEqual(named.filter(([, n]) => n.where.some((w) => w !== 'messages.ts')), []); assert.deepEqual(named.map(([, n]) => n.zh.slice(0, 16)), ['确认已过期，请重新预览。', '这项内容可能有你看不到的版本，所'], 'refusals for agents: the pages have their own words, or do not offer it')
})

/** Texts with a value already in them, which no catalogue can know. A file only ever gets fewer; one that is done is taken off the list. */
const STILL: Record<string, number> = {}
test('a text with a value in it keeps the two apart: t(z`…`, e`…`)', () => {
  for (const [file, all] of untagged) assert.ok(all.length <= (STILL[file] ?? 0), `${file}: write these as z\`…\`, e\`…\`:\n${all.join('\n')}`)
})

test('every language of the website has a file, and what a file has is right', () => {
  assert.deepEqual([...new Set(globSync('site/locales/*.json', { cwd: ROOT }).map((f) => { const l = JSON.parse(readFileSync(ROOT + f, 'utf8')); return `${l.lang} ${l.name}` }))].sort(), TAGS.map((t) => `${htmlLang(t)} ${NAMES[t]}`).sort())
  assert.deepEqual(globSync('*.json', { cwd: `${ROOT}apps/service/texts` }).sort(), TAGS.filter((t) => !inSource(t)).map((t) => `${t}.json`).sort())
  for (const tag of catalogues.keys()) assert.deepEqual(check(tag, catalogueFile(tag)).wrong, [])
})

test('a language is offered only when nothing is missing and the texts people agree to were checked', () => {
  // The website sends its visitors to these pages in the language that they read there, so no language is left out quietly.
  assert.deepEqual([...offered].sort(), [...TAGS].sort())
  for (const tag of offered) if (!inSource(tag)) { const file = catalogueFile(tag); assert.deepEqual(check(tag, file).missing, [], tag); assert.ok(wasChecked(tag, file), `${tag}: node scripts/texts.ts ${tag} checked`) }
})

test('the check names what is wrong with an entry', () => {
  const wrong = (tag: 'de' | 'ar' | 'ja', file: Record<string, Entry>) => check(tag, file).wrong.join('\n'), who = '{1} changes to {2}'
  assert.equal(wrong('de', { 'Secure page': 'Sichere Seite', [who]: '{2} statt {1}' }), ''); assert.ok(!check('de', { 'Secure page': 'Sichere Seite' }).missing.includes('Secure page')); assert.ok(check('de', {}).missing.includes('Secure page'))
  assert.match(wrong('de', { 'Nobody wrote this': 'Niemand' }), /no page shows this any more/)
  for (const text of ['statt {1}', '{1} statt {1}', '{1} {2} {3}']) assert.match(wrong('de', { [who]: text }), /other holes/, text)
  for (const text of ['<b>Seite</b>', 'Seite&nbsp;', 'Seite&#160;']) assert.match(wrong('de', { 'Secure page': text }), /markup/, text)
  for (const c of ['\u202e', '\u200b', '\u2066', '\u00ad', '\u2028']) assert.match(wrong('de', { 'Secure page': `Sichere${c}Seite` }), /invisible/)
  assert.match(wrong('de', { 'Secure page': 'Secure page' }), /not translated/); assert.match(wrong('de', { 'Secure page': ' ' }), /empty/); assert.match(wrong('de', { 'Secure page': '安全页面' }), /Chinese in/); assert.equal(wrong('ja', { 'Secure page': '安全なページ' }), '')
  assert.match(wrong('de', { 'Secure page': { one: 'Seite', other: 'Seiten' } }), /needs one text/)
  assert.match(wrong('ar', { 'Secure page': 'A2A صفحة' }), /U\+200F/); assert.equal(wrong('ar', { 'Secure page': '\u200fA2A صفحة', 'What for': 'لماذا' }), '')
  const quoting = [...needs.keys()].flatMap((k) => [...k.matchAll(/“([^”{}]+)”/g)].filter(([, n]) => needs.has(n!)).map(([, n]) => [k, n!] as const))[0]!
  assert.match(wrong('de', { [quoting[1]]: 'Knopf', [quoting[0]]: 'Etwas anderes' }), /the button is called "Knopf"/)
})

test('a word that a language writes as English does may stay, in that language alone', () => {
  assert.deepEqual(check('es', { No: 'No' }).wrong, []); assert.deepEqual(check('ms', { Model: 'Model', Status: 'Status' }).wrong, [])
  assert.match(check('de', { No: 'No' }).wrong.join(), /not translated/); assert.match(check('es', { Status: 'Status' }).wrong.join(), /not translated/)
  for (const [tag, words] of Object.entries(ALIKE)) for (const word of words) { assert.ok(needs.has(word), `${tag}: no page shows ${word} any more`); assert.doesNotMatch(word, /\s/, `${tag}: single words only`) }
})

test('what somebody agrees to is checked again once it changes', () => {
  const file = { 'Secure page': 'Sichere Seite' }, before = digest(file), other = [...needs].find(([, n]) => !n.agree)![0]
  assert.equal(digest({ ...file, [other]: 'x' }), before); assert.notEqual(digest({ 'Secure page': 'Geschützte Seite' }), before)
})

test('the language of a page reaches nothing but pages', () => {
  const uses = globSync('{packages,apps}/**/*.{ts,mjs}', { cwd: ROOT, exclude: ['**/node_modules/**'] }).filter((f) => !/^apps\/service\/(pages\/\w+|web|login|oauth|agents|app|html|words|answers|language|texts)\.ts$/.test(f) && /['/](language|texts)\.ts'/.test(readFileSync(ROOT + f, 'utf8')))
  assert.deepEqual(uses, [])
})
