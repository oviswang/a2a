/**
 * What prepare_share fills in, so that the words a person agreed to are enough: on a change everything that was not sent comes from the version it builds on, and for something new it is what nearly always holds.
 * And where that one yes does not reach: whatever else was sent and the words do not say.
 */
import { canonical, dayAt, type Json } from '#core/util.ts'
import { CODE, type Applicability, type Kind } from '#contracts/kinds.ts'
import type { Obj } from './common.ts'
import { covers } from './facts.ts'

/** As long as one short method or fact may be. */
export const MOST_TEXT = 8000
/** Where the text stands in the two kinds that are one text. */
export const TEXT_IN: Partial<Record<Kind, readonly ['payload' | 'details', string]>> = { skill: ['payload', 'steps'], knowledge: ['details', 'statement'] }
export interface Body { payload: Obj; details: Obj }

const EDGE: Record<string, string> = { valid_from: '00:00:00', valid_until: '23:59:59', expires_at: '23:59:59' }
/** A day without a time is a day in Beijing: it holds from its first moment, or until its last. */
export const wholeDays = (o: Obj = {}): Obj => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, EDGE[k] && typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T${EDGE[k]}+08:00` : v]))
/** What was sent over what was there. On a change null takes a field out. */
export const over = (was: Obj | null | undefined, sent: Obj): Obj => (was ? Object.fromEntries(Object.entries({ ...was, ...sent }).filter(([, v]) => v !== null)) : sent)

const PLAIN = { type: 'string' }
/** Of something new, where only the text was sent. The words that stand in the content itself are in the language of the text. */
export const usual = (kind: Kind, title: string, text: string, now: Date): Body => (kind === 'skill' ? { payload: { inputs: title, outputs: title }, details: { input_schema: PLAIN, output_schema: PLAIN } }
  : { payload: { source: /\p{Script=Han}/u.test(text) ? '本人确认' : 'The person’s own word', valid_from: now.toISOString(), scope: title }, details: {} })

const MONTH_WORDS = ['en', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ru', 'tr', 'id', 'ms', 'th', 'hi', 'bn', 'ur', 'ar'].flatMap((l) => (['long', 'short'] as const).map((month) => new Intl.DateTimeFormat(`${l}-u-ca-gregory-nu-latn`, { timeZone: 'Asia/Shanghai', day: 'numeric', month })))
/** How a date is written with words of its own for its parts. The year may be a word as well: which one that is, nobody here works out. */
const WITH = { year: /(?:\d+|[明后後去])\s*[年년]/, month: /[月월]/, day: /[日号號일]/ }
/**
 * Whether somebody who reads these words knows of that day: its day and month stand there together, as a date is written. A year beside them has to be the one; without a year it is the next such day.
 * One that is written in another way, or that can be read as two days such as 5/6, is asked about once more, which is the lesser mistake.
 */
export function names(words: string, at: string, now: Date): boolean {
  const on = dayAt(new Date(at)), [year, m, d] = on.split('-').map(Number) as [number, number, number], month = MONTH_WORDS.map((f) => f.formatToParts(new Date(at)).find((p) => p.type === 'month')!.value.toLowerCase().replace(/\.$/, '')).filter((w) => /^[\p{L}\p{M}]+$/u.test(w))
  const M = `0?${m}`, D = `0?${d}`, FIRST = '(?<![\\d./-])', LAST = '(?![\\d/])', NAME = `(?<![\\p{L}\\p{M}])(?:${[...new Set(month)].join('|')})(?![\\p{L}\\p{M}])\\.?`, TH = '(?:\\.|st|nd|rd|th|er|º|ª)?', YEAR = '(\\d{4}|\\d{2})'
  // The group is the year, where there is one.
  const written = [
    `(?:(${WITH.year.source})\\s*)?(?<!\\d)${M}\\s*${WITH.month.source}\\s*${D}\\s*${WITH.day.source}`, `${FIRST}${D}\\s+tháng\\s+${M}(?!\\d)(?:\\s+năm\\s+(\\d{4}))?`,
    `${FIRST}${D}${TH}(?:\\s+(?:de|di|of))?[\\s-]*${NAME}(?:[\\s,-]*(?:del?\\s+)?(\\d{4})(?!\\d))?`, `${NAME}\\s+${D}${TH}(?!\\d)(?:,?\\s+(\\d{4})(?!\\d))?`,
    `(?<!\\d)(\\d{4})([-/.])${M}(?:\\2)${D}${LAST}`, `${FIRST}${D}([-.])${M}\\1(?<year>${YEAR})${LAST}`, ...(d > 12 || d === m ? [`${FIRST}(?:${D}/${M}|${M}/${D})(?:/${YEAR})?${LAST}`] : []),
  ]
  const next = on >= dayAt(now) && Date.parse(at) < new Date(now).setUTCFullYear(now.getUTCFullYear() + 1)
  return written.some((w) => [...words.normalize('NFKC').toLowerCase().matchAll(new RegExp(w, 'gu'))].some((hit) => { const said = hit.groups?.['year'] ?? hit[1]; return said === undefined ? next : Number.parseInt(said) === (/^\d{2}(?!\d)/.test(said) ? year % 100 : year) }))
}

const time = (v: unknown, none: number): number => (typeof v === 'string' ? Date.parse(v) : none), flat = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
/** What they agreed to, in one piece with the limits it has. */
export interface Agreed extends Body { title: string; applicability: Applicability; license_id: string; export_allowed: boolean; audience: string }
/**
 * What the person has to hear of although they agreed to the text, by the names that the diff of a preview has: everything that was sent along and that neither title nor text says, and where it holds for more or for longer than `was`.
 * `usually`: what it would say by itself. Words to find it by are no content, nor is another name for the work where the text stays as it is: the receipt has them.
 */
export function notSaid(kind: Kind, was: Agreed | undefined, next: Agreed & { text: string }, sent: Body, usually: Partial<Body>, now: Date): string[] {
  const words = `${next.title}\n${next.text}`, out: string[] = [], before: Partial<Body> = was ?? usually, [main, field] = TEXT_IN[kind]!, same = before[main]?.[field] === next.text
  const limits = (x: { applicability: Applicability }, k: keyof Applicability) => ({ asset_id: '', payload: {}, details: {}, applicability: { [k]: x.applicability[k] } }), wider = (k: keyof Applicability): boolean => !covers(limits(was!, k), limits(next, k))
  if (was) {
    for (const k of ['languages', 'markets'] as const) if (wider(k)) out.push(`applicability.${k}`)
    if (wider('task_kinds') && !(same && !next.applicability.task_kinds?.includes('*'))) out.push('applicability.task_kinds')
    for (const k of ['license_id', 'audience'] as const) if (was[k] !== next[k]) out.push(k)
    if (time(next.details['valid_until'], Infinity) > time(was.details['valid_until'], Infinity) && !next.details['valid_until']) out.push('details.valid_until')
  }
  if (next.export_allowed && !was?.export_allowed) out.push('export_allowed')
  for (const part of ['payload', 'details'] as const) for (const k of Object.keys(sent[part])) {
    const v = next[part][k], old = before[part]?.[k]
    if (part === main && k === field || k === 'search_words' || k === 'template_rev' && CODE.test(String(v)) || canonical((v ?? null) as Json) === canonical((old ?? null) as Json) || out.includes(`${part}.${k}`)) continue
    // From now on is what everybody takes it for.
    if (EDGE[k] && typeof v === 'string' ? names(words, v, now) || k === 'valid_from' && time(v, 0) <= +now : typeof v === 'string' && flat(words).includes(flat(v))) continue
    out.push(`${part}.${k}`)
  }
  return out
}
/** The day as it stands in a sentence: 11 January. */
export const dayInWords = (at: Date): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', day: 'numeric', month: 'long' }).format(at)
