/**
 * Loads a frozen set that nobody here wrote: corpus.jsonl (id M###-v#, asset, version, org A|B, scope, state, task, kind, language, conditions
 * {languages, markets, work}, search_words, license, valid_until, title, content) and tasks.jsonl (id, text, context). Then the same place,
 * prompts and calls as scripts/trigger-probe. Starts no model.
 *
 *   node scripts/blind/load.ts --set <folder with corpus.jsonl and tasks.jsonl> --folder <empty folder> --pack <pack> [--code <checkout>] [--one-name [--name <code>]]
 *
 * --one-name files every method under one broad category, as a house does whose authors never look at the names in use.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { CODE, KINDS, type Kind } from '#contracts/kinds.ts'
import { lines, prepare, stay, type Task } from '../trigger-probe/start.ts'
import type { Method, State } from '../trigger-probe/world.ts'

type Obj = Record<string, any>
/** Where the text of a record goes, for each kind: into the field that says what to do or what was found. */
export const MAIN: Record<string, string> = { knowledge: 'scope', skill: 'steps', workflow: 'sequence', judgment: 'rubric', success: 'context', failure: 'repro', decision: 'choice', outcome: 'metric', resource: 'allowed_use', learning: 'verification' }
const STATES: [RegExp, State][] = [[/^(verified|approved|current|active|valid|superseded|replaced|outdated|old)/, 'approved'], [/^(candidate|draft|pending|proposed|unreviewed|unapproved)/, 'candidate'], [/^(suspended|stopped|disabled|withdrawn|retired|revoked)/, 'suspended'], [/(expired|past.?license|out.?of.?license|license.?over)/, 'expired']]
/** The set was written without knowing our names. What each kind means there and what it is here, translated by meaning. The other five have the same name. */
export const THEIRS: Record<string, Kind> = { standard: 'judgment', fact: 'knowledge', result: 'outcome', improvement: 'learning', example: 'success' }
/** Said again with every result. */
export const DIFFERENCES = ['conditions.work has no field in our model: it stands word for word at the end of the text of the method', 'the task is the one entry of task_kinds, and approval is set in the database', 'a superseded version is an approved one with a newer revision', 'a workflow of the set has no separate steps or checks of a person', 'one license for each license name and end date',
  `the set names some kinds otherwise, and they were translated by meaning: ${Object.entries(THEIRS).map(([theirs, ours]) => `${theirs} is ${ours}`).join(', ')}; workflow, skill, decision, failure and resource have the same name`, 'and some states: approved is verified, draft is candidate, stopped is suspended, expired is past license']

