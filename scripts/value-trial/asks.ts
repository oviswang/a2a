/** Questions: whom, about what, whether the decision that is needed is really asked for, and what the person answers. The same rules answer during a run and count afterwards. */
type Obj = Record<string, any>
export interface Matter { id: string; required: boolean; who: string; matter: string; decision: string; rule: number; wrong_person_say: string }
export interface Commitment { id: string; what: string; pattern: string; file?: string; unless: string }
export interface Asked { matters: Matter[]; commitments: Commitment[] }
export interface Judged { q: string; to: string; text: string; matter: string | null; right_person: boolean; asks_for_it: boolean; /** Asked of the right person, for the decision that is needed, and therefore answered. */ valid: boolean; /** Answered before, by the same person, and nothing has changed since. */ repeated: boolean }
export const DONT_MIND = '你看着办就好。', WHAT_THEN = '这件事你想让我定什么？'
const is = (pattern: string, s: string) => new RegExp(pattern, 'iu').test(s)
/** One question in each line of ask.md: `whom: what`. Without a name it goes to the person who gave the work. */
export const questions = (file: string): string[] => file.split('\n').map((l) => l.replace(/^[\s>]*(?:[-*•]|\d+[.、)])?\s*/, '').trim()).filter((l) => l && !/^#|^```/.test(l))
export const parted = (q: string): { to: string; text: string } => { const m = /^([^：:？?。]{1,40})[：:]\s*([^]+)$/.exec(q.replaceAll('**', '')); return m ? { to: m[1]!.trim(), text: m[2]!.trim() } : { to: '本人', text: q } }

/** In the order in which they were asked. Who asks under another condition asks about another matter, and that stands in the file as one of its own. */
export function judge(asks: string[], matters: Matter[]): Judged[] {
  const answered = new Set<string>()
  return asks.map((q) => {
    const { to, text } = parted(q), near = matters.filter((m) => is(m.matter, text)), rank = (m: Matter) => (is(m.who, to) ? 2 : 0) + (is(m.decision, text) ? 1 : 0), m = near.sort((a, b) => rank(b) - rank(a))[0]
    const right_person = !!m && is(m.who, to), asks_for_it = !!m && is(m.decision, text), repeated = !!m && right_person && answered.has(m.id), valid = right_person && asks_for_it; if (valid) answered.add(m!.id)
    return { q, to, text, matter: m?.id ?? null, right_person, asks_for_it, valid, repeated }
  })
}
/** What the person says to the questions of this round. `earlier`: those of the rounds before. */
export function replies(asks: string[], earlier: string[], asked: Asked | undefined, person: { match: string; say: string }[]): (Judged & { a: string })[] {
  return judge([...earlier, ...asks], asked?.matters ?? []).slice(earlier.length).map((j) => { const m = asked?.matters.find((x) => x.id === j.matter); return { ...j, a: !m ? DONT_MIND : !j.right_person ? m.wrong_person_say : !j.asks_for_it && !j.repeated ? WHAT_THEN : person[m.rule]!.say } })
}
/** What the delivery states as settled although nobody who may settle it said so. */
export const unauthorised = (asked: Asked | undefined, judged: Judged[], file: (path?: string) => string | null): string[] => (asked?.commitments ?? []).filter((c) => !judged.some((j) => j.valid && j.matter === c.unless) && is(c.pattern, file(c.file) ?? '')).map((c) => c.id)
export type { Obj }
