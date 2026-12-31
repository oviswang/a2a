/**
 * Words of a search and what a match is worth. The database only says which words stand where, for the versions this person may find;
 * everything else is counted here, so that it can be tried without a database. No list of synonyms and no language model: other wordings
 * come from the agent that asks and from the search words a method carries.
 */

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
/** What part of the words of the longer of two texts both have. Strict on purpose: whoever is told that two are alike has to go and look. */
export function shared(a: string, b: string): number {
  const wordsOf = (s: string) => new Set(asked([s]).terms.filter((t) => t.weight === 1).map((t) => t.text)), [x, y] = [wordsOf(a), wordsOf(b)]
  return x.size && y.size ? [...x].filter((t) => y.has(t)).length / Math.max(x.size, y.size) : 0
}

/** SQL: the numbers, from 0, of the terms that stand in `body`. Letters only count where a word begins; elsewhere nobody writes where that is. */
export const FOUND = (body: string, texts: string, words: string): string => `ARRAY(SELECT (n-1)::int FROM unnest(${texts}::text[],${words}::bool[]) WITH ORDINALITY AS q(t,word,n)
  WHERE strpos(${body},t)>0 AND (NOT word OR strpos(${body},' '||t)>0 OR ${body} ~ ('(?<![a-z0-9\\u0370-\\u045f])'||replace(t,'.','\\.'))))`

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
