/**
 * What each of the ten kinds must contain. The minimal payload is the read-only contract in
 * reference/contracts/asset.schema.json; `details` holds the V9.1 additions. Two levels:
 *   validateDraft      may be stored as a proposal: right field names, nothing dangerous. Gaps are fine.
 *   validateCandidate  may be accepted: complete, specific, fixed references, consistent.
 * Problems name a field and a rule, never the rejected value.
 */
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import assetSchema from '../../reference/contracts/asset.schema.json' with { type: 'json' }
import { grantsTools, scan, substantive, tidy } from './content-checks.mjs'
import { tooLong } from '#core/bounds.ts'
import { parseRef } from '#core/util.ts'

export const KINDS = ['knowledge', 'skill', 'workflow', 'judgment', 'success', 'failure', 'decision', 'outcome', 'resource', 'learning'] as const
export type Kind = (typeof KINDS)[number]
export interface Problem { field: string; rule: string }
export interface Applicability { task_kinds?: string[]; languages?: string[]; markets?: string[] }
type Obj = Record<string, any>

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true })
;(addFormats as unknown as (a: Ajv2020) => void)(ajv)

const text = { type: 'string', minLength: 1, maxLength: 8000 }
const short = { type: 'string', minLength: 1, maxLength: 200 }
const instant = { type: 'string', format: 'date-time' }     // RFC 3339, so a time zone is mandatory
const says = (schema: object, description: string) => ({ ...schema, description })
const list = (items: object, minItems = 1) => ({ type: 'array', items, minItems, maxItems: 50, uniqueItems: true })
const obj = (properties: Obj, required: string[] = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false })

