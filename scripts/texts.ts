/**
 * Every text that a page can show, read from the source: what each file in apps/service/texts/ needs.
 *   node scripts/texts.ts        lists them as JSON: English, Chinese, where it stands, and whether somebody agrees to something with it
 *   node scripts/texts.ts de     lists what is wrong with that file, and what it still lacks
 *   node scripts/texts.ts de checked   notes that somebody who has not seen the source has compared the texts that people agree to
 */
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { allOps } from '#domain/registry.ts'
import { FIRST_LICENSE } from '../apps/service/html.ts'
import { LABELS, MESSAGES, PARTS } from '../apps/service/messages.ts'
import { catalogues, isTag, keyOf, offered, type Entry, type Tag } from '../apps/service/texts.ts'
import { CODES, HEADINGS, PROBLEMS, SAYS, TITLES } from '../apps/service/words.ts'
import { end, ROOT, source, textsIn, tokens, type Token } from '../tests/source.ts'

const HAN = /\p{Script=Han}/u, HOLE = /\{\w?\}/g
export interface Need { zh: string; where: string[]; agree: boolean; counts?: true }

/** Refusals that a page can show, with the place where each is written. */
export function refusals(): Map<string, string> {
  const found = new Map<string, string>()
  const read = (file: string, only?: string[]) => { for (const [name, t] of source(file).defs) if (!only || only.includes(name)) for (let i = 0; i < t.length; i++) if (['fail', 'AppError', 'HttpError', 'refuse', 'closed'].includes(t[i]!.text) && t[i + 1]?.text === '(') for (let j = i; j < end(t, i + 2, false); j++) if (HAN.test(t[j]!.text)) found.set(t[j]!.text, file) }
  for (const f of ['login', 'web', 'oauth', 'respond', 'app', 'pages/act', 'pages/confirm', 'pages/join', 'pages/people', 'pages/questions', 'pages/requests', 'pages/keeping', 'pages/platform']) read(`apps/service/${f}.ts`)
  read('packages/domain/connect.ts'); read('packages/domain/joining.ts'); read('packages/domain/platform.ts'); read('packages/domain/ops/platform.ts'); read('packages/domain/ops/identity.ts', ['alreadyCreated', 'mayCreate', 'checkNewOrg', 'makeOrg', 'answerInvite', 'join', 'mayJoin', 'ownConnection', 'endConnection', 'stopLookup', 'switched', 'applySwitches'])
  // The pages under /do run these operations themselves, so every refusal of theirs can be shown.
  for (const f of ['act', 'keeping', 'assets/checks', 'assets/rights', 'assets/start', 'capabilities/approve', 'capabilities/defaults', 'capabilities/standard', 'capabilities/text', 'core/stop']) read(`packages/domain/${f}.ts`)
  read('packages/domain/ops/exports.ts'); read('packages/domain/ops/questions.ts'); read('packages/domain/ops/requests.ts'); read('packages/domain/requests.ts'); read('packages/domain/ops/learning.ts', ['lockIssue', 'recordFollowUp'])
  read('packages/domain/capabilities/reviews.ts', ['requireEnv', 'checkReasons', 'moved', 'requireRubric', 'assess', 'saveReview']); read('packages/domain/core/execute.ts', ['admit', 'stillMember', 'authorize', 'stillAllowed', 'consumeConfirmation', 'refuseNewLearning', 'execute'])
  read('packages/domain/assets/submissions.ts', ['resolve', 'decides', 'accept', 'audience', 'load']); read('packages/domain/assets/share.ts', ['passOn', 'readiness', 'admissible', 'standsOn', 'stands', 'commit']) /* the confirm page runs them */; read('packages/domain/assets/common.ts'); read('packages/domain/capabilities/graph.ts', ['requireMaintainer', 'parseNode', 'addLink'])
  read('packages/domain/ops/identity.ts', ['inviteMember', 'notAlreadyIn', 'revokeInvite', 'setMemberPermissions', 'onlyLess', 'lockMembersAsOwner', 'keepAnOwner', 'removeMember', 'handover'])
  read('packages/domain/core/trusted.ts'); read('packages/domain/core/errors.ts'); read('packages/domain/downloads.ts'); read('packages/domain/receipts.ts', ['revealConnectorSecret', 'signingKey'])
  const owners = /OWNERS_ONLY = '([^']+)'/.exec(readFileSync(`${ROOT}packages/domain/core/execute.ts`, 'utf8')); if (owners) found.set(owners[1]!, 'packages/domain/core/execute.ts')
  return found
}

