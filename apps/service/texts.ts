/**
 * Our texts for people, in any language. Chinese and English stand side by side in the source; every other language has a file in texts/, looked up by the English
 * text. A text that is missing there is shown in English. Nothing that is stored, and no answer to an agent, comes through here.
 */
import { readFileSync } from 'node:fs'
import type { Lang } from './words.ts'

/** The languages of the website, with the names they give themselves. `zh` is Simplified Chinese; cookies hold it by this name. */
export const NAMES = {
  zh: '简体中文', en: 'English', es: 'Español', fr: 'Français', pt: 'Português', de: 'Deutsch', it: 'Italiano', pl: 'Polski', tr: 'Türkçe', ru: 'Русский',
  ar: 'العربية', ur: 'اردو', hi: 'हिन्दी', bn: 'বাংলা', ja: '日本語', ko: '한국어', id: 'Bahasa Indonesia', ms: 'Bahasa Melayu', vi: 'Tiếng Việt', th: 'ไทย',
} satisfies Record<Lang, string> & Record<string, string>
export type Tag = keyof typeof NAMES
export const TAGS = Object.keys(NAMES) as Tag[]
export const isTag = (s: unknown): s is Tag => typeof s === 'string' && Object.hasOwn(NAMES, s)
/** Those whose texts stand in the source. */
export const inSource = (tag: Tag): tag is Lang => tag === 'zh' || tag === 'en'
/** How the tag is written in a page. */
export const htmlLang = (tag: Tag): string => (tag === 'zh' ? 'zh-CN' : tag)
export const isRightToLeft = (tag: Tag): boolean => tag === 'ar' || tag === 'ur'

/** One text, or its forms by number: `{"one": …, "few": …, "other": …}`, with exactly the categories that Intl.PluralRules has for the language. */
export type Entry = string | Partial<Record<Intl.LDMLPluralRule, string>>
export interface Catalogue { get(key: string): Entry | undefined }
const file = (tag: Tag): Catalogue => new Map(Object.entries(JSON.parse(readFileSync(new URL(`./texts/${tag}.json`, import.meta.url), 'utf8')) as Record<string, Entry>))
export const catalogues = new Map<Tag, Catalogue>(TAGS.filter((t) => !inSource(t)).map((t) => [t, file(t)]))
/** The languages that pages are shown in and that the menu lists. tests/unit/texts.test.ts fails for one here that lacks a text or whose agreement texts were not checked. */
export const offered = new Set<Tag>(['zh', 'en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'tr', 'ru', 'ar', 'ur', 'hi', 'bn', 'ja', 'ko', 'id', 'ms', 'vi', 'th'])

const rules = new Map<Tag, Intl.PluralRules>()
const category = (tag: Tag, n: number): Intl.LDMLPluralRule => { let r = rules.get(tag); if (!r) rules.set(tag, r = new Intl.PluralRules(tag)); return r.select(n) }
/** Marks that some scripts are written with, and that decide which way a line runs. A text of ours may hold them; anywhere else they are made visible, see `esc` in html.ts. */
const MARKS = /[\u200c-\u200f]/, marked = new Set<string>()
export const holdsOurMarks = (s: string): boolean => marked.has(s)
/** The text in a language, or undefined where only the English one is there. */
export function lookup(key: string, tag: Tag, count?: number): string | undefined {
  const entry = catalogues.get(tag)?.get(key), text = typeof entry === 'object' ? entry[category(tag, count ?? 0)] ?? entry.other : entry
  if (text !== undefined && MARKS.test(text)) marked.add(text)
  return text
}

/** A sentence of ours with something in it: what somebody wrote, a number, a link, more of ours. The parts stay apart until the page is drawn, so that each language may order them its own way. */
export class Said {
  readonly parts: readonly string[]
  readonly values: readonly unknown[]
  readonly count: number | undefined
  /** English for exactly one, where that differs. */
  readonly one: Said | undefined
  constructor(parts: readonly string[], values: readonly unknown[], count?: number, one?: Said) { this.parts = parts; this.values = values; this.count = count; this.one = one }
  /** What the catalogues know it by: `{1} invited you to join {2}.` */
  get key(): string { return keyOf(this.parts) }
}
export const keyOf = (parts: readonly string[]): string => parts.map((p, i) => (i ? `{${i}}${p}` : p)).join('')
const said = (parts: TemplateStringsArray, ...values: unknown[]): Said => new Said(parts, values)
/** t(z`${who} 邀请你加入 ${org}。`, e`${who} invited you to join ${org}.`). Every `e` is a text that the catalogues need, see scripts/texts.ts. */
export const z = said, e = said
/** For a sentence that counts: t(z`还有 ${n} 项。`, many(n, e`1 more waits.`, e`${n} more wait.`)). The catalogues know it by the last. Prefer "Members: 3", which needs none of this. */
export const many = (n: number, one: Said, other: Said): Said => new Said(other.parts, other.values, n, one)

/** The parts of a sentence in the order of a language: words of ours are strings at even places, what goes between them is at odd ones. Without a language it is the English of the source. */
export function pieces(s: Said, tag?: Tag): unknown[] {
  const text = tag === undefined || tag === 'zh' || !s.parts.some(Boolean) ? undefined : lookup(s.key, tag, s.count), from = text === undefined && s.one && s.count === 1 ? s.one : s
  return text === undefined ? from.parts.flatMap((p, i) => (i ? [from.values[i - 1], p] : [p])) : text.split(/\{(\d+)\}/).map((x, i) => (i % 2 ? s.values[Number(x) - 1] : x))
}
/** The same as mere text, for a place that holds no markup and for agents. */
export const plain = (v: unknown, tag?: Tag): string => (v instanceof Said ? pieces(v, tag).map((x) => plain(x, tag)).join('') : Array.isArray(v) ? v.map((x) => plain(x, tag)).join('') : v === null || v === undefined || v === false ? '' : String(v))

const lists = new Map<Tag, Intl.ListFormat>()
/** Several things in a row. Chinese and English only set commas. */
export function listed(all: readonly string[], tag: Tag): string {
  if (inSource(tag)) return all.join(tag === 'zh' ? '、' : ', ')
  let f = lists.get(tag); if (!f) lists.set(tag, f = new Intl.ListFormat(tag, { type: 'conjunction' }))
  return f.format(all)
}
