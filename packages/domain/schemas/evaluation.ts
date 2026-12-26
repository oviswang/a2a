/** Results of ops/evaluation.ts. */
import type { Json } from '#core/util.ts'
import { REASON_TEXT } from '#domain/evaluation/assess.ts'
import { arr, bool, confirmable, count, describe, is, nullable, num, obj, oneOf, str, time, versionRef, type OpDoc, type Schema } from './types.ts'

const digest: Schema = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const confidence = oneOf('unknown', 'reported', 'verified')
const form = oneOf('full', 'compact', 'context_only')
const amount: Schema = { type: 'number', minimum: 0 }
const DISPOSITIONS = ['keep', 'simplify', 'rebuild', 'retire', 'quarantine', 'retest']
const comparison = oneOf('M1-M0', 'M2-M1', 'M3-M2', 'W1-W0', 'W2-W1')
const planStatus = describe(oneOf('registered', 'stopped', 'closed'), 'stopped: a limit is used up, so no new run can be reserved')
const remaining = obj({ calls: count, cost_minor: count, minutes: amount })
const why = oneOf('env_drift', 'answer_leak', 'injected_skill', 'input_mismatch', 'matched_run')

const finding = oneOf('better', 'worse', 'within_margin', 'inconclusive')
const estimate = { n: count, mean: nullable(num), low: nullable(num), high: nullable(num) }
const saving = obj({ ...estimate, direction: is('lower_is_better'), relative: describe(nullable(num), 'Change as a fraction of the baseline. Null without a baseline above zero.'), finding })
const delta = obj({
  comparison, paired_units: count, quality: obj({ ...estimate, direction: is('higher_is_better'), finding, noninferior: bool }), cost_minor: saving, minutes: saving,
  regressions: describe(arr(str), 'Tasks where the candidate did worse than the baseline or broke a hard rule'), reasons: arr(oneOf('incomplete', 'quality_missing', 'cost_unknown', 'too_few_units')),
})
const arm = obj({
  arm: str, units: count, planned_units: count, repeats: count, recorded_attempts: count, failed_attempts: count, no_result: count, hard_failures: count, passed_slots: count, missing_slots: count, contaminated_attempts: count,
  no_result_reasons: describe(obj({ timeout: count, refused: count, missing_credential: count, env_unknown: count, not_stated: count }), 'Adds up to no_result'),
  quality_mean: nullable(num), cost_minor: describe(nullable(count), 'Null while the cost of any attempt is unknown'), known_cost_minor: count, minutes: amount,
})
const environment = obj({
  env_id: str, arms: arr(arm), complete: bool, deltas: arr(delta),
  contaminated: arr(obj({ run_id: str, task: str, arm: str, repeat: count, attempt: count, reason: why, cost_minor: nullable(count), minutes: nullable(amount) }, { observed_fingerprint: nullable(str) })),
  provider: str, model: str, model_revision: nullable(str), client: str, client_version: nullable(str), confidence,
  verified: describe(nullable(obj({ by: nullable(str), at: str, evidence: obj({ method: str, evidence_ref: str }) })), 'Which maintainer verified this environment, when and by what evidence, as they stated it. Null if nobody did'),
})

const CAP = 'subtitle-check@2', FULL = 'subtitle-check.full@1', COMPACT = 'subtitle-check.compact@1', ENV = 'env_demo0001', PLAN = 'plan_demo0001', RUN = 'run_demo0001', CHECK = '人工复审反转镜头'
const sha = (c: string): string => c.repeat(64)
const LEFT = { calls: 19, cost_minor: 99_900, minutes: 590 }
const armOf = (name: string, quality: number, cost: number, minutes: number): Json => ({
  arm: name, units: 5, planned_units: 5, repeats: 1, recorded_attempts: 5, failed_attempts: 0, no_result: 0, hard_failures: 0, passed_slots: 5, missing_slots: 0, contaminated_attempts: 0,
  no_result_reasons: { timeout: 0, refused: 0, missing_credential: 0, env_unknown: 0, not_stated: 0 },
  quality_mean: quality, cost_minor: cost, known_cost_minor: cost, minutes,
})