/** A fact that rests on nothing but the word of the person who shared it. Said so wherever it is shown. */
export const OWN_WORD = 'own_word'
/** `document` of a fact: what stands in it is a whole table or a long text, which only keep_document writes. */
const DETAILS: Record<Kind, ReturnType<typeof obj>> = {
  knowledge: obj({ statement: says(text, 'The fact itself. How something is to be done is no fact but a skill, even in one sentence.'), source_digest: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'SHA-256 of the source, 64 small hex digits. Make it from the source itself; nobody checks it, and the page says so. Only for a document or file that you have: never ask the person for it, and never make one up. Left out, it is written down that the person themselves confirmed the fact.' },
    source_basis: { const: OWN_WORD, description: 'Filled in here when there is no source_digest: the person said so themselves, and there is no outside evidence.' }, valid_until: instant, document: obj({ form: { enum: ['table', 'text'] } }) }, ['statement']),
  skill: obj({ goal: says(text, 'What the person wants to have at the end.'), capability_ref: says(short, 'Only if it belongs to a capability here: one fixed version of that.'), template_rev: says(short, 'Leave it out for something new: it is filled in.'), input_schema: { type: 'object', description: 'JSON Schema of what goes in: {"type":"string"} for plain text or a file.' }, output_schema: { type: 'object', description: 'JSON Schema of what comes out, the same way.' } }, ['template_rev', 'input_schema', 'output_schema']),
  workflow: obj({
    ordered_steps: list(obj({ id: short, action: text, confirm: text, by: short, reveal_after: says(short, 'Id of an earlier required check. Until that check is recorded for a use, members read only that this step comes later; maintainers and reviewers always see it. The other fields, such as the sequence, are shown in full, so do not repeat it there.') }, ['id', 'action'])),   // `confirm`: what a person (`by`) must check before this step
    required_checks: list(short),                                                                       // ids of the steps that may not start without it
    resume_point: short,
    exceptions: list(obj({ when: text, action: text, by: short, resume_at: short, source_ref: says(short, 'The approved record this exception was taken from.') })) }, ['ordered_steps', 'required_checks', 'resume_point']),
  judgment: obj({ rubric_rev: short, reasons: list(text), pass_ref: short, fail_ref: short, open_questions: says(list(text), 'What this judgment leaves undecided.') }, ['rubric_rev', 'reasons', 'pass_ref', 'fail_ref']),
  success: obj({ environment_ref: short, result_ref: says(short, 'The independent human review of this method in this environment, or the receipt of an accepted delivery that this method was reported used for in this environment. Anything else stays unverified.'), limits: list(text) }),
  failure: obj({ reproducer_ref: says(short, 'A fixed version, review, feedback:<id>, issue, learning event or evaluation run that shows it. Anything else stays unverified.'), expected: text, observed: text, severity: { enum: ['normal', 'critical'] }, regression_ref: short }, ['expected', 'observed', 'severity']),
  decision: obj({ options: list(text, 2), rationale: text, evidence_refs: says(list(short, 0), 'Fixed versions or reviews it rests on. An empty list says that there are none.'), rejected: says(list(obj({ option: text, why: text })), 'Options that were not chosen, worded as in options, and why.'), assumptions: list(text), owner: short,
    review_trigger: { ...obj({ at: instant, when: text }, []), minProperties: 1 } }, ['options', 'rationale', 'evidence_refs', 'assumptions', 'owner', 'review_trigger']),
  outcome: obj({ batch_ref: short, definition_rev: short, method_ref: short, window: obj({ from: instant, to: instant }), unit: short,
    accepted_count: { type: 'integer', minimum: 0 }, total_count: { type: 'integer', minimum: 0 } }, ['batch_ref', 'definition_rev', 'method_ref', 'window', 'unit']),
  resource: obj({ rights_ref: short, allowed_uses: list(short), custodian: short, valid_until: instant }),
  learning: obj({ issue_ref: short, baseline_ref: short, proposal_ref: short, evidence_refs: list(short, 0), rollback_ref: short, claim: { enum: ['proposed', 'improved'] } }, ['issue_ref', 'baseline_ref', 'proposal_ref', 'evidence_refs', 'rollback_ref']),
}
/** Every kind: by which colleagues would look for it. Says nothing about where it holds. The person confirms what they see, so nothing in it may be invisible or turn the order of the letters; the joiners that some scripts need are allowed. */
const SEARCH_WORDS = says({ type: 'array', items: { type: 'string', minLength: 1, maxLength: 60, pattern: '^(?=.*[^\\s\\u200C\\u200D])[^\\p{Cc}\\p{Cs}\\p{Co}\\p{Zl}\\p{Zp}\\u00AD\\u115F\\u1160\\u200B\\u200E\\u200F\\u202A-\\u202E\\u2060-\\u206F\\u2800\\u3164\\uFEFF\\uFFA0\\u{E0000}-\\u{E0FFF}]+$' }, minItems: 1, maxItems: 12, uniqueItems: true }, 'Up to 12 short words or phrases by which colleagues would look for this: other names for the same work or problem, in every language used in the organization. Only what this very method is for, in general words, no names of people or customers.')
for (const d of Object.values(DETAILS)) (d.properties as Obj)['search_words'] = SEARCH_WORDS
const payloadSchema = (k: Kind): ReturnType<typeof obj> => (assetSchema.oneOf.find((b) => b.properties.kind.const === k)!.properties.payload) as unknown as ReturnType<typeof obj>
const compiled = Object.fromEntries(KINDS.map((k) => [k, { payload: ajv.compile(payloadSchema(k)), details: ajv.compile(DETAILS[k]) }])) as Record<Kind, { payload: ValidateFunction; details: ValidateFunction }>

