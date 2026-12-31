/**
 * Codes of languages, in the ways people write them. The one place that says which of them mean the same language: for both lookups, for parts that hold for less than a
 * method, for contradicting facts and for capabilities. No database: whoever asks in SQL first gets the names in use from languageNames().
 */
import type { Ctx } from '#core/types.ts'

/** zh_CN is zh-CN, whatever the capitals. */
export const languageTag = (s: string): string => s.normalize('NFC').toLowerCase().trim().replace(/[\s_-]+/g, '-')
interface Parts { language: string; script: string | null; region: string | null }
/** What a code says. The script counts where the code names it or a region that implies it, as TW does for zh. A name such as "Chinese" is no code and only means itself. */
function partsOf(tag: string): Parts | null {
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(tag)) return null
  try {
    const l = new Intl.Locale(tag)
    return { language: l.language, script: l.script || l.region ? l.maximize().script ?? null : null, region: l.region ?? null }
  } catch { return null }
}
/** Whether what holds for `wide` holds for `narrow` too: the same code, or the language, or its script, without the region. */
export function languageCovers(wide: string, narrow: string): boolean {
  const a = languageTag(wide), b = languageTag(narrow)
  if (a === b || a === '*') return true
  const w = partsOf(a), n = partsOf(b)
  return !!w && !!n && w.language === n.language && (w.script === null || w.script === n.script) && (w.region === null || w.region === n.region)
}
/** Whether something can be for both: one of them covers the other. Two regions, or two scripts, are not the same: zh-CN and zh-TW. */
export const sameLanguage = (a: string, b: string): boolean => languageCovers(a, b) || languageCovers(b, a)

const NAMES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }), COUNTRIES = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
/** Codes that say that there is no one language, or no one country. */
const NO_ONE = ['mul', 'und', 'zxx', 'mis', 'un', 'zz']
/** Languages too, but hardly ever meant so: Kanuri, Twi and Sango, which can be told as knc, ak and sag. */
const COUNTRY_MEANT = ['kr', 'tw', 'sg']
/** People there speak several, so none of them is a good guess. */
const SEVERAL = ['sg']
/** The code itself where it is one of a language. Of the code of a country that people write by mistake, such as jp, the language most spoken there. Otherwise nothing. */
export function likelyLanguage(s: string): string | null {
  const tag = languageTag(s), first = tag.split('-')[0]!
  if (!partsOf(tag) || NO_ONE.includes(first)) return null
  if (!COUNTRY_MEANT.includes(first) && NAMES.of(first)) return tag
  return first.length === 2 && COUNTRIES.of(first.toUpperCase()) ? new Intl.Locale(`und-${first}`).maximize().language : null
}

/** The code of a country where several languages are as likely. */
export const countryOfSeveral = (s: string): boolean => SEVERAL.includes(languageTag(s).split('-')[0]!)
const IN_CHINESE = new Intl.DisplayNames(['zh'], { type: 'language', fallback: 'none' })
/** Those of three letters, or spelled like a country, that are mostly meant as they are. */
const USUAL = ['ar', 'ms', 'vi', 'yue', 'fil']
/** In words what a code stands for that may have been meant otherwise: my is Burmese and not Malaysia, sin is Sinhala and not Singapore. Nothing for one that says what it seems to. */
export function nameOfUnlikely(s: string): string | null {
  const first = languageTag(s).split('-')[0]!, country = first.length === 2 && COUNTRIES.of(first.toUpperCase())
  if (USUAL.includes(first) || first.length === 2 && (!country || new Intl.Locale(`und-${first}`).maximize().language === first)) return null
  const zh = IN_CHINESE.of(first), en = NAMES.of(first)
  return zh && en ? `${zh}（${en}）` : zh ?? en ?? null
}

/** The names among `used` that can be for the language that was asked for. `exact`: only another spelling of it. Both in small letters and with the asked one, for comparing in SQL. */
export function languagesFor(used: string[], asked: string): { exact: string[]; all: string[] } {
  const names = [...new Set([asked, ...used].map((n) => n.toLowerCase()))].filter((n) => n !== '*' && sameLanguage(n, asked)), exact = names.filter((n) => languageTag(n) === languageTag(asked))
  return { exact, all: [...exact, ...names.filter((n) => !exact.includes(n))] }
}
/** Every language that something in the organization is filed under, also what this person may not see: to compare with, never to be told. */
export const languageNames = async (ctx: Ctx): Promise<string[]> => (await ctx.tx.rows(`SELECT DISTINCT t.name FROM asset_versions v CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(v.applicability->'languages')='array' THEN v.applicability->'languages' ELSE '[]' END) AS t(name)
  WHERE v.org_id=app_org()`)).map((r) => r['name'])