export const evaluationSchemas: Record<string, OpDoc> = {
  report_model_version: {
    output: obj({ env_id: str, fingerprint: digest, confidence, missing: arr(oneOf('provider', 'model', 'client', 'model_revision', 'client_version', 'tools_digest', 'config_digest')), conclusions_transfer: is(false), message: str }),
    example: {
      input: { provider: 'demo-provider', model: 'demo-model', model_revision: '2026-12-01', client: 'demo-client', client_version: '2.1.0', tools_digest: 'tools-3f1a', config_digest: 'config-77c0', confidence: 'reported' },
      data: { env_id: ENV, fingerprint: sha('a'), confidence: 'reported', missing: [], conclusions_transfer: false, message: '环境已登记。其他环境的结论不会自动适用于这里。' },
    },
  },
  verify_environment: {
    output: confirmable(obj({ env_id: str, confidence: is('verified') })),
    example: { input: { env_id: ENV, evidence: { method: '在客户端的关于页面核对版本', evidence_ref: 'check-2026-12-24-01' } }, data: { env_id: ENV, confidence: 'verified' } },
  },
  publish_delivery: {
    output: obj({ delivery: versionRef, capability: versionRef, form, context_refs: arr(versionRef), env_ids: arr(str), digest, est_tokens: count, created: describe(bool, 'False when the same content was already published'), recommended: is(false) }),
    example: {
      input: { capability: CAP, form: 'full', template: '先校验起止时间，再判断两个半开区间是否重叠。', required_checks: [CHECK], context_refs: ['subtitle-rules@1'], env_ids: [ENV] },
      data: { delivery: FULL, capability: CAP, form: 'full', context_refs: ['subtitle-rules@1'], env_ids: [ENV], digest: sha('b'), est_tokens: 46, created: true, recommended: false },
    },
  },
  get_delivery: {
    output: obj({
      delivery: versionRef, capability: versionRef, form: describe(nullable(form), 'null: you may still review it, so judge it before learning which form it is.'), template: str, required_checks: arr(str), est_tokens: count, context_refs: arr(versionRef), env_ids: describe(arr(str), 'Empty means any environment'), digest: describe(nullable(digest), 'null with form: it covers the form.'),
      fits_environment: describe(nullable(bool), 'Null when no env_id was given and the version is bound to environments'),
    }),
    example: {
      input: { delivery: FULL, env_id: ENV },
      data: { delivery: FULL, capability: CAP, form: 'full', template: '先校验起止时间，再判断两个半开区间是否重叠。', required_checks: [CHECK], est_tokens: 46, context_refs: ['subtitle-rules@1'], env_ids: [ENV], digest: sha('b'), fits_environment: true },
    },
  },
  request_adaptation_eval: {
    output: obj({
      plan_id: str, digest, created: describe(bool, 'False when the same plan was already registered'), planned_runs: count,
      limits: obj({ max_calls: count, max_cost_minor: count, currency: str, max_minutes: count }), starts_at: time, deadline: time, exploratory: bool, enough_units_for_a_decision: bool,
    }),
    example: {
      input: { plan: {
        live_enabled: true, permission_ref: 'permission-01', owner_ref: 'lin', experiment: 'M', arms: ['M2', 'M3'], environment_refs: [ENV], sample_manifest_digest: `sha256:${sha('c')}`, independent_unit: '一条字幕样本',
        planned_units: 5, repeats: 1, randomization_rule: '每个样本内随机排序', primary_comparison: 'M3-M2', metric_definition: '盲评质量分，0 到 100', minimum_benefit: { quality: 5, relative_saving: 0.1 }, quality_margin: 2,
        hard_gate_refs: ['subtitle-rules@1'], blind_review_protocol: '两位评审，隐藏分组', reviewer_aliases: ['zhou'], stop_rule: '任一上限用完即停止', budget: { max_calls: 20, max_cost_minor: 100_000, currency: 'CNY', max_minutes: 600 },
        window_utc: { from: '2026-12-24T00:00:00Z', to: '2027-01-24T00:00:00Z' }, capability_ref: CAP, tasks: ['s1', 's2', 's3', 's4', 's5'], deliveries: { M2: FULL, M3: COMPACT },
        sample_isolation: { development_digest: `sha256:${sha('d')}`, holdout_excluded_from_context: true, separate_sessions: true },
      } },
      data: { plan_id: PLAN, digest: sha('e'), created: true, planned_runs: 10, limits: { max_calls: 20, max_cost_minor: 100_000, currency: 'CNY', max_minutes: 600 }, starts_at: '2026-12-24T00:00:00Z', deadline: '2027-01-24T00:00:00Z', exploratory: false, enough_units_for_a_decision: true },
    },
  },
  reserve_eval_run: {
    output: obj({ run_id: str, limits: obj({ max_cost_minor: count, max_minutes: amount, currency: str }), delivery: describe(nullable(versionRef), 'The delivery to load in this run. Null when this arm has none.'), skills_allowed: bool, remaining, plan_status: planStatus }),
    example: {
      input: { plan_id: PLAN, env_id: ENV, task: 's1', arm: 'M2', repeat: 1, attempt: 1, max_cost_minor: 200, max_minutes: 20 },
      data: { run_id: RUN, limits: { max_cost_minor: 200, max_minutes: 20, currency: 'CNY' }, delivery: FULL, skills_allowed: true, remaining: { calls: 19, cost_minor: 99_800, minutes: 580 }, plan_status: 'registered' },
    },
  },
  record_eval_run: {
    output: obj({
      run_id: str, receipt: digest, state: oneOf('recorded', 'failed', 'cost_unknown'), duplicate: bool, cost_held: describe(bool, 'True while the reserved cost stays frozen because the charge is unknown'),
      contaminated: describe(nullable(why), 'Why this run does not count. Null when it does.'), remaining, plan_status: planStatus,
    }, { set_aside: describe(arr(str), 'Only for a run that does not count: every run id of its set that is set aside'), rerun: oneOf('new_plan_for_current_environment', 'new_plan_with_new_samples', 'whole_matched_set_with_next_attempt'),
      repeat: describe(arr(obj({ arm: str, attempt: count })), 'With whole_matched_set_with_next_attempt: exactly the runs to make again. What is reserved from now on belongs to the new set and counts') }),
    example: {
      input: { run_id: RUN, env_fingerprint: sha('a'), input_digest: sha('f'), passed: true, hard_failure: false, quality: 85, minutes: 10, cost_minor: 100, observed: { false_positives: 0 }, injected_skills: [] },
      data: { run_id: RUN, receipt: sha('1'), state: 'recorded', duplicate: false, cost_held: false, contaminated: null, remaining: LEFT, plan_status: 'registered' },
    },
  },
  reconcile_eval_cost: {
    output: obj({ run_id: str, cost_minor: count, duplicate: bool, remaining, plan_status: planStatus }),
    example: { input: { run_id: RUN, cost_minor: 100, evidence_ref: 'bill-2026-12-01' }, data: { run_id: RUN, cost_minor: 100, duplicate: false, remaining: LEFT, plan_status: 'registered' } },
  },
  eval_summary: {
    output: obj({
      plan_id: str, digest, status: planStatus, stop_reason: nullable(is('budget')), exploratory: bool, primary_comparison: comparison, minimum_units: count,
      budget: obj({ currency: str, max_calls: count, used_calls: count, max_cost_minor: count, used_cost_minor: count, held_cost_minor: count, max_minutes: count, used_minutes: amount }),
      cost_unknown_runs: arr(str), unreported_runs: arr(str), environments: arr(environment),
      between_environments: arr(obj({ from: str, to: str, changed: arr(oneOf('model', 'client', 'tools', 'config')), reading: oneOf('single_change', 'combination_only'), message: str })),
    }),
    example: {
      input: { plan_id: PLAN },
      data: {
        plan_id: PLAN, digest: sha('e'), status: 'registered', stop_reason: null, exploratory: false, primary_comparison: 'M3-M2', minimum_units: 5,
        budget: { currency: 'CNY', max_calls: 20, used_calls: 10, max_cost_minor: 100_000, used_cost_minor: 800, held_cost_minor: 0, max_minutes: 600, used_minutes: 90 }, cost_unknown_runs: [], unreported_runs: [],
        environments: [{
          env_id: ENV, arms: [armOf('M2', 85, 500, 50), armOf('M3', 85, 300, 40)], complete: true,
          deltas: [{
            comparison: 'M3-M2', paired_units: 5, quality: { n: 5, mean: 0, low: 0, high: 0, direction: 'higher_is_better', finding: 'within_margin', noninferior: true },
            cost_minor: { n: 5, mean: -40, low: -40, high: -40, direction: 'lower_is_better', relative: -0.4, finding: 'better' }, minutes: { n: 5, mean: -2, low: -2, high: -2, direction: 'lower_is_better', relative: -0.2, finding: 'better' },
            regressions: [], reasons: [],
          }],
          contaminated: [], provider: 'demo-provider', model: 'demo-model', model_revision: '2026-12-01', client: 'demo-client', client_version: '2.1.0', confidence: 'reported', verified: null,
        }],
        between_environments: [],
      },
    },
  },
  record_adaptation_decision: {
    output: obj({
      decision_id: str, disposition: describe(oneOf(...DISPOSITIONS), 'What was recorded: retest when the evidence was not enough for the request'), requested: oneOf(...DISPOSITIONS),
      downgraded_because: arr(oneOf(...Object.keys(REASON_TEXT))), state: oneOf('verified', 'quarantined', 'retest', 'retired'), default_changed: is(false), message: str,
    }, {
      verdict: describe(nullable(oneOf('BLOCK', 'RETEST', 'HOLD', 'ELIGIBLE_FOR_MANUAL_DECISION')), 'Not given for quarantine. Null when nothing was assessed.'), defaults_suspended: describe(count, 'Only for quarantine'),
    }),
    example: {
      input: { capability: CAP, task_scope: 'subtitle', env_id: ENV, disposition: 'simplify', plan_id: PLAN, reason: '对照评测显示精简形式质量不降、成本更低。' },
      data: { decision_id: 'adapt_demo0001', disposition: 'simplify', requested: 'simplify', verdict: 'ELIGIBLE_FOR_MANUAL_DECISION', downgraded_because: [], state: 'verified', default_changed: false, message: '已记录，只适用于这个环境。当前推荐不变，需要维护人另行确认才会切换。' },
    },
  },
}
