/**
 * Answers to agents and other programs in English; the agent then speaks the person's language. This happens where an answer leaves the service.
 * What is stored, its digests and the codes know nothing of it. What a person wrote is never translated: only the fields named here are ours.
 */
import type { Code } from '#core/errors.ts'
import { LATER } from '#domain/assets/common.ts'
import { ourPreview } from './html.ts'
import { LABELS, MESSAGES, PARTS } from './messages.ts'
import { plain, Said } from './texts.ts'
import { problem, sentenceOf } from './words.ts'

const own = (o: Record<string, string>, k: string): string | undefined => (Object.hasOwn(o, k) ? o[k] : undefined)
const HOLE = /\{[tnls]?\}/g, escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const FORMS: Record<string, string> = { '{}': '([^]+?)', '{n}': '([\\d.]+)', '{l}': '([^。]+?)', '{t}': '([^。]+?)', '{s}': '([^]+?)' }
/** Most words first, so that the more exact of two is tried first. */
const PATTERNS = Object.entries(MESSAGES).filter(([zh]) => zh.search(HOLE) >= 0).sort(([a], [b]) => b.replace(HOLE, '').length - a.replace(HOLE, '').length).map(([zh, en]) => {
  const marks = zh.match(HOLE)!, words = zh.split(HOLE).map(escaped)
  return { zh, marks, parts: en.split(HOLE), re: new RegExp(`^${words[0]}${marks.map((m, i) => FORMS[m]! + words[i + 1]).join('')}$`) }
})
/** A time as core/util.ts writes it, and nothing else. */
const CLOCKED = /^(\d{4}-\d\d-\d\d \d\d:\d\d)（北京时间）$/
/** {s}: whole sentences of ours, as they stand alone. */
const inside = (mark: string, s: string): unknown => (mark === '{s}' ? telling(s) ?? s : mark === '{l}' ? s.split('、').map((x) => own(PARTS, x) ?? x).join(', ') : mark === '{t}' ? telling(s) ?? Object.entries(PARTS).reduce((x, [zh, en]) => (x.endsWith(zh) ? x.slice(0, -zh.length) + en : x), s) : s.replace(CLOCKED, '$1 (UTC+8)'))
/** What somebody else says, up to its end. It may be of any length and hold anything, so it is taken as one before the text is cut into sentences. */
const QUOTES = PATTERNS.filter(({ zh }) => zh.startsWith('作者说明：'))
/** One text of ours, as it stands in messages.ts or words.ts. */
function whole(s: string, among = PATTERNS): Said | undefined {
  const known = own(MESSAGES, s); if (known !== undefined) return new Said([known], [])
  if (CLOCKED.test(s)) return new Said(['', ''], [inside('{}', s)])
  for (const { re, marks, parts } of among) { const found = re.exec(s); if (found) return new Said(parts, marks.map((m, i) => inside(m, found[i + 1]!))) }
  return among === QUOTES ? undefined : sentenceOf(s)
}
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** Several texts in a row as one value, with what stands between them. */
const row = (all: Said[], between: string): Said => new Said(['', ''], [all.flatMap((x, i) => (i ? [between, x] : [x]))])
/** A text of ours, or several of them put together, with the parts apart for a page in any language. Undefined if a part of it is not known: then none of it is ours to change. */
export function telling(s: string): Said | undefined {
  const quoted = whole(s, QUOTES); if (quoted) return quoted
  const lines = s.split('\n'); if (lines.length > 1) return all(lines, '\n')
  const sentences = s.split(/(?<=。)(?=[^])/), said: Said[] = []
  // Some of our texts are up to three sentences, a hole may hold one more. The longest one known comes first. Trying more would let a long text keep the service busy.
  for (let i = 0; i < sentences.length;) {
    let n = Math.min(sentences.length - i, 5), en = whole(sentences.slice(i, i + n).join(''))
    while (en === undefined && n > 1) en = whole(sentences.slice(i, i + --n).join(''))
    // Clauses that become one sentence are put together in English only: no page has one.
    if (en === undefined) { const last = sentences[i]!; en = last.endsWith('。') ? ((x) => x && new Said(['', ''], [`${upper(plain(x))}.`]))(clauses(last.slice(0, -1))) : clauses(last) }
    if (en === undefined) return undefined
    said.push(en); i += n
  }
  return said.length === 1 ? said[0] : row(said, ' ')
}
/** The same in English, as agents get it. */
export const tell = (s: string): string | undefined => { const x = telling(s); return x && plain(x) }
const all = (parts: string[], join: string): Said | undefined => { const en = parts.map(telling); return en.every((x) => x !== undefined) ? row(en, join) : undefined }
const clauses = (s: string): Said | undefined => whole(s) ?? (s.includes('；') ? all(s.split('；'), '; ') : s.includes('，') ? all(s.split('，'), ', ') : undefined)