/** What belongs into each field of the payload. All of them are texts. */
const MEANS: Record<Kind, Record<string, string>> = {
  knowledge: { source: 'What it rests on: a document with its version, or a fixed version here.', valid_from: 'Since when it holds, with a time zone.', scope: 'What it holds for, and what not.' },
  skill: { inputs: 'What one starts with.', steps: 'What to do, in order, with its limits and exceptions, and how often it was tried.', outputs: 'What one has at the end.' },
  workflow: { sequence: 'The order of the steps, in words.', human_gate: 'What a person has to check before it goes on, and who.', recovery: 'What to go back to when something is wrong.' },
  judgment: { rubric: 'The rule to judge by.', pass_example: 'Something that passes.', fail_example: 'Something that does not pass.' },
  success: { context: 'The one case in which it worked.', method_ref: 'The method that was used, a fixed version here.', evidence: 'What shows that it worked.' },
  failure: { repro: 'How to make it happen again.', expected: 'What should have happened.', observed: 'What happened instead.' },
  decision: { choice: 'What was decided.', alternative: 'What was not chosen.', revisit: 'When to look at it again.' },
  outcome: { batch: 'The id of the batch.', metric: 'What was measured.', source: 'Where the numbers come from.' },
  resource: { resource_ref: 'Which resource, without a key or a person in it.', allowed_use: 'What it may be used for.', expires_at: 'Until when, with a time zone.' },
  learning: { problem_ref: 'The failure or issue it is about, a fixed version.', verification: 'How it was or will be checked.', rollback_ref: 'The version to go back to.' },
}
/** One complete share of each kind, made up. Versions it names have to be real ones. */
const HOLDS = { task_kinds: ['paper_scanning'], languages: ['*'], markets: ['*'] }, WHEN = '2026-12-01T08:00:00+08:00', PLAIN_TEXT = { type: 'string' }
const WRITTEN: Record<Kind, { title: string; payload: Obj; details: Obj; applicability?: Applicability }> = {
  knowledge: { title: 'Thickest paper the scanner takes', payload: { source: 'Scanner manual, edition 3', valid_from: WHEN, scope: 'The scanner in the office only' }, details: { statement: 'It takes paper of up to 120 g.', source_digest: '0123456789abcdef'.repeat(4) } },
  skill: { title: 'Scanning thick paper without a jam', payload: { inputs: 'Thick paper and the scanner', steps: '1. Warm the roller with an empty run.\n2. Feed the sheets one by one.\nNot for torn paper. Tried twice.', outputs: 'One file with all pages' }, details: { goal: 'No sheet gets stuck', input_schema: PLAIN_TEXT, output_schema: PLAIN_TEXT, template_rev: '1', search_words: ['paper jam', 'scanner stuck'] } },
  workflow: { title: 'Scanning a contract', payload: { sequence: 'Scan, check, file', human_gate: 'Somebody of the office checks that every page is readable', recovery: 'Scan the missing pages again' }, details: { ordered_steps: [{ id: 'scan', action: 'Scan all pages' }, { id: 'file', action: 'File the scan', confirm: 'Every page is readable', by: 'office' }], required_checks: ['file'], resume_point: 'scan' } },
  judgment: { title: 'When a scan is good enough', payload: { rubric: 'The smallest print can be read', pass_example: 'The footnotes are clear', fail_example: 'The footnotes are blurred' }, details: { rubric_rev: 'v1', reasons: ['Contracts are read by their footnotes'], pass_ref: 'success@1', fail_ref: 'failure@1' } },
  success: { title: 'Forty contracts scanned in one go', payload: { context: 'Forty contracts on thick paper', method_ref: 'skill@1', evidence: 'All pages were accepted' }, details: { environment_ref: 'env-1', result_ref: 'review-1', limits: ['Only with this scanner'] }, applicability: { ...HOLDS, languages: ['en'], markets: ['sg'] } },
  failure: { title: 'The scanner skips the last page', payload: { repro: 'Scan eleven sheets at once', expected: 'Eleven pages', observed: 'Ten pages' }, details: { expected: 'Eleven pages', observed: 'Ten pages', severity: 'normal' } },
  decision: { title: 'Scan by hand', payload: { choice: 'Feed by hand', alternative: 'Buy a feeder', revisit: 'When there are more than 100 sheets a week' }, details: { options: ['Feed by hand', 'Buy a feeder'], rationale: 'There are too few sheets', evidence_refs: [], assumptions: ['About 20 sheets a week'], owner: 'office', review_trigger: { when: 'More than 100 sheets a week' } } },
  outcome: { title: 'Scans accepted in one week', payload: { batch: 'week-49', metric: 'accepted_scans', source: 'ledger' }, details: { batch_ref: 'ledger/week-49', definition_rev: 'v1', method_ref: 'skill@1', window: { from: WHEN, to: '2026-12-08T08:00:00+08:00' }, unit: 'pages' } },
  resource: { title: 'Sample pages', payload: { resource_ref: 'sample-pages-1', allowed_use: 'Trying the scanner', expires_at: '2027-12-01T08:00:00+08:00' }, details: { rights_ref: 'office-rights-1', allowed_uses: ['internal_review'], custodian: 'office', valid_until: '2027-11-01T08:00:00+08:00' } },
  learning: { title: 'Fewer jams with thick paper', payload: { problem_ref: 'failure@1', verification: 'Twenty sheets will be scanned', rollback_ref: 'skill@1' }, details: { issue_ref: 'failure@1', baseline_ref: 'skill@1', proposal_ref: 'skill@2', evidence_refs: [], rollback_ref: 'skill@1' } },
}
export const example = (k: Kind) => ({ audience: 'org' as const, applicability: HOLDS, ...WRITTEN[k] })

