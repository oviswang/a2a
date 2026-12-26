import test from 'node:test'
import assert from 'node:assert/strict'
import { languageCovers, languageTag, languagesFor, sameLanguage } from '#domain/assets/language-tags.ts'

/** Two codes, whether they can be for the same language, and whether what holds for the first holds for the second. */
const PAIRS: [string, string, boolean, boolean][] = [
  ['zh', 'zh', true, true], ['zh', 'ZH', true, true], ['zh-CN', 'zh_cn', true, true], ['zh-CN', 'zh_CN', true, true], ['zh', 'zh-CN', true, true], ['zh-CN', 'zh', true, false],
  ['zh', 'zh_CN', true, true], ['zh', 'zh-TW', true, true], ['zh-CN', 'zh-TW', false, false], ['zh-Hans', 'zh-CN', true, true], ['zh-CN', 'zh-Hans', true, false], ['zh-Hans', 'zh-TW', false, false],
  ['zh-Hant', 'zh-TW', true, true], ['zh-Hant', 'zh-Hans', false, false], ['zh-Hans-CN', 'zh-CN', true, true], ['zh-Hant', 'zh-HK', true, true],
  ['en', 'en-US', true, true], ['en-US', 'en', true, false], ['en-US', 'en-GB', false, false], ['EN', 'en-gb', true, true], ['pt-BR', 'pt', true, false], ['pt-BR', 'pt-PT', false, false], ['es-419', 'es', true, false], ['es-419', 'es-MX', false, false],
  ['sr', 'sr-Latn', true, true], ['sr-RS', 'sr-Latn', false, false], ['id', 'in', true, true], ['zh', 'en', false, false], ['en', 'eng-US', true, true], ['*', 'th', true, true], ['中文', '中文', true, true],
]
test('which of 31 pairs of codes mean the same language, and which hold for the other', () => {
  assert.equal(PAIRS.length, 31)
  for (const [a, b, same, covers] of PAIRS) { assert.equal(sameLanguage(a, b), same, `${a} ${b}`); assert.equal(sameLanguage(b, a), same, `${b} ${a}`); assert.equal(languageCovers(a, b), covers, `${a} holds for ${b}`) }
})
test('what is no code only means itself, and breaks nothing', () => {
  for (const odd of ['', '-', 'chinese', 'x', 'zh-', 'zh--CN', 'i-klingon', '中文（简体）', 'en-'.repeat(40), '\ud83d']) { assert.equal(sameLanguage(odd, odd), true, odd); assert.equal(sameLanguage(odd, 'fr'), false, odd) }
  assert.equal(languageTag(' zh_CN '), 'zh-cn')
})
test('of the names in use those for the asked language, its own spellings first', () => {
  assert.deepEqual(languagesFor(['*', 'zh', 'zh_CN', 'en', 'zh-TW', 'ZH-cn'], 'zh-CN'), { exact: ['zh-cn', 'zh_cn'], all: ['zh-cn', 'zh_cn', 'zh'] })
  assert.deepEqual(languagesFor(['zh-CN', 'zh-TW', 'en'], 'zh').all, ['zh', 'zh-cn', 'zh-tw'])
})