/** Pages on which somebody decides something: signs in, connects, confirms, joins or leaves, checks, approves, answers, exports, revokes or takes back. */
const AGREE = /(html|web|oauth|agents|pages\/(?:act|confirm|filled|join|keeping|people|platform|questions|requests|tables)|words)\.ts$/
/** Fields of an answer that pages take over: what comes next, and what to know about a version. */
const NOTES = new Set(['next', 'notice', 'notices', 'why'])
function notes(): string[] {
  const found = new Map<string, string>()
  for (const file of globSync('packages/domain/{*,assets/*,capabilities/*,ops/*}.ts', { cwd: ROOT })) for (const t of source(file).defs.values()) for (let i = 0; i < t.length; i++) if (t[i]!.kind === 'word' && NOTES.has(t[i]!.text) && t[i + 1]?.kind === 'mark' && [':', '='].includes(t[i + 1]!.text) && t[i + 2]?.text !== '=') textsIn(file, t.slice(i + 2, end(t, i + 2)), found, new Set(), file)
  for (const file of ['act', 'keeping', 'connect', 'attention', 'requests', 'assets/example', 'capabilities/outcome', 'capabilities/standard']) for (const x of tokens(readFileSync(`${ROOT}packages/domain/${file}.ts`, 'utf8'))) if (x.kind === 'text' && HAN.test(x.text)) found.set(x.text, file)
  return [...found.keys()]
}

/** The texts of one value: more than one where the source chooses between them. What is compared, looked up or handed to a function is no text of the page. */
function shown(t: Token[], from: number, to: number): { text: string; tagged: boolean }[] {
  const out: { text: string; tagged: boolean }[] = []
  for (let i = from; i < to; i++) {
    const { kind, text } = t[i]!, before = t[i - 1]
    if (kind === 'word' && t[i + 1]?.text === '(' && t[i + 1]?.kind === 'mark') { i = end(t, i + 2, false); continue }
    if (kind !== 'text') continue
    const tagged = before?.kind === 'word' && ['e', 'z'].includes(before.text)
    if (!(before?.kind === 'mark' && ['=', '['].includes(before.text) && i > from)) out.push({ text, tagged })
    for (let n = text.split('{}').length - 1; n > 0 && t[i + 1]?.text === '(' && t[i + 1]?.kind === 'mark'; n--) i = end(t, i + 2, false)
  }
  return out
}

