/**
 * Words of a search and what a match is worth. The database only says which words stand where, for the versions this person may find;
 * everything else is counted here, so that it can be tried without a database. No list of synonyms and no language model: other wordings
 * come from the agent that asks and from the search words a method carries.
 */
import { languageCalled } from './language-tags.ts'

/** Letters that have one form only, and the wide punctuation of Chinese and Japanese, which no search is about. Most texts here have nothing else. */
const SIMPLE = '\\u0001-\\u007e\\u00b7\\u2013\\u2014\\u2018\\u2019\\u201c\\u201d\\u3001-\\u3003\\u3005\\u3008-\\u3011\\u3041-\\u3096\\u30a1-\\u30fc\\u4e00-\\u9fff\\uac00-\\ud7a3\\uff01\\uff08\\uff09\\uff0c\\uff1a\\uff1b\\uff1f', PLAIN = new RegExp(`^[${SIMPLE}]*$`)
/** Signs that many leave out: accents, the vowel signs, hamza above or below and the stretching stroke of Arabic, the dot below of Hindi, and joiners, which nobody sees. */
const LEFT = '\\u0300-\\u036f\\u0610-\\u061a\\u0640\\u064b-\\u065f\\u0670\\u093c\\u200c\\u200d', LEAVE = new RegExp(`[${LEFT}]`, 'g')
/** Letters that are written one for the other. The last ones: Persian and Arabic kaf and yeh, the endings of Arabic, and the two signs of Hindi for a nasal. */
const FROM = 'ĐđØøŁłı\u06a9\u06cc\u0649\u0629\u06d5\u0671\u0901', TO = 'DdOoLli\u0643\u064a\u064a\u0647\u0647\u0627\u0902', SWAP = new Map([...FROM].map((c, i) => [c, [...TO][i]!])), SWAPS = new RegExp(`[${FROM}]`, 'g')
/** The same for more than one letter, in the notation that both understand: German, the two ways to write a nasal before another letter in Hindi, and the final t and the r of Bengali. */
const PAIRS: [string, string][] = [['[ßẞ]', 'ss'], ['[ङञणनम]\\u094d(?=[क-भ])', '\\u0902'], ['\\u09ce', '\\u09a4\\u09cd'], ['\\u09ac\\u09bc', '\\u09b0']].map(([a, b]) => [a!, JSON.parse(`"${b}"`)]), PAIRED = PAIRS.map(([a, b]): [RegExp, string] => [new RegExp(a, 'g'), b])
/** One way to write the same letters: accents, width, capitals and compatibility forms do not matter, nor the above. The same as FOLD. */
export const fold = (s: string): string => PLAIN.test(s) ? s.toLowerCase() : PAIRED.reduce((x, [a, b]) => x.replace(a, b), s.normalize('NFKD').replace(LEAVE, '').normalize('NFKC').replace(SWAPS, (c) => SWAP.get(c)!)).toLowerCase()
/** SQL. */
export const FOLD = (x: string): string => `(SELECT CASE WHEN t !~ '[^${SIMPLE}]' THEN lower(t COLLATE "C") ELSE folded(CASE WHEN t !~ '[\\u00C0-\\u045F\\u0600-\\u06FF\\u0900-\\u09FF\\u1E00-\\u1FFF\\u200C\\u200D]' AND t IS NFKC NORMALIZED THEN t
  ELSE ${PAIRS.reduce((x, [a, b]) => `regexp_replace(${x},'${a}','${b}','g')`, `translate(normalize(regexp_replace(normalize(t,NFKD),'[${LEFT}]','','g'),NFKC),'${FROM}','${TO}')`)} END) END FROM (SELECT ${x} AS t OFFSET 0) f)`

/** ä, ö and ü written as ae, oe and ue. */
const WRITTEN: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue' }, undotted = (s: string): string => s.replace(/[a-z]{5,}/gi, (w) => w.replace(/(?<![aeiouqy])([aou])e/gi, '$1'))
/** Other wordings of what was asked, for whoever writes ae for ä or the other way round. Not in fold(), because ue is no ü in due or queue; short words stay as they are. */
export const spellings = (said: string[]): string[] => [...new Set(said.flatMap((s) => { const c = s.normalize('NFC'); return [c.replace(/[äöü]/gi, (x) => WRITTEN[x]!), undotted(c)].filter((x) => x !== c) }))]