/** What one share of this kind consists of, so that an agent writes all of it at once. */
export const fieldGuide = (k: Kind) => ({
  payload: MEANS[k],
  details: Object.fromEntries(Object.entries(DETAILS[k].properties).filter(([n]) => n !== 'document').map(([n, s]) => [n, { required: DETAILS[k].required.includes(n), schema: n === 'search_words' ? { ...s, items: PLAIN_TEXT } : s }])),
  applicability: { task_kinds: 'Short codes such as subtitle_check for the kind of work: the one in use here if there is one.',
    languages: `Codes such as zh or en: the language of the work this comes from${k === 'success' ? '' : ', or "*" if the language makes no difference'}. Do not ask.`, markets: `Codes such as sg: the market that work was for${k === 'success' ? '' : ', or "*" if the market makes no difference'}. Do not ask.` },
})

/**
 * The same content in the form its fields have, where that loses nothing: a list where one text belongs is written line by line, one text where a list
 * of texts belongs becomes a list of one, and a field that only the other part has goes there. Marks without width that nobody sees or means go away.
 * Anything else stays as it is, to be refused by its name.
 */
export function settle(kind: Kind, payload: Obj, details: Obj): { payload: Obj; details: Obj } {
  const given = tidy({ payload, details }), known = { payload: payloadSchema(kind).properties, details: DETAILS[kind].properties } as Record<keyof typeof given, Obj>, out: Record<keyof typeof given, [string, unknown][]> = { payload: [], details: [] }
  const form = (k: string, s: Obj | undefined, v: unknown): unknown => {
    if (s?.['type'] === 'array' && s['items']['type'] === 'string' && typeof v === 'string') return [v]
    if (s?.['type'] !== 'string') return v
    if (typeof v === 'number') return String(v)
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'string') || v.length > 1 && /_(?:ref|rev|at|from|until|digest)$/.test(k)) return v
    return v.join('\n')      // nothing of ours between the lines: a number in front would hide a chat from the check
  }
  for (const [part, other] of [['payload', 'details'], ['details', 'payload']] as const) for (const [k, v] of Object.entries(given[part])) {
    const at = !Object.hasOwn(known[part], k) && Object.hasOwn(known[other], k) && !Object.hasOwn(given[other], k) ? other : part
    out[at].push([k, form(k, Object.hasOwn(known[at], k) ? known[at][k] : undefined, v)])
  }
  const said = { payload: Object.fromEntries(out.payload), details: Object.fromEntries(out.details) as Obj }
  // Never both, and never claimed by whoever calls: evidence is there or it is not.
  if (kind === 'knowledge') { delete said.details['source_basis']; if (said.details['source_digest'] === undefined) said.details['source_basis'] = OWN_WORD }
  return said
}

/** Fields that must name one fixed version of an asset or capability in this org. */
const VERSION_REFS: Partial<Record<Kind, string[]>> = {
  skill: ['details.capability_ref'], judgment: ['details.pass_ref', 'details.fail_ref'], success: ['payload.method_ref'],
  outcome: ['details.method_ref'], learning: ['payload.rollback_ref', 'details.baseline_ref', 'details.rollback_ref'],
}
/** Fields that name some other record. They may not float either. */
const RECORD_REFS: Partial<Record<Kind, string[]>> = {
  skill: ['details.template_rev'], judgment: ['details.rubric_rev'], success: ['details.environment_ref', 'details.result_ref'],
  failure: ['details.reproducer_ref', 'details.regression_ref'], outcome: ['details.batch_ref', 'details.definition_rev'],
  resource: ['details.rights_ref'], learning: ['payload.problem_ref', 'details.issue_ref', 'details.proposal_ref'],
}
/** Legitimately empty or free-form; checked by their own rules instead of substantive(). */
const FREE_FORM = new Set(['details.input_schema', 'details.output_schema', 'details.evidence_refs'])