let read: { needs: Map<string, Need>; untagged: Map<string, string[]> } | undefined
/** `untagged`: texts of a page with a value already put in, by file. No catalogue can know them. */
export function texts(): { needs: Map<string, Need>; untagged: Map<string, string[]> } {
  if (read) return read
  const needs = new Map<string, Need>(), untagged = new Map<string, string[]>()
  const need = (en: string, zh: string, where: string, agree: boolean, counts?: boolean) => {
    const key = keyOf(en.split(HOLE)); if (!/\p{L}|[^\s{}\d]/u.test(key)) return
    const n = needs.get(key) ?? { zh, where: [], agree: false }; if (!n.where.includes(where)) n.where.push(where)
    if (HAN.test(zh) && !HAN.test(n.zh)) n.zh = zh
    n.agree ||= agree; if (counts) n.counts = true; needs.set(key, n)
  }
  for (const path of globSync('apps/service/**/*.ts', { cwd: ROOT }).sort()) {
    if (/(messages|words|texts|answers|testing)\.ts$/.test(path)) continue
    const where = path.replace('apps/service/', ''), t = tokens(readFileSync(ROOT + path, 'utf8')), agree = AGREE.test(where), ones = new Set<number>(), counted = new Set<number>()
    const pair = (zh: [number, number], en: [number, number]) => {
      const chinese = shown(t, ...zh), english = shown(t, ...en)
      english.forEach((x, i) => {
        if (HAN.test(x.text)) return
        if (!x.tagged && x.text.includes('{}')) { untagged.set(where, [...untagged.get(where) ?? [], x.text]); return }
        need(x.text, (chinese.length === english.length ? chinese[i] : chinese[0])?.text ?? '', where, agree, [...counted].some((n) => n >= en[0] && n < en[1]) && t.slice(...en).some((y, k) => y.text === x.text && counted.has(en[0] + k)))
      })
    }
    for (let i = 0; i < t.length; i++) if (t[i]!.text === 'many' && t[i]!.kind === 'word' && t[i + 1]?.text === '(') {
      const one = end(t, i + 2) + 1, other = end(t, one) + 1
      for (let j = one; j < other; j++) ones.add(j); for (let j = other; j < end(t, other); j++) if (t[j]!.kind === 'text') { counted.add(j); break }
    }
    for (let i = 0; i < t.length; i++) {
      const { kind, text } = t[i]!, next = t[i + 1]?.text
      if (kind === 'word' && text === 'e' && t[i + 1]?.kind === 'text' && !ones.has(i)) need(next!, '', where, agree, counted.has(i + 1))
      let open = kind === 'word' && ['t', 'pick'].includes(text) && next === '(' && t[i - 1]?.text !== '.' ? i + 2 : 0
      if (kind === 'word' && text === 'inLang' && next === '(') { const close = end(t, i + 2, false); if (t[close + 1]?.text === '(') open = close + 2 }
      if (open) { const first = text === 'pick' ? end(t, open) + 1 : open, second = end(t, first) + 1; if (t[second - 1]?.text === ',') pair([first, second - 1], [second, end(t, second)]) }
      // A table: { zh: '…', en: '…' }
      if (kind === 'word' && text === 'en' && next === ':' && t[i - 1]?.text === ',') { let z = i - 2; while (z > 0 && !(t[z]!.text === 'zh' && t[z + 1]!.text === ':') && i - z < 40) z--; if (t[z]!.text === 'zh') pair([z + 2, i - 1], [i + 2, end(t, i + 2)]) }
      // A table: ['…', '…']
      if (kind === 'text' && !HAN.test(text) && /^\p{L}[^_]*$/u.test(text) && t[i - 1]?.text === ',' && t[i - 2]?.kind === 'text' && HAN.test(t[i - 2]!.text) && ['[', ','].includes(t[i - 3]?.text ?? '')) pair([i - 2, i - 1], [i, i + 1])
    }
  }
  const words = 'words.ts'
  for (const [zh, en] of [...Object.entries(HEADINGS), ...Object.entries(SAYS)]) need(en, zh, words, true)
  for (const [zh, en] of Object.entries(PROBLEMS)) need(en, zh, words, false)
  for (const [code, en] of Object.entries(CODES)) need(en, code, words, false)
  // A proposal is prepared by one operation and handed in under the name of another.
  for (const title of [...allOps.filter((o) => o.confirm).map((o) => o.title), '提交提案']) if (TITLES[title]) need(TITLES[title]!, title, words, true)
  need(LABELS[FIRST_LICENSE]!, FIRST_LICENSE, 'messages.ts', true)
  need('{} {}', '', words, false); need('{} · {}', '', words, true); need('{} version unknown', '{} 版本未知', words, true); need('{} ({})', '{}（{}）', words, true)
  // From the answers for agents only what a page takes over: refusals, and the notes written beside the pages. A note that names a tool stays with the agents.
  const TOOLS = new RegExp(`\\b(?:${allOps.map((o) => o.name).filter((n) => n.includes('_')).join('|')})\\b`)
  const plain = (s: string) => s.replace(HOLE, '{}'), refused = [...refusals().keys()].map(plain), noted = notes().map(plain)
  // An address may be put behind a text later: then the text ends where its last hole is.
  const among = (all: string[], zh: string): boolean => all.some((x) => x.includes(zh) || zh.endsWith('：{}') && x.endsWith(zh.slice(0, -2)))
  for (const [zh, en] of Object.entries(MESSAGES)) if (plain(zh).replaceAll('{}', '').length > 3 && !Object.hasOwn(PROBLEMS, zh) && (among(refused, plain(zh)) || !TOOLS.test(en) && among(noted, plain(zh)))) need(en, zh, 'messages.ts', false)
  for (const [zh, en] of Object.entries(PARTS)) if (refused.includes(zh) || noted.includes(zh)) need(en, zh, 'messages.ts', false)
  return read = { needs, untagged }
}