/** Scripts that put no spaces between words are cut into overlapping pieces: pairs for Chinese, Japanese and Korean, threes for Thai and its neighbours. */
export const PIECES: [RegExp, number][] = [[/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー々]+/gu, 2], [/[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu, 3]]
/** Words of grammar. They say how something is asked, not what about, whatever the subject is. */
const GRAMMAR = new Set((
  'a an the and or but if of to in on at by for from with without about into over under after before while until than then so as is are was were be been being am do does did done has have had having can could may might must shall should will would not no nor '
  + 'i me my we us our you your he him his she her it its they them their this that these those there here who whom whose which what when where why how any some all each every both much many more most other such only own same too very just also again once since because if still yet '
  + 'please find show tell give get got let need want use using '
  + 'el la los las un una unos unas de del al y o que en con por para sin como es son se su sus lo le les des du et ou est sont dans sur avec pour par ce cette ces qui quoi comment der die das den dem ein eine einen und oder ist sind mit fur auf von zu im wie was wer '
  + 'os um uma do da dos das e em no na nos nas com nao yang dan di ke dari untuk dengan ini itu apa bagaimana adalah tidak va cua cho la co khong nhu the nao duoc nay mot').split(' '))
const ASIDE = new Set('多少 如何 可以 能否 是否 需要 应该 应當 為何 有没 没有 一下 一个 哪些 几个 どう こと です ます'.split(' '))
const PARTICLES = /[的了吗呢吧啊么是在和与或及把被就都也还这那哪谁什怎我你他她它们请\p{Script=Hiragana}]/u

export interface Term { text: string; /** Letters of an alphabet: only counts where a word begins. */ word: boolean; weight: number }
export interface Asked { terms: Term[]; /** For each wording, the numbers of its terms, and of those that say that two of its words stand next to each other. */ wordings: { terms: number[]; next: number[] }[]; /** Pieces between two others, which cover all their letters. */ between: Map<number, [number, number]> }
export const MOST_TERMS = 128

/** Without the ending, so that overlapping finds overlap and expired finds expiry. What is left has to begin a word of the text. */
function stem(w: string): string {
  if (!/^[a-z]+$/.test(w)) return /^[\p{Script=Cyrillic}\p{Script=Greek}]{6,}$/u.test(w) ? w.slice(0, -2) : w
  const s = w.replace(/(?:ification|ifications|ified|ifies|ifying|ify)$/, 'if').replace(/(?:ations?|ating|ated|ates|ate|ingly|ings?|edly|ed|ies|es|s|y|e)$/, '')
  if (s.length < 4) return w.length > 4 ? w.replace(/s$/, '') : w
  return s.length > 4 && s.at(-1) === s.at(-2) ? s.slice(0, -1) : s
}

