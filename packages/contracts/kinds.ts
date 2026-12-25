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
import { scan, substantive } from './content-checks.mjs'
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
const list = (items: object, minItems = 1) => ({ type: 'array', items, minItems, maxItems: 50, uniqueItems: true })
const obj = (properties: Obj, required: string[] = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false })

const DETAILS: Record<Kind, ReturnType<typeof obj>> = {
  knowledge: obj({ statement: text, source_digest: { type: 'string', pattern: '^[0-9a-f]{64}$' }, valid_until: instant }, ['statement', 'source_digest']),
  skill: obj({ capability_ref: short, template_rev: short, input_schema: { type: 'object' }, output_schema: { type: 'object' } }, ['template_rev', 'input_schema', 'output_schema']),
  workflow: obj({
    ordered_steps: list(obj({ id: short, action: text, confirm: text, by: short }, ['id', 'action'])),   // `confirm`: what a person (`by`) must check before this step
    required_checks: list(short),                                                                       // ids of the steps that may not start without it
    resume_point: short }),
  judgment: obj({ rubric_rev: short, reasons: list(text), pass_ref: short, fail_ref: short }),
  success: obj({ environment_ref: short, result_ref: short, limits: list(text) }),
  failure: obj({ reproducer_ref: short, expected: text, observed: text, severity: { enum: ['normal', 'critical'] }, regression_ref: short }, ['expected', 'observed', 'severity']),
  decision: obj({ options: list(text, 2), assumptions: list(text), owner: short, review_trigger: { ...obj({ at: instant, when: text }, []), minProperties: 1 } }),
  outcome: obj({ batch_ref: short, definition_rev: short, method_ref: short, window: obj({ from: instant, to: instant }), unit: short,
    accepted_count: { type: 'integer', minimum: 0 }, total_count: { type: 'integer', minimum: 0 } }, ['batch_ref', 'definition_rev', 'method_ref', 'window', 'unit']),
  resource: obj({ rights_ref: short, allowed_uses: list(short), custodian: short, valid_until: instant }),
  learning: obj({ issue_ref: short, baseline_ref: short, proposal_ref: short, evidence_refs: list(short, 0), rollback_ref: short, claim: { enum: ['proposed', 'improved'] } }, ['issue_ref', 'baseline_ref', 'proposal_ref', 'evidence_refs', 'rollback_ref']),
}
const payloadSchema = (k: Kind): ReturnType<typeof obj> => (assetSchema.oneOf.find((b) => b.properties.kind.const === k)!.properties.payload) as unknown as ReturnType<typeof obj>
const compiled = Object.fromEntries(KINDS.map((k) => [k, { payload: ajv.compile(payloadSchema(k)), details: ajv.compile(DETAILS[k]) }])) as Record<Kind, { payload: ValidateFunction; details: ValidateFunction }>

/** Field names for one kind, so an agent can fill in what is missing. */
export const fieldGuide = (k: Kind) => ({
  payload: Object.keys(payloadSchema(k).properties),
  details: Object.fromEntries(Object.entries(DETAILS[k].properties).map(([n, s]) => [n, { required: DETAILS[k].required.includes(n), schema: s }])),
})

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

const pick = (body: Obj, field: string): any => field.split('.').reduce((o: any, k) => o?.[k], body)
const FLOATING = /(?:^|[@:/\s])(?:latest|main|master|head|current|newest|next|最新|当前)$|[*^~<>]|\s/i
const isFloating = (v: string): boolean => FLOATING.test(v) || (v.includes('@') && !parseRef(v))
const time = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN)
const same = (a: unknown, b: unknown): boolean => typeof a === 'string' && typeof b === 'string' && a.trim() === b.trim()
const repeats = (xs: unknown[]): boolean => new Set(xs.map((x) => (typeof x === 'string' ? x.trim() : x))).size < xs.length

export const versionRefs = (kind: Kind, payload: Obj, details: Obj): { field: string; ref: string }[] =>
  (VERSION_REFS[kind] ?? []).flatMap((field) => { const ref = pick({ payload, details }, field); return typeof ref === 'string' && parseRef(ref) ? [{ field, ref }] : [] })

/** Kept, but only as "to be confirmed": nobody can reproduce it from what was supplied. */
export const lacksReproducer = (kind: Kind, details: Obj): boolean => kind === 'failure' && !details['reproducer_ref']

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

export function validateDraft(kind: Kind, payload: Obj, details: Obj = {}): Problem[] {
  const p = schemaProblems('payload', compiled[kind].payload, payload), d = schemaProblems('details', compiled[kind].details, details)
  const wrongShape = (ps: Problem[]) => (ps.some((x) => x.rule === 'unknown_field') ? ps.filter((x) => x.rule === 'unknown_field' || x.rule === 'required') : [])
  return unique([...wrongShape(p), ...wrongShape(d), ...unsafe({ payload, details })])
}

export function validateCandidate(kind: Kind, payload: Obj, details: Obj = {}, applicability?: Applicability): Problem[] {
  const body = { payload, details }, out: Problem[] = []
  const bad = (field: string, rule: string, when = true) => { if (when) out.push({ field, rule }) }
  out.push(...schemaProblems('payload', compiled[kind].payload, payload), ...schemaProblems('details', compiled[kind].details, details), ...unsafe(body))
  for (const part of ['payload', 'details'] as const) for (const [k, v] of Object.entries(body[part])) if (!FREE_FORM.has(`${part}.${k}`)) bad(`${part}.${k}`, 'placeholder', !substantive(v))
  for (const f of VERSION_REFS[kind] ?? []) { const v = pick(body, f); bad(f, 'fixed_version_required', typeof v === 'string' && !parseRef(v)) }
  for (const f of RECORD_REFS[kind] ?? []) { const v = pick(body, f); bad(f, 'fixed_version_required', typeof v === 'string' && isFloating(v)) }
  if (applicability) {
    for (const k of ['task_kinds', 'languages', 'markets'] as const) bad(`applicability.${k}`, 'required', !applicability[k]?.length || !substantive(applicability[k]))
    if (kind === 'success') for (const k of ['languages', 'markets'] as const) bad(`applicability.${k}`, 'scope_overclaimed', !!applicability[k]?.some((x) => /^(\*|all|any|global|全部|所有|全球)$/i.test(x.trim())))
  }
  RULES[kind](payload, details, bad)
  return unique(out)
}

type Bad = (field: string, rule: string, when?: boolean) => void
const zoned = ajv.compile(instant)
const checkInstant = (bad: Bad, field: string, v: unknown) => bad(field, 'time_zone_required', typeof v === 'string' && !zoned(v))
/** "9" or "4/5 分": a score where a reason belongs. */
export const scoreOnly = (s: string): boolean => /^[\d\s.,/%分星级:：+-]+$/.test(s)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [])

const RULES: Record<Kind, (p: Obj, d: Obj, bad: Bad) => void> = {
  knowledge(p, d, bad) {
    checkInstant(bad, 'payload.valid_from', p['valid_from'])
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
export const hasContact = (v: unknown): boolean => typeof v === 'string' && /[\w.+-]+@[\w-]+\.[a-z]{2,}|(?<!\d)1[3-9]\d{9}(?!\d)/i.test(v)
function validSchema(s: Obj): boolean { try { return ajv.validateSchema(s) === true } catch { return false } }