/** A success holds where it was seen. These name no language and no market. */
const OVERCLAIM = /^(?:\*|mul|(?:(?:all|any|every|multi(?:ple)?)[ _-]?(?:languages?|markets?|regions?|countries|lingual)?|global(?:ly)?|world[ _-]?wide|universal|everywhere|(?:全部|所有|任何|任意|各种?|多种?|全)(?:的)?(?:语言|语种|语|市场|地区|国家)?|不限(?:语言|语种|市场|地区|国家)?|全球(?:市场)?|全世界|通用))$/i
const pick = (body: Obj, field: string): any => field.split('.').reduce((o: any, k) => o?.[k], body)
const FLOATING = /(?:^|[@:/\s])(?:latest|main|master|head|current|newest|next|最新|当前)$|[*^~<>]|\s/i
const isFloating = (v: string): boolean => FLOATING.test(v) || (v.includes('@') && !parseRef(v))
const time = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN)
const same = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && a.trim() === b.trim()
const repeats = (xs: unknown[]): boolean => new Set(xs.map((x) => (typeof x === 'string' ? x.trim() : x))).size < xs.length

export const versionRefs = (kind: Kind, payload: Obj, details: Obj): { field: string; ref: string }[] =>
  (VERSION_REFS[kind] ?? []).flatMap((field) => { const ref = pick({ payload, details }, field); return typeof ref === 'string' && parseRef(ref) ? [{ field, ref }] : [] })

/** Fields that say what this content rests on. Someone has to look at it again once one of these is replaced. A rollback target or a capability that contains it is no basis. */
const RESTS_ON: Partial<Record<Kind, string[]>> = { knowledge: ['payload.source'], judgment: ['details.pass_ref', 'details.fail_ref'], success: ['payload.method_ref'], outcome: ['details.method_ref'], learning: ['details.baseline_ref'] }
export const restsOn = (kind: Kind, payload: Obj, details: Obj): string[] =>
  [...(RESTS_ON[kind] ?? []).map((f) => pick({ payload, details }, f)), ...(Array.isArray(details['evidence_refs']) ? details['evidence_refs'] : []), ...objects(details['exceptions']).map((e) => e['source_ref'])]
    .filter((v): v is string => typeof v === 'string' && !!parseRef(v))

/** Worth telling the person before they confirm. None of it stops a proposal. */
export const HINTS = ['goal_missing', 'basis_missing', 'tool_grant', 'not_a_code'] as const
/** Names of tasks, languages and markets that agents are told. Anything else may be a sentence that somebody wrote for other people's agents. */
export const CODE = /^[a-z0-9][a-z0-9_.-]{0,39}$/
export function hintsFor(kind: Kind, assetId: string, payload: Obj, details: Obj, sourceRef: string | null, applicability: Applicability = {}): (typeof HINTS)[number][] {
  const basis = parseRef(sourceRef ?? ''), texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : [])
  return [...(kind === 'skill' && !details['goal'] ? ['goal_missing' as const] : []), ...((kind === 'skill' || kind === 'workflow') && (!basis || basis.id === assetId) ? ['basis_missing' as const] : []),
    ...(texts([payload, details]).some(grantsTools) ? ['tool_grant' as const] : []),
    ...([applicability.task_kinds, applicability.languages, applicability.markets].some((names) => names?.some((n) => n !== '*' && !CODE.test(n.toLowerCase()))) ? ['not_a_code' as const] : [])]
}

/** Kept, but only as "to be confirmed": nobody can reproduce it from what was supplied. */
export const lacksReproducer = (kind: Kind, details: Obj): boolean => kind === 'failure' && !details['reproducer_ref']

