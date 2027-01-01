/**
 * What prepare_share fills in, so that the words a person agreed to are enough: on a change everything that was not sent comes from the version it builds on, and for something new it is what nearly always holds.
 * And where that one yes does not reach: a limit that nobody spoke of.
 */
import { dayAt } from '#core/util.ts'
import type { Kind } from '#contracts/kinds.ts'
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

const IN_WORDS = ['en', 'de', 'fr', 'es', 'it', 'pt', 'pl', 'ru', 'tr', 'id', 'ms', 'vi', 'th', 'hi', 'bn', 'ur', 'ar'].flatMap((l) => (['long', 'short'] as const).map((month) => new Intl.DateTimeFormat(`${l}-u-ca-gregory-nu-latn`, { timeZone: 'Asia/Shanghai', day: 'numeric', month })))
/** Whether somebody who reads these words knows of that day: its number stands there, and its month as a number or by its name. One that is written in another way is asked about once more, which is the lesser mistake. */
export function names(words: string, at: string): boolean {
  const [month, date] = dayAt(new Date(at)).split('-').slice(1).map(Number) as [number, number], numbers = (words.match(/\d+/g) ?? []).map(Number), said = new Set(words.toLowerCase().match(/[\p{L}\p{M}]+/gu))
  if (!numbers.includes(date)) return false
  numbers.splice(numbers.indexOf(date), 1)
  return numbers.includes(month) || IN_WORDS.some((f) => said.has(f.formatToParts(new Date(at)).find((p) => p.type === 'month')!.value.toLowerCase().replace(/\.$/, '')))
}

const time = (v: unknown, none: number): number => (typeof v === 'string' ? Date.parse(v) : none)
/**
 * Which limits of `next` the person has to hear of although they agreed to the text: it holds for more markets or languages than `was` or for longer, may leave the organization although nobody said so, or a day was sent that stands neither in title nor text.
 */
export function notSaid(was: (Body & { applicability: Obj }) | undefined, next: Body & { title: string; text: string; applicability: Obj; export_allowed: boolean }, sent: Body, now: Date): string[] {
  const words = `${next.title}\n${next.text}`, until = next.details['valid_until'], from = next.payload['valid_from'], out: string[] = []
  const limits = (x: { applicability: Obj }, k: string) => ({ asset_id: '', payload: {}, details: {}, applicability: { [k]: x.applicability[k] } })
  if (was) for (const k of ['languages', 'markets']) if (!covers(limits(was, k), limits(next, k))) out.push(`applicability.${k}`)
  const unsaid = (at: unknown): boolean => typeof at === 'string' && !names(words, at), longer = !!was && time(until, Infinity) > time(was.details['valid_until'], Infinity)
  if (longer && !until || (longer || sent.details['valid_until'] !== undefined && until !== was?.details['valid_until']) && unsaid(until)) out.push('details.valid_until')
  if (sent.payload['valid_from'] !== undefined && from !== was?.payload['valid_from'] && time(from, 0) > +now && unsaid(from)) out.push('payload.valid_from')
  if (!was && next.export_allowed) out.push('export_allowed')
  return out
}
/** The day as it stands in a sentence: 11 January. */
export const dayInWords = (at: Date): string => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', day: 'numeric', month: 'long' }).format(at)
