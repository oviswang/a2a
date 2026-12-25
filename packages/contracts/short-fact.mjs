/**
 * What may leave a computer without anybody being asked: a short name for a kind of work, a language, a market or a purpose. Used by the service and, as a copy, by the
 * Companion, so it needs nothing else. It cannot tell a short name of a customer from one of a kind of work, see reports/egress.md.
 */
const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
/** Letters of the Latin alphabet with digits: 40 characters, 5 words. Any other script: letters only, 10 where one is about a word (Chinese, Japanese, Korean) and 20 elsewhere. Spaces, dots, hyphens and underscores only join. */
export function shortFact(value) {
  if (typeof value !== 'string') return false
  const said = value.normalize('NFC').trim().replace(/[ ._-]+/g, '_'), long = [...said].length
  if (!/\p{L}/u.test(said) || !/^[\p{L}\p{M}\p{N}_]+$/u.test(said)) return false
  if (/^[\p{Script=Latin}\p{M}0-9_]+$/u.test(said)) return long <= 40 && said.split('_').length <= 5
  return !/\p{N}/u.test(said) && long <= (DENSE.test(said) ? 10 : 20)
}