/** Whether a list in it has more than `most` entries, or a `type`, which names a few of seven, more than a hundred. Validators compare the entries of a list with each other. */
const crowded = (v: unknown, most: number, name = ''): boolean => !!v && typeof v === 'object' && (Array.isArray(v) && v.length > (name === 'type' ? 100 : most) || Object.entries(v).some(([k, x]) => crowded(x, most, k)))
/** Lists far longer than allowed are told alone, before anything compares their entries. One that is a little too long is named with everything else that is wrong. */
const longLists = (kind: Kind, payload: Obj, details: Obj): Problem[] => (!crowded({ payload, details }, 200) ? [] :
  tooLong({ properties: { payload: payloadSchema(kind), details: DETAILS[kind] } }, { payload, details }).filter((l) => l.rule === 'maxItems').map((l) => ({ field: l.path.slice(1).replaceAll('/', '.'), rule: l.rule })))

function schemaProblems(part: 'payload' | 'details', v: ValidateFunction, value: unknown): Problem[] {
  if (v(value)) return []
  return v.errors!.map((e: ErrorObject) => {
    const at = [part, ...e.instancePath.split('/').slice(1)].join('.')
    // The name of an unknown field is itself caller text, so only its parent is reported.
    return e.keyword === 'required' ? { field: `${at}.${e.params['missingProperty']}`, rule: 'required' } : { field: at, rule: e.keyword === 'additionalProperties' ? 'unknown_field' : e.keyword }
  })
}
const unique = (ps: Problem[]): Problem[] => [...new Map(ps.map((p) => [`${p.field} ${p.rule}`, p])).values()]

/** Finds credentials, private paths, transcripts, scripts and binaries. Paths keep known field names only. */
export function unsafe(value: Obj, opts: { executable?: boolean } = {}): Problem[] {
  const known = new Set(['payload', 'details', 'title', 'applicability', 'task_kinds', 'languages', 'markets', 'source_ref', 'summary', 'reason', 'purpose', 'counterexample', 'expected_change', ...KINDS.flatMap((k) => [...Object.keys(payloadSchema(k).properties), ...Object.keys(DETAILS[k].properties)])])
  return unique(scan(value, opts).map(({ rule, path }) => {
    const parts = path.split('/').filter(Boolean), stop = parts.findIndex((p) => !known.has(p))
    return { field: (stop < 0 ? parts : parts.slice(0, stop)).join('.') || 'content', rule }
  }))
}

/** Fields by which the service tells an agent what to do. In a schema that a member wrote they could be taken for ours. */
const OURS = new Set(['attention', 'titles', 'how', 'next', 'confirm_url', 'approve_url', 'login_url'])
const NAMED = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const INNER = new Set(['items', 'prefixItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames', 'contains', 'not', 'if', 'then', 'else', 'allOf', 'anyOf', 'oneOf'])
/** Whether a schema holds one of them as a keyword, or anywhere a pair that looks like ours. What the data itself is called is free: those names stand under `properties`. */
function speaksForUs(v: unknown, as: 'schema' | 'names' | 'value' = 'schema'): boolean {
  if (Array.isArray(v)) return v.some((x) => speaksForUs(x, as))
  if (!v || typeof v !== 'object') return false
  return Object.entries(v).some(([k, x]) => as === 'schema' && OURS.has(k) || (k === 'attention' || k === 'titles') && !!x && typeof x === 'object' && Object.hasOwn(x, 'how')
    || speaksForUs(x, as === 'names' ? 'schema' : as === 'value' ? 'value' : NAMED.has(k) ? 'names' : INNER.has(k) ? 'schema' : 'value'))
}
const posing = (kind: Kind, details: Obj): Problem[] => (kind !== 'skill' ? [] : ['input_schema', 'output_schema'].filter((k) => speaksForUs(details[k])).map((k) => ({ field: `details.${k}`, rule: 'unknown_field' })))

export function validateDraft(kind: Kind, payload: Obj, details: Obj = {}): Problem[] {
  const long = longLists(kind, payload, details); if (long.length) return long
  const p = schemaProblems('payload', compiled[kind].payload, payload), d = schemaProblems('details', compiled[kind].details, details)
  const wrongShape = (ps: Problem[]) => (ps.some((x) => x.rule === 'unknown_field') ? ps.filter((x) => x.rule === 'unknown_field' || x.rule === 'required') : [])
  return unique([...wrongShape(p), ...wrongShape(d), ...posing(kind, details), ...unsafe({ payload, details })])
}