const holes = (s: string) => (s.match(/\{\d+\}/g) ?? []).sort().join()
/** Names that are the same in every language. */
const SAME = new Set(['A2A.FUN', 'ID', 'A2A Companion', 'Claude Code', 'Codex', 'OK', 'SKILL.md', 'JSON', 'Email', 'E-mail', 'URL'])
/** Words that a language truly writes as English does. Without this a translator has to write around the plain word. */
export const ALIKE: Partial<Record<Tag, readonly string[]>> = {
  es: ['No', 'Normal', 'Total'], pt: ['Normal', 'Status', 'Total'], it: ['Budget', 'Client', 'Feedback', 'Input', 'No', 'Output'],
  fr: ['Action', 'Budget', 'Client', 'Conclusion', 'Condition', 'Date', 'Exception', 'Exceptions', 'Option', 'Options', 'Question', 'Source', 'Suggestions', 'Total', 'Type', 'Version', 'Versions'],
  de: ['Budget', 'Client', 'Feedback', 'Name', 'Normal', 'Option', 'Problem', 'Skill', 'Status', 'Version'], pl: ['Model', 'Problem', 'Status'], tr: ['Normal'],
  id: ['Input', 'Model', 'Normal', 'Output', 'Skill', 'Status', 'Total'], ms: ['Idea', 'Input', 'Model', 'Normal', 'Output', 'Status', 'Unit'],
}
/** Tells what is wrong with the entries that a file has. What it lacks is `missing`. */
export function check(tag: Tag, file: Record<string, Entry>): { wrong: string[]; missing: string[] } {
  const { needs } = texts(), wrong: string[] = [], categories = new Intl.PluralRules(tag).resolvedOptions().pluralCategories
  const forms = (e: Entry): string[] => (typeof e === 'string' ? [e] : Object.values(e)), say = (key: string, what: string) => wrong.push(`${tag}: ${what}: ${key}`)
  for (const [key, entry] of Object.entries(file)) {
    const n = needs.get(key); if (!n) { say(key, 'no page shows this any more'); continue }
    if (n.counts ? typeof entry === 'string' || Object.keys(entry).sort().join() !== [...categories].sort().join() : typeof entry !== 'string') say(key, n.counts ? `needs the forms ${categories.join(', ')}` : 'needs one text')
    for (const [form, text] of Object.entries(typeof entry === 'string' ? { other: entry } : entry)) {
      // "One question" may do without the number, but only where the form is used for one number alone.
      const alone = n.counts && [...Array(200).keys()].filter((i) => new Intl.PluralRules(tag).select(i) === form).length === 1
      if (holes(text) !== holes(key) && !(alone && holes(text) === holes(key.replace('{1}', '')))) say(key, `other holes in "${text}"`)
      if (/[<>]|&#?\w+;/.test(text)) say(key, `markup in "${text}"`)
      if (/(?![\u200c-\u200f])[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/u.test(text)) say(key, `an invisible character in "${text}"`)
      if (!text.trim() || text !== text.normalize('NFC')) say(key, 'empty, or not in the usual form (NFC)')
      if (HAN.test(text) && tag !== 'ja') say(key, `Chinese in "${text}"`)
      // The first strong letter decides which way a line runs.
      if ((tag === 'ar' || tag === 'ur') && /^[^\p{L}\u200e\u200f]*(?![\p{scx=Arab}])\p{L}/u.test(text.replace(/\{\d+\}/g, ''))) say(key, `begins with another script, so put U+200F in front of "${text}"`)
      for (const [, name] of key.matchAll(/“([^”{}]+)”/g)) { const own = file[name!]; if (own !== undefined && needs.has(name!) && !text.includes(forms(own)[0]!)) say(key, `the button is called "${forms(own)[0]}", not so in "${text}"`) }
    }
    if (entry === key && /\p{L}{2}/u.test(key.replace(/\{\d+\}|UTC\+8/g, '')) && !SAME.has(key) && !ALIKE[tag]?.includes(key)) say(key, 'not translated')
  }
  return { wrong, missing: [...needs.keys()].filter((k) => file[k] === undefined) }
}
/** Changes with every text that somebody agrees to, so that a changed one is checked again. */
export const digest = (file: Record<string, Entry>): string => createHash('sha256').update(JSON.stringify([...texts().needs].filter(([, n]) => n.agree).map(([k]) => [k, file[k] ?? null]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)))).digest('hex')
const CHECKED = (tag: Tag) => `${ROOT}apps/service/texts/checked/${tag}.json`
export const wasChecked = (tag: Tag, file: Record<string, Entry>): boolean => existsSync(CHECKED(tag)) && (JSON.parse(readFileSync(CHECKED(tag), 'utf8')) as { digest?: string }).digest === digest(file)
export const catalogueFile = (tag: Tag): Record<string, Entry> => JSON.parse(readFileSync(`${ROOT}apps/service/texts/${tag}.json`, 'utf8')) as Record<string, Entry>

if (import.meta.main) {
  const [tag, done] = process.argv.slice(2)
  if (!tag) console.log(JSON.stringify([...texts().needs].map(([en, n]) => ({ en, ...n })), null, 1))
  else {
    if (!isTag(tag) || !catalogues.has(tag)) throw new Error(`no catalogue for ${tag}`)
    const file = catalogueFile(tag), { wrong, missing } = check(tag, file)
    if (done === 'checked' && !wrong.length && !missing.length) { mkdirSync(dirname(CHECKED(tag)), { recursive: true }); writeFileSync(CHECKED(tag), `${JSON.stringify({ digest: digest(file) })}\n`) }
    console.log([...wrong, ...missing.map((k) => `${tag}: missing: ${k}`), `${wrong.length} wrong, ${missing.length} missing, agreement texts ${wasChecked(tag, file) ? 'checked' : 'not checked'}, ${offered.has(tag) ? 'offered' : 'not offered'}`].join('\n'))
    if (wrong.length || missing.length) process.exitCode = 1
  }
}