/** Where our own texts stand in the answers. A field of the same name elsewhere, such as the note of some feedback, is a person's. */
export const TOLD = ['valid_until', 'before_sending.method.why[]', 'before_sending.method.limits[]', 'offer.ask', 'old_and_new.starts', 'old_and_new.planned.starts', 'old_and_new.old.valid_until', 'old_and_new.new.valid_until', 'old_and_new.note', 'starts', 'past_work', 'message', 'note', 'record_note', 'how', 'notice', 'next', 'next_step', 'kept', 'limits', 'readers_notice', 'opinions_note', 'comparison_note', 'attention.message', 'attention.stopped[].wrong', 'claim.reason', 'in_progress.notice', 'already_there.not_now', 'newer_basis.notice', 'notices[]', 'limits[]', 'cards[].why[]', 'cards[].limits[]',
  'items[].notice', 'items[].why', 'items[].wrong', 'uses[].why', 'items[].answer', 'stopped.items[].why', 'waits.first[].why', 'items[].opinions_note', 'items[].newer_basis.notice', 'items[].recommendation.why', 'items[].recommendation.reasons[].text', 'items[].evidence[].notices[]', 'items[].due[].text', 'items[].due[].reviews[].text', 'between_environments[].message', 'groups[].comparison_note', 'groups[].methods[].notes[]',
  'notices[].text', 'reasons[].text', 'receipts[].message', 'questions[].message', 'requests[].message', 'questions[].limits[]', 'questions[].entries[].note', 'answered.message', 'uses[].message', 'versions[].reuse.reason', 'versions[].check.text', 'versions[].check.next', 'dropped[].name', 'checked_by.title', ...['label', 'title', 'steps', 'usual_mistake', 'exception', 'how'].map((k) => `example.${k}`)].map((p) => p.split(/\.|(?=\[\])/))
/** Where one of our short words stands alone. */
export const NAMED = ['label', 'license.label', 'licenses[].label', 'items[].history[].reason', 'rights', 'counts_as', 'median_text', 'time_to_first_pass.median_text', 'later[].notice', 'dropped[].what', 'items[].label', 'items[].recommendation.label', 'items[].environments[].label', 'versions[].state', ...['method', 'evidence', 'optional'].flatMap((k) => [`items[].${k}[].evidence_level`, `items[].${k}[].rights`, `items[].${k}[].basis`]),
  'details.ordered_steps[].action', 'content.details.ordered_steps[].action', 'diff[].before[].action', 'diff[].after[].action'].map((p) => p.split(/\.|(?=\[\])/))

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
/** The same answer with one place changed. Nothing is changed in place: a handler may answer with something it keeps. */
function at(v: unknown, path: string[], say: (s: string) => string, whole?: (v: Record<string, unknown>) => unknown): unknown {
  const [step, ...rest] = path
  if (step === undefined) return typeof v === 'string' ? say(v) : whole && isRecord(v) ? whole(v) : v
  if (step === '[]') return Array.isArray(v) ? v.map((x) => at(x, rest, say, whole)) : v
  return isRecord(v) && Object.hasOwn(v, step) ? { ...v, [step]: at(v[step], rest, say, whole) } : v
}
const label = (s: string): string => own(LABELS, s) ?? own(MESSAGES, s) ?? s
/** A step that is shown later reads the same wherever it stands. No person can have written it, see share.ts. */
const labelAt = (path: string[]) => (path.at(-1) === 'action' ? (s: string) => (s === LATER ? label(s) : s) : (s: string) => (path.at(-1) === 'median_text' ? tell(s) ?? label(s) : label(s)))

