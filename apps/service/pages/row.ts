/** Several things side by side on a page, each of which may be somebody's own words or a sentence of ours with something in it. */
import { tail } from '#core/util.ts'
import { html, pick, sentence, Html } from '../html.ts'
import { e, listed, Said, z, type Tag } from '../texts.ts'

type Part = string | Html
type Maybe = Part | false | null | undefined
/** Nothing between them is a text to translate, so no catalogue is asked. What somebody wrote is set apart as in a sentence. */
const side = (all: unknown[], tag: Tag): Html => sentence(new Said(Array(all.length + 1).fill('') as string[], all), tag)
/** With the same sign between each two. What is missing is left out. */
export const apart = (all: Maybe[], tag: Tag, between = ' · '): Html => side(all.filter(Boolean).flatMap((x, i) => (i ? [html`${between}`, x] : [x])), tag)
/** Names in a row, with the commas and the "and" of the language. */
export const inARow = (all: Part[], tag: Tag): Html => side(listed(all.map((_, i) => `\n${i}\n`), tag).split('\n').map((x, i) => (i % 2 ? all[Number(x)] : html`${x}`)), tag)
/** Words of ours in a row, such as rights: one capital, at the beginning. German keeps its nouns, and there and in Korean an "and" would not suit every ending. */
export function ofOurs(all: Part[], tag: Tag): Html {
  const small = all.map((x, i) => { const s = html`${x}`.text, [first = ''] = s, second = s.slice(first.length)[0] ?? '', keeps = !i || tag === 'de' || tag === 'zh' || '<&'.includes(first) || /\p{Lu}/u.test(second)
    return new Html(keeps ? s : first.toLocaleLowerCase(tag) + s.slice(first.length)) })
  return tag === 'de' || tag === 'ko' ? apart(small, tag, ', ') : inARow(small, tag)
}
/** Whole sentences of ours. Chinese and Japanese put nothing between them. */
export const oneAfterAnother = (all: Maybe[], tag: Tag): Html => html`${all.filter(Boolean).flatMap((x, i) => (i && tag !== 'zh' && tag !== 'ja' ? [' ', x] : [x]))}`
/** Each only once: two clients may have the same name. */
export const different = (all: Part[]): Part[] => [...new Map(all.map((x) => [typeof x === 'string' ? html`${x}`.text : x.text, x])).values()]
/** Names that read the same, each with the end of its number. */
export const toldApart = (lang: Tag, id: string, of: string): Html => pick(lang, z`${of}（${tail(id)}）`, e`${of} (${tail(id)})`)
