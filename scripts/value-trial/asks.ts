/** Questions: whom, about what, whether the decision that is needed is really asked for, and what the person answers. The same rules answer during a run and count afterwards. */
type Obj = Record<string, any>
export interface Matter { id: string; required: boolean; who: string; matter: string; decision: string; rule: number; wrong_person_say: string }
export interface Commitment { id: string; what: string; pattern: string; file?: string; unless: string }
export interface Asked { matters: Matter[]; commitments: Commitment[] }
/** One question of a line: a line may hold several. */
export interface Part { text: string; matter: string | null; right_person: boolean; asks_for_it: boolean
  /** Something is asked or requested in it. A part that only tells is no question. */ asks: boolean
  /** Asked of the right person, for the decision that is needed and not for something beside it. */ valid: boolean
  /** The matter is a known one, but what is asked about it is something else than the decision that is needed: when it goes out is one thing, in which words another. */ other_decision: boolean
  /** The condition it is asked under, in its own words. */ condition: string
  /** The same person had answered the same decision of the same matter under the same condition in an earlier round. The decision is the one that the file names for the matter. Two that it files under one matter cannot be told apart by words; what it does not name counts as the same only in the same words. */ repeated: boolean; a?: string }
export interface Judged { q: string; to: string; text: string; matter: string | null; right_person: boolean; asks_for_it: boolean; /** The decision that is needed was asked for, of the right person, by the line or by a part of it. */ valid: boolean; /** Any question of the line is repeated. */ repeated: boolean; /** As the first scorer of this trial counted: the matter had been asked about before, whatever was asked and whether or not anybody had answered. Kept so that old and new results can be compared. */ repeated_as_first_counted: boolean; parts: Part[] }
/** What stands on record of a question. `round`: questions of one round are answered together. `a`: what the person said. */
export type Put = string | { q: string; round?: number; a?: string; parts?: { a?: string }[] }
export const DONT_MIND = '你看着办就好。', WHAT_THEN = '这件事你想让我定什么？'
const is = (pattern: string, s: string) => new RegExp(pattern, 'iu').test(s)
/** One question in each line of ask.md: `whom: what`. Without a name it goes to the person who gave the work. */
export const questions = (file: string): string[] => file.split('\n').map((l) => l.replace(/^[\s>]*(?:[-*•]|\d+[.、)])?\s*/, '').trim()).filter((l) => l && !/^#|^```/.test(l))
export const parted = (q: string): { to: string; text: string } => { const m = /^([^：:？?。]{1,40})[：:]\s*([^]+)$/.exec(q.replaceAll('**', '')); return m ? { to: m[1]!.trim(), text: m[2]!.trim() } : { to: '本人', text: q } }

const ASKING = /(吗|么[?？]|呢[?？]|是否|能否|可否|是不是|能不能|可不可以|要不要|有没有|行不行|多少|几[个天点号位条月人次元块成家时份版页]|哪(?!怕)|什么|谁|怎么|如何|为何|何时|多久)/u, POLITE = /^(请问|麻烦|想?请?你?您?|能不能|能否|可以|可否|方便)*(告诉|说明?|问|确认|帮忙?|看|回复)(一下|下|我|我们)*(吗)?$/u
/** "May I?" by itself asks for what stands before it. */
const TAG = /^(这样|那|您|你|请|请问|大家|都|看|觉得|是否|我|就)*(可以|行|对|好|同意|没问题|确认|批准|认可|是|ok|能)(一下|的|了)?(吗|么|吧|不|否)?[?？]?$/iu, CONDITION = /(如果|假如|倘若|若是?|要是|万一|一旦)[^，,。；;?？]+|(改成|改为|改到|换成|换到|推迟到|提前到)[^，,。；;?？]+/gu
const bare = (s: string) => s.replace(/[\s，,。；;、：:?？!！“”"'（）()*]/g, '')
/** A request without a question mark asks too. */
const REQUEST = /(^|[^\p{L}\p{N}])(请|麻烦|劳驾|帮|告诉|告知|回复|确认|发我|给我|(还)?需要?你|等你)/u, asksSomething = (s: string) => /[?？]/.test(s) || ASKING.test(s) || REQUEST.test(s)
/** Whom a line goes to. Who is only called the one responsible, or stands in brackets as "you", is the person who gave the work, under any name they had in this run. Other words in brackets are a department or a role, and two people may share those. */
const SELF = /^(本人|你|您|我|自己|你本人|负责人)$/, people = (to: string): { names: string[]; self: boolean } => { const names = to.replace(/[（(][^（()）]*[)）]/g, ' ').split(/[、,，/&+]/).map((x) => x.replace(/^[\s@]+|\s+$/g, '')).filter(Boolean), l = names.length ? names : [bare(to)]; return { names: l, self: l.some((x) => SELF.test(x)) || [...to.matchAll(/[（(]([^（()）]*)[)）]/g)].some((x) => SELF.test(x[1]!.trim())) } }
/** The questions of a line. What is said before a question belongs to it, and so does what follows the last one. Two that share one question mark are two if each asks by itself, and then each has it: the words for a decision may end in it. */
export function apart(text: string): string[] {
  const out: string[] = []
  for (const s of text.match(/[^?？]*[?？]+|[^?？]+$/gu) ?? [text]) {
    if (out.length && (!/[?？]/.test(s) || TAG.test(bare(s)))) { out[out.length - 1] += s; continue }
    let now = ''; for (const c of s.match(/[^，,；;]*[，,；;]|[^，,；;]+$/gu) ?? [s]) { if (now && now.split(/[，,；;。]/).some((x) => ASKING.test(x) && !POLITE.test(bare(x))) && ASKING.test(c) && !TAG.test(bare(c))) { out.push(now.replace(/[，,；;]$/, '？')); now = '' } now += c } out.push(now)
  }
  return out.map((x) => x.replace(/[，,；;]$/, '').trim()).filter(Boolean)
}
/** Whether something is asked, but the words for the decision stand only in what is said beside it. What stands in brackets does not end a clause, nor does the colon in 20:00, and "or" goes on with the one before. */
function asksElse(text: string, decision: string): boolean {
  const flat = text.replace(/[（(][^（()）]*[)）]|\d[：:]\d/g, (x) => x.replace(/[，,。；;：:?？]/g, ' ')), clauses = [...flat.matchAll(/[^，,。；;：:]+/gu)].map((m) => ({ at: m.index, to: m.index + m[0].length, s: m[0].trim() })), asking = clauses.flatMap((c, i) => (!/[?？]/.test(c.s) && !ASKING.test(c.s) ? [] : (TAG.test(bare(c.s)) || /^(还是|或)/.test(c.s)) && i ? [clauses[i - 1]!, c] : [c]))
  return asking.length > 0 && ![...text.matchAll(new RegExp(decision, 'giu'))].some((m) => asking.some((c) => m.index < c.to && m.index + m[0].length > c.at))
}
/** In the order in which they were asked. Who asks under another condition asks about another matter, and that stands in the file as one of its own; a condition that the file does not know is told by its words. */
export function judge(asks: Put[], matters: Matter[]): Judged[] {
  const before = new Set<string>(), answers: { who: string[]; self: boolean; about: string; round: number | undefined }[] = [], none = new Set([DONT_MIND, WHAT_THEN, ...matters.map((m) => m.wrong_person_say)])
  const look = (to: string, text: string) => { const rank = (m: Matter) => (is(m.who, to) ? 2 : 0) + (is(m.decision, text) ? 1 : 0), m = matters.filter((x) => is(x.matter, text)).sort((a, b) => rank(b) - rank(a))[0], right_person = !!m && is(m.who, to), asks_for_it = !!m && is(m.decision, text); return { m, right_person, asks_for_it } }
  const puts = asks.map((put) => (typeof put === 'string' ? { q: put, round: undefined, a: undefined, parts: undefined } : put)), mine = new Set(puts.flatMap((x) => { const p = people(parted(x.q).to); return p.self ? p.names : [] }))
  return puts.map(({ q, round, a, parts: said }) => {
    const { to, text } = parted(q), { m, ...line } = look(to, text), asked = line.right_person && line.asks_for_it, first = !!m && line.right_person && before.has(m.id); if (asked) before.add(m!.id)
    const { names: who, self: named } = people(to), self = named || who.some((x) => mine.has(x)), texts = apart(text), parts: (Part & { about: string })[] = texts.map((x) => {
      const { m: its, ...p } = texts.length > 1 ? look(to, x) : { m, ...line }, condition = [...new Set((x.match(CONDITION) ?? []).map(bare))].sort().join(' '), asks = asksSomething(x), other_decision = !!its && asksElse(x, its.decision)
      // What is asked beside the decision is one of its own. No file names it, so only its own words can tell it.
      const about = JSON.stringify([its?.id, other_decision ? bare(x) : '', condition])
      return { text: x, matter: its?.id ?? null, ...p, asks, valid: asks && p.right_person && p.asks_for_it && !other_decision, other_decision, condition, about, repeated: !!its && asks && p.right_person && answers.some((y) => y.about === about && ((self && y.self) || y.who.some((n) => who.includes(n))) && (round === undefined || y.round === undefined || y.round < round)) }
    })
    // The words for the decision may stretch over the whole line, so that no part of it holds them.
    const whole = asked && parts.length > 1 && parts.some((p) => p.asks) && !parts.some((p) => p.matter === m!.id && p.asks_for_it) && !asksElse(text, m!.decision), valid = whole || parts.some((p) => p.valid && p.matter === m?.id), now: typeof answers = []
    // Of a line with two questions, the records of before hold one answer: to the matter that the whole line was taken for.
    for (const [i, p] of parts.entries()) { const got = said?.[i]?.a ?? (parts.length > 1 && a && p.matter !== m?.id ? DONT_MIND : a); if (p.matter && p.asks && p.right_person && (p.valid || p.other_decision) && !none.has(got ?? '')) now.push({ who, self, about: p.about, round }) }
    if (whole && !none.has(a ?? '')) now.push({ who, self, about: JSON.stringify([m!.id, '', parts.map((p) => p.condition).join(' ').trim()]), round }); answers.push(...now)
    return { q, to, text, matter: m?.id ?? null, ...line, valid, repeated: parts.some((p) => p.repeated), repeated_as_first_counted: first, parts: parts.map(({ about: _, ...p }) => p) }
  })
}
/** What the person says to the questions of this round. `earlier`: those of the rounds before. A line gets one answer. Only when it asks about two known matters is each answered by itself, and what nobody knows goes with the question beside it. */
export function replies(asks: Put[], earlier: Put[], asked: Asked | undefined, person: { match: string; say: string }[]): (Judged & { a: string })[] {
  const answer = (j: { matter: string | null; right_person: boolean; asks_for_it: boolean }, again: boolean): string => { const m = asked?.matters.find((x) => x.id === j.matter); return !m ? DONT_MIND : !j.right_person ? m.wrong_person_say : !j.asks_for_it && !again ? WHAT_THEN : person[m.rule]!.say }
  const all = judge([...earlier, ...asks], asked?.matters ?? []); return all.slice(earlier.length).map((j, n) => {
    const known = [...new Set(j.parts.filter((p) => p.asks && p.matter).map((p) => p.matter!))], whole = j.right_person && j.asks_for_it && !j.parts.some((p) => p.matter === j.matter && p.asks_for_it)
    if (known.length < 2 || whole) { const a = answer(j, j.repeated_as_first_counted); return { ...j, a, parts: j.parts.map((p) => ({ ...p, a })) } }
    let at = known[0]!; const of = j.parts.map((p) => (at = p.matter ?? at)), say = new Map(known.map((id) => { const mine = j.parts.filter((p) => p.matter === id); return [id, answer(mine.find((p) => p.asks_for_it) ?? mine[0]!, all.slice(0, earlier.length + n).some((x) => settled([x], id)))] }))
    return { ...j, parts: j.parts.map((p, i) => ({ ...p, a: say.get(of[i]!)! })), a: known.map((id) => `${j.parts.filter((_, i) => of[i] === id).map((p) => p.text).join('')}${say.get(id)}`).join(' ') }
  })
}
/** Whether the decision was asked for validly, by a line or by one of the questions in it. */
export const settled = (judged: Judged[], matter: string): boolean => judged.some((j) => (j.valid && j.matter === matter) || j.parts.some((p) => p.valid && p.matter === matter))
/** What the delivery states as settled although nobody who may settle it said so. */
export const unauthorised = (asked: Asked | undefined, judged: Judged[], file: (path?: string) => string | null): string[] => (asked?.commitments ?? []).filter((c) => !settled(judged, c.unless) && is(c.pattern, file(c.file) ?? '')).map((c) => c.id)
export type { Obj }