export function validateCandidate(kind: Kind, payload: Obj, details: Obj = {}, applicability?: Applicability): Problem[] {
  const long = longLists(kind, payload, details); if (long.length) return long
  const body = { payload, details }, out: Problem[] = []
  const bad = (field: string, rule: string, when = true) => { if (when) out.push({ field, rule }) }
  out.push(...schemaProblems('payload', compiled[kind].payload, payload), ...schemaProblems('details', compiled[kind].details, details), ...posing(kind, details), ...unsafe(body))
  for (const part of ['payload', 'details'] as const) for (const [k, v] of Object.entries(body[part])) if (!FREE_FORM.has(`${part}.${k}`)) bad(`${part}.${k}`, 'placeholder', !substantive(v))
  for (const f of VERSION_REFS[kind] ?? []) { const v = pick(body, f); bad(f, 'fixed_version_required', typeof v === 'string' && !parseRef(v)) }
  for (const f of RECORD_REFS[kind] ?? []) { const v = pick(body, f); bad(f, 'fixed_version_required', typeof v === 'string' && isFloating(v)) }
  if (applicability) {
    for (const k of ['task_kinds', 'languages', 'markets'] as const) bad(`applicability.${k}`, 'required', !applicability[k]?.length || !substantive(applicability[k]))
    if (kind === 'success') for (const k of ['languages', 'markets'] as const) bad(`applicability.${k}`, 'scope_overclaimed', !!applicability[k]?.some((x) => OVERCLAIM.test(x.trim())))
  }
  RULES[kind](payload, details, bad)
  return unique(out)
}

type Bad = (field: string, rule: string, when?: boolean) => void
const zoned = ajv.compile(instant)
const checkInstant = (bad: Bad, field: string, v: unknown) => bad(field, 'time_zone_required', typeof v === 'string' && !zoned(v))
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])
/** "9" or "4/5 分": a score where a reason belongs. */
export const scoreOnly = (s: string): boolean => /^[\d\s.,/%分星级:：+-]+$/.test(s)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])

