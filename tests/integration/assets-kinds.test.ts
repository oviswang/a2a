import test from 'node:test'
import assert from 'node:assert/strict'
import { KINDS, lacksReproducer, validateCandidate, validateDraft, type Kind } from '#contracts/kinds.ts'
import { applicability, complete } from './assets-fixtures.ts'

const check = (kind: Kind, change: (c: { payload: any; details: any }) => void, a: object = applicability) => { const c = structuredClone(complete[kind]); change(c); return validateCandidate(kind, c.payload, c.details, a).map((p) => `${p.field} ${p.rule}`) }
const has = (got: string[], want: string) => assert(got.includes(want), `expected "${want}" in ${JSON.stringify(got)}`)

test('the complete example of every kind passes', () => {
  for (const k of KINDS) assert.deepEqual(validateCandidate(k, complete[k].payload, complete[k].details, applicability), [], k)
})

test('each kind refuses its own minimum failures', () => {
  has(check('knowledge', (c) => { c.details.valid_until = '2026-01-01T00:00:00Z' }), 'details.valid_until time_order')
  has(check('knowledge', (c) => { c.payload.valid_from = '2026-12-10' }), 'payload.valid_from time_zone_required')
  has(check('knowledge', (c) => { c.details.statement = '待补' }), 'details.statement placeholder')
  has(check('skill', (c) => { c.details.capability_ref = 'subtitle@latest' }), 'details.capability_ref fixed_version_required')
  has(check('skill', (c) => { c.details.template_rev = 'latest' }), 'details.template_rev fixed_version_required')
  has(check('skill', (c) => { c.details.output_schema = {} }), 'details.output_schema not_reproducible')
  has(check('skill', (c) => { delete c.details.input_schema }), 'details.input_schema required')
  has(check('workflow', (c) => { c.details.ordered_steps.push({ id: 'master', action: '再核对' }) }), 'details.ordered_steps duplicate_step')
  has(check('workflow', (c) => { c.details.ordered_steps[0] = { id: 'master', action: '核对母版', confirm: '母版编号', by: '制片' } }), 'details.required_checks human_check_skipped')
  has(check('workflow', (c) => { c.details.required_checks = ['master'] }), 'details.ordered_steps confirm_and_by_required')
  has(check('workflow', (c) => { c.payload.recovery = '无' }), 'payload.recovery placeholder')
  has(check('workflow', (c) => { c.details.resume_point = 'nowhere' }), 'details.resume_point unknown_step')
  has(check('judgment', (c) => { c.details.fail_ref = c.details.pass_ref }), 'details.fail_ref same_as_pass')
  has(check('judgment', (c) => { c.details.reasons = ['8.5 分'] }), 'details.reasons score_without_reason')
  has(check('success', (c) => { delete c.details.result_ref }), 'details.result_ref required')
  has(check('success', () => {}, { ...applicability, markets: ['全球'] }), 'applicability.markets scope_overclaimed')
  has(check('failure', (c) => { c.payload.observed = c.payload.expected }), 'payload.observed same_as_expected')
  has(check('decision', (c) => { c.details.options = ['保留人工终审'] }), 'details.options minItems')
  has(check('decision', (c) => { c.details.review_trigger = {} }), 'details.review_trigger minProperties')
  has(check('decision', (c) => { c.payload.alternative = c.payload.choice }), 'payload.alternative no_alternative')
  has(check('outcome', (c) => { c.details.accepted_count = 5; c.details.total_count = 4 }), 'details.accepted_count exceeds_total')
  has(check('outcome', (c) => { c.details.batch_ref = 'ledger/other' }), 'details.batch_ref source_mismatch')
  has(check('resource', (c) => { c.payload.resource_ref = 'https://files.example/a?token=1' }), 'payload.resource_ref link_with_credentials')
  has(check('resource', (c) => { c.payload.resource_ref = 'zhang@example.com' }), 'payload.resource_ref personal_contact')
  has(check('resource', (c) => { c.details.valid_until = '2028-01-01T00:00:00Z' }), 'details.valid_until beyond_resource')
  has(check('learning', (c) => { c.payload.verification = '误报已改善' }), 'details.evidence_refs claim_without_evidence')
  has(check('learning', (c) => { delete c.details.rollback_ref }), 'details.rollback_ref required')
  has(check('learning', (c) => { c.details.rollback_ref = 'skill@2' }), 'details.rollback_ref mismatch')
})

test('a failure nobody can reproduce is allowed but marked as unverified', () => {
  const { reproducer_ref: _, ...details } = complete.failure.details
  assert.deepEqual(validateCandidate('failure', complete.failure.payload, details, applicability), [])
  assert.equal(lacksReproducer('failure', details), true)
  assert.equal(lacksReproducer('failure', complete.failure.details), false)
})

test('problems never repeat what was written, including unknown field names', () => {
  const secret = 'sk-abcdefghijklmnop1234'
  const out = JSON.stringify([validateDraft('skill', { ...complete.skill.payload, steps: secret, [secret]: 'x' }), validateCandidate('skill', { ...complete.skill.payload, [`note ${secret}`]: secret }, { [secret]: { [secret]: secret } })])
  assert(out.includes('api_token')); assert(!out.includes(secret))
})