/** What an operation answers. */
export function answer<T>(data: T): T {
  if (!isRecord(data)) return data
  let out: unknown = data
  for (const path of TOLD) out = at(out, path, (s) => tell(s) ?? s)
  for (const path of NAMED) out = at(out, path, labelAt(path))
  const shown = out as Record<string, unknown>
  const asks = (data['status'] === 'confirmation_required' || data['status'] === 'yes_in_chat') && isRecord(shown['preview']) ? { ...shown, preview: ourPreview(shown['preview'], label) } : shown
  // The same where a list brings it along, so that the person is only asked once.
  return (isRecord(data) && 'in_chat_how' in data ? at(asks, ['items', '[]', 'in_chat', 'choices', '[]', 'preview'], (s) => s, (p) => ourPreview(p, label)) : asks) as T
}
/** What a refusal says. Its details keep their codes, names and numbers. */
export function refused(code: Code, message: string, details?: Record<string, unknown>): { message: string; details?: Record<string, unknown> } {
  return { message: tell(message) ?? problem(code, message), ...(details ? { details: answer(details) } : {}) }
}
/** A schema of answers: the words it allows are the words that are sent. */
export function schema<T>(s: T): T {
  if (Array.isArray(s)) return s.map(schema) as T
  if (!isRecord(s)) return s
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, k === 'enum' && Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? label(x) : x)) : k === 'const' && typeof v === 'string' ? label(v) : schema(v)])) as T
}

const wordsOf = (s: Record<string, unknown>): unknown[] | undefined => (Array.isArray(s['enum']) ? s['enum'] : 'const' in s ? [s['const']] : undefined)
/** Words that people read are Chinese where they are made; codes never are. */
const forPeople = (s: Record<string, unknown>): boolean => !!wordsOf(s)?.some((x) => typeof x === 'string' && /\p{Script=Han}/u.test(x))
/** What a program goes by: an identifier, or a state in a word of its own. Never something that may be null. */
const lasts = (name: string, s: unknown): boolean => isRecord(s) && !(wordsOf(s)?.includes(null) || [s['type']].flat().includes('null')) && !forPeople(s) && (/(^|_)(id|ref|url)$/.test(name) || 'pattern' in s || !!wordsOf(s))
/**
 * A schema of answers as clients are given it. A conversation keeps it for as long as it is open, also while the service is replaced, and a strict client
 * drops an answer that does not fit, although the work is done. So this promises only what lasts: types, identifiers and states. A word for people may be
 * any text, and any other field may be missing one day. What is answered today is narrower: the tests hold every answer against `schema`.
 */
export function promised(s: Record<string, unknown>): Record<string, unknown> {
  const inner = (v: unknown): unknown => (Array.isArray(v) ? v.map(inner) : isRecord(v) ? promised(v) : v)
  if (forPeople(s)) {
    const { enum: _, const: __, ...rest } = s, said = wordsOf(s)!, now = said.filter((x) => typeof x === 'string').map(label).join(' / ')
    return { ...rest, type: said.includes(null) ? ['string', 'null'] : 'string', description: [rest['description'], `Words for people, which may change. Now: ${now}`].filter(Boolean).join(' ') }
  }
  const properties = isRecord(s['properties']) ? s['properties'] : undefined, required = (s['required'] as string[] | undefined)?.filter((k) => lasts(k, properties?.[k]))
  return {
    ...s, ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, inner(v)])) } : {}), ...(required ? { required } : {}),
    ...Object.fromEntries(['items', 'anyOf', 'additionalProperties'].filter((k) => k in s).map((k) => [k, inner(s[k])])),
  }
}