const RULES: Record<Kind, (p: Obj, d: Obj, bad: Bad) => void> = {
  knowledge(p, d, bad) {
    checkInstant(bad, 'payload.valid_from', p['valid_from'])
    bad('details.source_digest', 'required', d['source_digest'] === undefined && d['source_basis'] === undefined)
    bad('details.valid_until', 'time_order', time(d['valid_until']) <= time(p['valid_from']))
  },
  skill(_p, d, bad) {
    for (const k of ['input_schema', 'output_schema']) {
      const s = d[k]
      if (!s || typeof s !== 'object') continue
      // Checked against the meta-schema only: compiling caller-supplied schemas would run their patterns.
      bad(`details.${k}`, 'not_reproducible', !(s.type || s.properties || s.enum || s.oneOf || s.anyOf) || !validSchema(s))
      bad(`details.${k}`, 'fixed_version_required', /"\$ref":"[^#]/.test(JSON.stringify(s)))
    }
  },
  workflow(p, d, bad) {
    const steps: Obj[] = Array.isArray(d['ordered_steps']) ? d['ordered_steps'] : [], checks = strings(d['required_checks'])
    const ids = new Set(steps.map((s) => s?.['id'])), gated = steps.filter((s) => s?.['confirm'] !== undefined || s?.['by'] !== undefined)
    bad('details.ordered_steps', 'duplicate_step', repeats(steps.map((s) => s?.['id'])) || repeats(steps.map((s) => s?.['action'])))
    bad('details.ordered_steps', 'confirm_and_by_required', gated.some((s) => !s['confirm'] || !s['by']) || checks.some((c) => ids.has(c) && !gated.some((s) => s['id'] === c)))
    bad('details.required_checks', 'human_check_skipped', gated.some((s) => !checks.includes(s['id'])))
    bad('details.required_checks', 'unknown_step', checks.some((c) => !ids.has(c)))
    bad('details.resume_point', 'unknown_step', typeof d['resume_point'] === 'string' && !ids.has(d['resume_point']))
    // Only a check that comes first can hold something back.
    bad('details.ordered_steps', 'reveal_order', steps.some((s, n) => s?.['reveal_after'] !== undefined && !(checks.includes(s['reveal_after']) && steps.slice(0, n).some((x) => x?.['id'] === s['reveal_after']))))
    bad('details.exceptions', 'unknown_step', objects(d['exceptions']).some((e) => typeof e['resume_at'] === 'string' && !ids.has(e['resume_at'])))
    bad('details.exceptions', 'fixed_version_required', objects(d['exceptions']).some((e) => typeof e['source_ref'] === 'string' && isFloating(e['source_ref'])))
    bad('payload.recovery', 'same_as_sequence', same(p['recovery'], p['sequence']))
  },
  judgment(p, d, bad) {
    bad('details.fail_ref', 'same_as_pass', same(d['pass_ref'], d['fail_ref']))
    bad('payload.fail_example', 'same_as_pass', same(p['pass_example'], p['fail_example']))
    bad('details.reasons', 'score_without_reason', strings(d['reasons']).some(scoreOnly))
  },
  success() {},
  failure(p, d, bad) {
    bad('payload.observed', 'same_as_expected', same(p['expected'], p['observed']))
    bad('details.observed', 'same_as_expected', same(d['expected'], d['observed']))
  },
  decision(p, d, bad) {
    bad('payload.alternative', 'no_alternative', same(p['choice'], p['alternative']))
    bad('details.options', 'no_alternative', repeats(strings(d['options'])))
    const rejected = objects(d['rejected']).map((x) => x['option'])
    bad('details.rejected', 'unknown_option', rejected.some((o) => !strings(d['options']).some((x) => same(x, o)) || same(o, p['choice'])) || repeats(rejected))
    bad('details.evidence_refs', 'fixed_version_required', strings(d['evidence_refs']).some(isFloating))
  },
  outcome(p, d, bad) {
    bad('details.batch_ref', 'source_mismatch', typeof d['batch_ref'] === 'string' && d['batch_ref'] !== `${p['source']}/${p['batch']}`)
    bad('details.window', 'time_order', time(d['window']?.to) <= time(d['window']?.from))
    bad('details.accepted_count', 'exceeds_total', d['accepted_count'] > d['total_count'])
    bad('details.total_count', 'required', d['accepted_count'] !== undefined && d['total_count'] === undefined)
  },
  resource(p, d, bad) {
    checkInstant(bad, 'payload.expires_at', p['expires_at'])
    bad('details.valid_until', 'beyond_resource', time(d['valid_until']) > time(p['expires_at']))
    bad('payload.resource_ref', 'link_with_credentials', /^https?:\/\/\S*\?/i.test(p['resource_ref'] ?? ''))
    for (const k of ['resource_ref', 'allowed_use']) bad(`payload.${k}`, 'personal_contact', hasContact(p[k]))
  },
  learning(p, d, bad) {
    const claims = d['claim'] === 'improved' || /已(?:经)?(?:改善|改进|提升|修复|解决)|(?:效果|质量)(?:更好|提升)|\b(?:improved|fixed|resolved)\b/i.test(p['verification'] ?? '')
    bad('details.evidence_refs', 'claim_without_evidence', claims && !strings(d['evidence_refs']).length)
    bad('details.evidence_refs', 'fixed_version_required', strings(d['evidence_refs']).some(isFloating))
    bad('details.rollback_ref', 'mismatch', typeof d['rollback_ref'] === 'string' && !same(p['rollback_ref'], d['rollback_ref']))
    bad('details.rollback_ref', 'same_as_proposal', same(d['rollback_ref'], d['proposal_ref']))
  },
}
/** One character before the @ and two after the dot are enough to know, so nothing here is read twice. */
export const hasContact = (v: unknown): boolean => typeof v === 'string' && /[\w.+-]@[\w-]+\.[a-z]{2}|(?<!\d)1[3-9]\d{9}(?!\d)/i.test(v)
/** Nothing in a schema of ours has more than a thousand entries. */
function validSchema(s: Obj): boolean { if (crowded(s, 1000)) return false; try { return ajv.validateSchema(s) === true } catch { return false } }

/** callable: everybody finds it with its inputs and outputs; the steps stay with those who maintain or review it. */
export type Audience = 'org' | 'restricted' | 'callable'
export const AUDIENCES: Record<Audience, string> = { org: '组织内全体成员', restricted: '仅限获准的人', callable: '全员可以找到，步骤只给维护人和审核人' }