export function asked(wordings: string[]): Asked {
  const terms: Term[] = [], known = new Map<string, number>(), between = new Map<number, [number, number]>()
  let until = 0
  const add = (text: string, word: boolean, weight: number): number[] => {
    const at = known.get(text)
    if (at !== undefined) return [at]
    if (terms.length >= until) return []
    known.set(text, terms.length); terms.push({ text, word, weight }); return [terms.length - 1]
  }
  return { terms, between, wordings: wordings.map((said) => {
    const out: number[] = [], next: number[] = []
    until = Math.min(MOST_TERMS, terms.length + MOST_TERMS / 2)      // a long question leaves room for the other wordings
    let rest = fold(said).slice(0, 600)
    for (const [script, size] of PIECES) rest = rest.replace(script, (run) => {
      const c = [...run], at: number[] = []
      for (let i = 0; i < Math.max(1, c.length - size + 1); i++) {
        const piece = c.slice(i, i + size), grammar = piece.filter((x) => PARTICLES.test(x)).length
        at.push(...add(piece.join(''), false, ASIDE.has(piece.join('')) ? 0.1 : grammar === 0 ? 1 : grammar === piece.length ? 0.1 : 0.3))
      }
      for (let i = 1; i < at.length - 1; i++) if (!between.has(at[i]!)) between.set(at[i]!, [at[i - 1]!, at[i + 1]!])
      out.push(...at); return ' | '
    })
    const words = rest.match(/[\p{L}\p{M}\p{N}]+(?:\.\p{N}+)*|[^\s\p{L}\p{M}\p{N}'’_-]/gu) ?? [], only = words.every((w) => GRAMMAR.has(w) || !/[\p{L}\p{N}]/u.test(w))
    let before: string | null = null
    for (const w of words) {
      if (!/[\p{L}\p{N}]/u.test(w)) { before = null; continue }
      const plain = !only && GRAMMAR.has(w)
      const counts = !plain && ([...w].length > 1 || /\p{N}/u.test(w))
      if (counts) {
        out.push(...add(stem(w), /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u.test(w), 1))
        if (before) next.push(...add(`${before} ${stem(w)}`, true, 1))
      }
      before = counts ? w : null
    }
    return { terms: [...new Set(out)], next: [...new Set(next)] }
  }).filter((w) => w.terms.length) }
}

/**
 * Which of these names of kinds of work share a word with what was asked, and which do not. The rarer that word is among them, the earlier: many names end in check. Otherwise the order stays.
 * `called`: under each name the titles and search words of its methods, because an agent that does not know our name for the work knows the work. A word found only there counts half.
 */
export function nearest(said: string[], names: string[], called: ReadonlyMap<string, string> = new Map()): { near: string[]; rest: string[] } {
  const worth = closeness(said, names.map((name) => ({ name, called: called.get(name) ?? '' }))), all = names.map((name, n) => ({ name, worth: worth[n]! }))
  return { near: all.filter((m) => m.worth).sort((a, b) => b.worth - a.worth).map((m) => m.name), rest: all.filter((m) => !m.worth).map((m) => m.name) }
}
/** How close each of these is to what was asked, by the words alone: each word counts the less the more of them have it, and half where it is only in `called`. 0: none in common. */
export function closeness(said: string[], of: { name: string; called: string }[]): number[] {
  const wordsOf = (s: string) => new Set(asked([s.replace(/[_.-]+/g, ' ')]).terms.filter((t) => t.weight === 1).map((t) => t.text)), want = new Set(said.flatMap((s) => [...wordsOf(s)])), seen = new Map<string, number>()
  const met = of.map(({ name, called }) => {
    const own = wordsOf(name), bare = new Set([...own].map(undotted)), text = called ? ` ${fold(called).replace(/[^\p{L}\p{M}\p{N}.]+/gu, ' ')}` : ''
    return [...want].flatMap((x): [string, number][] => (own.has(x) || bare.has(undotted(x)) ? [[x, 1]] : text.includes(/^[a-z0-9]/.test(x) ? ` ${x}` : x) ? [[x, 0.5]] : []))
  })
  for (const words of met) for (const [x] of words) seen.set(x, (seen.get(x) ?? 0) + 1)
  return met.map((words) => words.reduce((sum, [x, part]) => sum + part / seen.get(x)!, 0))
}
/** What a method is called: its registered kinds of work, its title and its search words, each a name of its own. */
export interface Called { kinds: string[]; title: string; words: string[] }
/** How a method stands to what was asked. `own`: a registered kind or the title says the same work. `same`: a search word does, or several names together. `near`: half of what was asked stands in its names. */
export type Nearness = 'own' | 'same' | 'near' | null
/** So many names of kinds have to end in a word, and this part of all that have it, before it counts as one that only says what is done, as check and review do. */
const ENDS = 3, MOSTLY = 0.75
/** A name with more words than this is a list of words, not the name of one work: it says nothing of a single one of them. */
const LONG = 12
/** These only join words, far fewer than GRAMMAR has: not, before and comment are words here. One of two letters at the beginning, at the end or next to a code is a code itself, as in subtitle_de. */
const JOINS = new Set('a an the of and for in on at by with as our we how y e et und de del der den des du di da do dos das dan la le les el los las un una'.split(' ')), TOWARDS = new Set('to into from'.split(' '))
interface Name { words: string[]; /** What is written without spaces: 封面尺寸检查. */ runs: string[]; /** From what to what: the two sides of to, into or from, and two short codes next to each other. */ ways: [string, string][] }
const RUNS = new RegExp(PIECES.map(([r]) => r.source).join('|'), 'gu'), runsOf = (folded: string): string[] => (/[^\x00-\x7f]/.test(folded) ? folded.match(RUNS) ?? [] : []).map((run) => [...run].filter((c) => !PARTICLES.test(c)).join('')).filter(Boolean)
function nameOf(said: string): Name {
  const text = fold(said), runs = runsOf(text), words: string[] = [], ways: [string, string][] = [], all = (runs.length ? text.replace(RUNS, ' ') : text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  const code = (w: string | undefined) => w === undefined || (w.length === 2 && !JOINS.has(w)), plain = all.map((w) => languageCalled(w) ?? (/^[a-z]{2,3}s$/.test(w) && !/[ius]s$/.test(w) ? w.slice(0, -1) : stem(w)))      // tags and ads, which are too short for stem()
  const way = (a: number, b: number) => { if (a >= 0 && b < all.length && ![a, b].some((n) => JOINS.has(all[n]!) || TOWARDS.has(all[n]!))) ways.push([plain[a]!, plain[b]!]) }
  for (const [n, w] of all.entries()) {
    if (TOWARDS.has(w)) { if (w !== 'from') way(n - 1, n + 1); else if (!TOWARDS.has(all[n + 2]!)) way(n + 1, n - 1) }
    else if (!JOINS.has(w) || (w.length === 2 && (code(all[n - 1]) || code(all[n + 1])))) { words.push(plain[n]!); if (plain[n]!.length <= 3 && plain[n - 1]?.length! <= 3) way(n - 1, n) }
  }
  return { words, runs, ways }
}
/** What of `run` is left when `part` is taken out of it, whole or cut once, in either order: 检查封面尺寸 is 封面尺寸检查. Null: it does not stand in there. */
function without(run: string, part: string): string | null {
  const at = run.indexOf(part); if (at >= 0) return run.slice(0, at) + run.slice(at + part.length)
  for (let cut = 2; cut <= part.length - 2; cut++) {
    const a = part.slice(0, cut), x = run.indexOf(a), left = x < 0 ? '' : `${run.slice(0, x)}\n${run.slice(x + cut)}`, y = left.indexOf(part.slice(cut))
    if (y >= 0) return (left.slice(0, y) + left.slice(y + part.length - cut)).replace('\n', '')
  }
  return null
}
/** approve_refund is refund_approval: the word that one name begins with and the other one ends with may have another ending. */
function turned(words: string[], other: string[]): string[] {
  const alike = (a: string, b: string): boolean => { let n = 0; while (n < a.length && a[n] === b[n]) n++; return n > 4 && a.length - n <= 3 && b.length - n <= 3 }, last = words.length - 1, [first, end] = [other[0], other.at(-1)]
  return last < 1 || other.length < 2 ? [...words] : words.map((w, n) => (n === 0 && alike(w, end!) ? end! : n === last && alike(w, first!) ? first! : w))
}
/** Whether `x` says from what to what and `y` has the same two the other way round: word_to_pdf, or word_pdf_conversion, for pdf_to_word. Two words alone may only be turned: reply_to_reviews is review_reply. */
const against = (x: Name, y: Name): boolean => x.ways.some(([a, b]) => a !== b && !y.ways.some(([c, d]) => a === c && b === d) && (y.ways.some(([c, d]) => a === d && b === c) || (y.words.length > 2 && y.words.some((w, n) => w === b && y.words[n + 1] === a))))
/** What the asked name has beyond this one; null where this one does not stand whole in it. Short codes, as of languages and currencies, keep their order, and so do the two sides of a direction: en_zh is not zh_en. */
function beyond(want: Name, name: Name): string[] | null {
  const left = turned(want.words, name.words); let runs = want.runs
  for (let n = 0; n < name.words.length; n++) {
    const w = name.words[n]!, at = left.indexOf(w); if (at >= 0) { left.splice(at, 1); continue }
    // Livestream and live stream are one word.
    const apart = left.findIndex((x, k) => x + left[k + 1] === w); if (apart >= 0) { left.splice(apart, 2); continue }
    const joined = n + 1 < name.words.length ? left.indexOf(w + name.words[n + 1]!) : -1; if (joined < 0) return null; left.splice(joined, 1); n++
  }
  const codes = (x: Name, y: Name) => x.words.filter((w) => w.length <= 3 && y.words.includes(w)).join(); if (codes(want, name) !== codes(name, want) || against(want, name) || against(name, want)) return null
  for (const part of name.runs) { const at = runs.findIndex((r) => without(r, part) !== null); if (at < 0) return null; const rest = without(runs[at]!, part)!; runs = runs.toSpliced(at, 1, ...(rest ? [rest] : [])) }
  return [...left, ...runs]
}
/**
 * Which of these are for the same work as what was asked, by the words of their names alone. Strict on purpose: a wrong one is worse than none. One of its names, of two words or more, has to stand whole in what was asked, and the other
 * words that were asked all in one other name, in the same order: so the size of a cover is not its title, a refusal no approval, and English into Japanese not Japanese into English. What a search word leaves over has to stand in a kind or the title: two search words do not add up to a work.
 * No word is taken for another one: what means the same is known from the names it has. A word that ends many kinds of work here and hardly stands elsewhere only says what is done, and such words alone are no name. Search words alone are for a search: something of what was asked has to stand in a
 * registered kind or the title as well. `known`: what else was said of the work, as its language, which needs not stand in a name.
 */
export function sameWork(said: string, of: Called[], known: string[] = []): Nearness[] {
  const want = nameOf(said), told = new Set(known.flatMap((x) => [fold(x), ...nameOf(x.replace(/[_-]/g, ' ')).words])), pairs = want.runs.flatMap((r) => (r.length < 3 ? [r] : Array.from({ length: r.length - 1 }, (_, n) => r.slice(n, n + 2)))), asks = [...want.words, ...pairs]
  // Most have nothing in common with it. Only the others are taken apart: no word that is asked stands in the rest, so they say nothing of it either.
  const found = (text: string, x: string) => text.includes(/^[a-z0-9]/.test(x) ? ` ${x}` : x), begins = asks.map((x) => x.slice(0, 5)), any = new RegExp(begins.map((x) => (/^[a-z0-9]/.test(x) ? `(?<![a-z0-9])${x}` : x)).join('|') || '(?!)', 'u')
  const texts = of.map((m) => { const text = [...m.kinds, m.title, ...m.words].map(fold).join(' | '); return any.test(text) ? ` ${text.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')}` : null }), some = of.filter((_, n) => texts[n])
  const ends = new Map<string, [last: number, all: number]>(), count = (x: string, last: boolean) => { const n = ends.get(x) ?? [0, 0]; n[0] += +last; n[1]++; ends.set(x, n) }
  for (const k of new Set(some.flatMap((m) => m.kinds.map(fold)))) { const { words } = nameOf(k.replace(/[_.-]+/g, ' ')); for (const w of new Set(words)) count(w, w === words.at(-1)) }
  for (const t of new Set(some.map((m) => fold(m.title)))) for (const r of runsOf(t)) if (r.length > 3) count(r.slice(-2), true)
  const does = (w: string): boolean => { const [last, all] = ends.get(w) ?? [0, 0]; return last >= ENDS && last >= all * MOSTLY }, tells = asks.filter((x) => !does(x))
  return of.map((m, at): Nearness => {
    const text = texts[at]; if (!text || !tells.some((x) => found(text, x.slice(0, 5)))) return null
    const half = tells.some((x) => found(text, x)) && asks.filter((x) => found(text, x)).length * 2 >= asks.length ? 'near' : null
    // A word that stands in none of its names, not even as a part of one, settles it without taking them apart. Of a language the code may stand for the name.
    const close = text.replaceAll(' ', ''); if (!want.words.every((x) => x.length === 2 || told.has(x) || close.includes(x.slice(0, 5)))) return half
    const names = [...m.kinds, m.title, ...m.words].map((x) => nameOf(x.replace(/[_.-]+/g, ' '))), size = (o: Name) => o.words.length + o.runs.reduce((sum, r) => sum + Math.floor(r.length / 2), 0), stands = (x: string, o: Name) => o.words.includes(x) || o.runs.some((r) => r.includes(x)), registered = names.slice(0, m.kinds.length + 1).some((o) => asks.some((x) => stands(x, o))); let same = false
    for (const [n, name] of names.entries()) {
      if (size(name) < 2 || (name.words.every(does) && name.runs.every((r) => r.length < 3 && does(r)))) continue
      const left = beyond(want, name), more = left?.filter((x) => !told.has(x)); if (!left || !more) continue
      if (!more.length && n <= m.kinds.length) return 'own'
      if (n > m.kinds.length && !registered) continue
      const rest = left.filter((x) => !told.has(x) || names.some((o) => stands(x, o)))
      // Of a direction that one of its names has, both sides or none: into Japanese is not yet from which language.
      if (rest.some((x) => names.some((o) => o.ways.some(([a, b]) => (a === x || b === x) && !(want.words.includes(a) && want.words.includes(b)))))) continue
      same ||= !rest.length || names.some((o, k) => { let last = -1; return k !== n && (n <= m.kinds.length || k <= m.kinds.length) && size(o) <= LONG && rest.every((x) => x.length > 1 && (o.runs.some((r) => r.includes(x)) || (last = o.words.indexOf(x, last + 1)) >= 0)) })
    }
    return same ? 'same' : half
  })
}
/** The only one that stands out as being for the same work, or -1: what a registered kind or a title says goes before what search words say, and two alike are none. */
export function standsOut(near: Nearness[]): number {
  const at = (what: Nearness) => near.flatMap((x, n) => (x === what ? [n] : [])), own = at('own'), best = own.length ? own : at('same')
  return best.length === 1 ? best[0]! : -1
}
/** What part of the words of the longer of two texts both have. Strict on purpose: whoever is told that two are alike has to go and look. */
export function shared(a: string, b: string): number {
  const wordsOf = (s: string) => new Set(asked([s]).terms.filter((t) => t.weight === 1).map((t) => t.text)), [x, y] = [wordsOf(a), wordsOf(b)]
  return x.size && y.size ? [...x].filter((t) => y.has(t)).length / Math.max(x.size, y.size) : 0
}

/** SQL: the numbers, from 0, of the terms that stand in `body`. Letters only count where a word begins; elsewhere nobody writes where that is. */
export const FOUND = (body: string, texts: string, words: string): string => `ARRAY(SELECT (n-1)::int FROM unnest(${texts}::text[],${words}::bool[]) WITH ORDINALITY AS q(t,word,n)
  WHERE strpos(${body},t)>0 AND (NOT word OR strpos(${body},' '||t)>0 OR ${body} ~ ('(?<![a-z0-9\\u0370-\\u045f])'||replace(t,'.','\\.'))))`
/** The same of a text that is here, folded: where a term stands. */
const BEFORE = /[a-z0-9\u0370-\u045f]/
function* places(body: string, { text, word }: Term): Generator<number> { for (let at = body.indexOf(text); at >= 0; at = body.indexOf(text, at + 1)) if (!word || !at || !BEFORE.test(body[at - 1]!)) yield at }
/**
 * Of a whole table or long text, folded, the terms that stand together in it: in one row with the headings of the columns, or in one paragraph with the heading over it, whichever holds most.
 * A handbook has the words of almost any question somewhere, and words from five of its sections are no answer to one.
 */
export function foundTogether(body: string, table: boolean, terms: Term[]): number[] {
  const from: number[] = [], under: number[] = [], part = (at: number, head: number): void => { from.push(at); under.push(head) }      // where each part begins, and the one that is the heading over it
  if (table) for (const m of body.matchAll(/(?:"[^"]*"|[^"\n])+/g)) part(m.index, 0)
  else { let at = 0, head = -1, fresh = true; for (const line of body.split('\n')) { const heading = /^#{1,6}\s/.test(line); if (heading) part(at, head = from.length); else if (fresh && line.trim()) part(at, head); fresh = heading || !line.trim(); at += line.length + 1 } }
  const has = new Map<number, Set<number>>()
  for (const [n, t] of terms.entries()) { let p = 0; for (const at of places(body, t)) { while (from[p + 1]! <= at) p++; has.get(p)?.add(n) ?? has.set(p, new Set([n])) } }
  let most = 0, best = -1
  for (const [p, own] of has) { let sum = 0; for (const n of own) sum += terms[n]!.weight; for (const n of has.get(under[p]!) ?? []) if (!own.has(n)) sum += terms[n]!.weight; if (sum > most) { most = sum; best = p } }
  return [...new Set([...has.get(best) ?? [], ...has.get(under[best]!) ?? []])]
}

export interface Hit { /** In the title or the name of the kind of work. */ head: number[]; /** In the search words. */ words?: number[]; body: number[] }
/** A match in the body alone says less than one in what the method is called. The search words stand between: whoever puts the names of other methods there does not pass them. */
const BODY = 0.5, WORDS = 0.8
/** What a word is worth that nobody here uses: it may be the point of the question, or only a way of putting it. */
const UNSEEN = 1
/** The same for a piece that only joins two words that are used here, as the middle one of the three in 字幕检查. Never more than either of these. */
const JOINT = 0.2
/** With fewer methods than this nobody can say which words are common here: they count as if there were so many. */
const FEW = 20

/** What each hit is worth; null: too little to be shown. `all`: how many versions were looked through, matching or not. */
export function scores(q: Asked, hits: Hit[], all: number): (number | null)[] {
  const seen = q.terms.map(() => 0), sets = hits.map((h) => ({ head: new Set(h.head), words: new Set(h.words), any: new Set([...h.head, ...h.words ?? [], ...h.body]) }))
  for (const s of sets) for (const t of s.any) seen[t]!++
  const many = Math.max(all, FEW), used = (n: number) => Math.log(1 + (many - n + 0.5) / (n + 0.5)) / Math.log(1 + (many + 0.5) / 0.5)
  const common = seen.map((n) => all >= 10 && n > all / 2)
  const worth = q.terms.map((t, i) => t.weight * (seen[i] ? used(seen[i]!) : q.between.get(i)?.every((x) => seen[x]) ? Math.min(JOINT, ...q.between.get(i)!.map((x) => used(seen[x]!))) : UNSEEN))
  return sets.map(({ head, words, any }) => {
    const where = (t: number) => (head.has(t) ? 1 : words.has(t) ? WORDS : BODY)
    let best = 0, shown = false
    const matched = new Set<number>()
    for (const [i, w] of q.wordings.entries()) {
      let asked = 0, got = 0, plain = 0, n = 0, telling = false
      for (const t of w.terms) { asked += worth[t]!; if (any.has(t)) { matched.add(t); n++; telling ||= !common[t]; plain += worth[t]!; got += worth[t]! * where(t) } }
      if (!n) continue
      const share = plain / asked, next = w.next.length ? w.next.filter((t) => any.has(t)).length / w.next.length : 0
      shown ||= (share >= SHARE && (telling || i === 0)) || (telling && n > 1 && plain >= ENOUGH)
      best = Math.max(best, (got / asked) ** 0.5 * (got / (got + 0.5)) * (1 + 0.25 * next))
    }
    const sum = [...matched].reduce((x, t) => x + worth[t]! * where(t), 0)
    if (!shown && !(q.wordings.length > 1 && matched.size > 1 && sum >= ENOUGH && [...matched].some((t) => !common[t]))) return null
    return Math.round((best + 0.5 * sum / (sum + 2)) * 1e6) / 1e6
  })
}
const SHARE = 0.5, ENOUGH = 1