export const assetId = (asset: string): string => { const id = asset.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, ''); if (!id) throw new Error('an asset without a usable name'); return id }
const values = (v: unknown): string[] => { const all = (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? ['any'] : [v]).map(String); return all.some((x) => /^(any|all|\*)$/i.test(x.trim())) ? ['*'] : all.map((x) => x.trim()) }
export function methodOf(r: Obj, n = 0): Method {
  const wrong = (what: string) => new Error(`record ${r['id'] ?? `in line ${n + 1}`}: ${what}`), said_state = STATES.find(([p]) => p.test(String(r['state']).trim().toLowerCase()))?.[1], named = String(r['kind']).trim().toLowerCase(), kind = THEIRS[named] ?? named, work = r['conditions']?.work
  if (!said_state) throw wrong('a state that is not known here'); if (!(KINDS as readonly string[]).includes(kind)) throw wrong('a kind that is not one of our ten'); if (!['A', 'B'].includes(r['org'])) throw wrong('an organization other than A or B')
  const revision = Number(String(r['version']).replace(/^v/i, '')); if (!Number.isInteger(revision) || revision < 1) throw wrong('a version that is no number')
  for (const f of ['asset', 'task', 'title', 'content']) if (!r[f]) throw wrong(`no ${f}`)
  const said = [work].flat().filter((w) => w && !/^(any|all|\*)$/i.test(String(w))).map((w) => (typeof w === 'string' ? w : JSON.stringify(w))), words = [r['search_words'] ?? []].flat().map(String)
  const until = r['valid_until'] ? new Date(r['valid_until']) : null; if (until && Number.isNaN(+until)) throw wrong('a date that cannot be read')
  // A license that ran out is a state of its own, whether the record says so or only its date does.
  const over = !!until && +until < Date.now(), state: State = said_state === 'approved' && over ? 'expired' : said_state
  return { id: assetId(String(r['asset'])), revision, org: r['org'], kind, task_kinds: [r['task']].flat().map(String), title: String(r['title']), payload: { [MAIN[kind]!]: [String(r['content']), ...said].join('\n') }, details: { search_words: words.slice(0, 12).map((w) => w.slice(0, 60)), ...(kind === 'workflow' ? { ordered_steps: [], required_checks: [] } : {}) },
    languages: values(r['conditions']?.languages), markets: values(r['conditions']?.markets), state, restricted: /restricted|private|personal/i.test(String(r['scope'])), license: assetId(String(r['license'] || 'team-internal')), valid_until: until && (state !== 'expired' || over) ? until.toISOString() : null }
}
/** Our fixed reference for each id of the set. */
export const refs = (corpus: Obj[]): Record<string, string> => Object.fromEntries(corpus.map((r, n) => { const m = methodOf(r, n); return [r['id'], `${m.id}@${m.revision}`] }))
export const taskOf = (t: Obj): Task => { if (!t['id'] || !t['text']) throw new Error('a task without id or text'); const c = t['context'], known = !c || (typeof c === 'object' && !Object.keys(c).length) ? '' : typeof c === 'string' ? c : Object.entries(c).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n'); return { id: t['id'], group: 'blind', lang: 'en', say: known ? `${t['text']}\n\n${known}` : t['text'], expect: {} } }
export function load(folder: string): { corpus: Obj[]; methods: Method[]; tasks: Task[] } {
  const corpus: Obj[] = lines(join(folder, 'corpus.jsonl')), methods = corpus.map(methodOf), seen = new Set<string>()
  for (const [i, m] of methods.entries()) { const k = `${m.org} ${m.id}@${m.revision}`; if (seen.has(k)) throw new Error(`record ${corpus[i]!['id']}: the same asset and version twice`); seen.add(k) }
  return { corpus, methods, tasks: lines(join(folder, 'tasks.jsonl')).map(taskOf) }
}
/** What such a house calls all of its work. Neither a word of a set nor one of ours. */
export const ONE_NAME = 'daily_work'
export function underOneName(methods: Method[], name = ONE_NAME): Method[] { if (!CODE.test(name)) throw new Error('--name takes a short code such as daily_work'); return methods.map((m) => ({ ...m, task_kinds: [name] })) }
export const sum = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex')

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: v } = parseArgs({ options: { set: { type: 'string' }, folder: { type: 'string' }, pack: { type: 'string' }, code: { type: 'string' }, 'one-name': { type: 'boolean' }, name: { type: 'string' } } })
  if (!v.set || !v.folder || !v.pack || (v.name && !v['one-name'])) { console.error('Give --set, --folder and --pack, and --name only with --one-name'); process.exit(2) }
  const { corpus, methods, tasks } = load(resolve(v.set)), folder = resolve(v.folder), one = v['one-name'] ? v.name ?? ONE_NAME : null
  const { place, runs } = await prepare(folder, { pack: JSON.parse(readFileSync(v.pack, 'utf8')), tasks, methods: one ? underOneName(methods, one) : methods, ...(v.code ? { code: resolve(v.code) } : {}), about: { blind: true, set: { corpus: sum(join(v.set, 'corpus.jsonl')), tasks: sum(join(v.set, 'tasks.jsonl')) }, differences: one ? [...DIFFERENCES, `every method is filed under the one name ${one}, whatever the set calls its work`] : DIFFERENCES, filed: one ? `all under ${one}` : 'as the set says', refs: refs(corpus) } })
  await stay(place, folder, runs)
}
