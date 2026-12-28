/** Results of ops/pilot.ts. */
import { arr, bool, confirmable, count, describe, either, int, is, map, nullable, num, obj, oneOf, str, time, versionRef, type OpDoc, type Schema } from './types.ts'

const amount: Schema = { type: 'number', minimum: 0 }
const share: Schema = nullable({ type: 'number', minimum: 0, maximum: 1 })          // null: empty denominator, not zero
const cost = nullable(amount)
const window = obj({ from: time, until: time, closed: bool })
const ratioFields = { passed: count, total: count, rate: share }, ratio = obj(ratioFields)
const rates = { delivery: ratio, reuse: describe(nullable(ratio), 'Null when no task of this group names a fixed version') }
const interval = describe(nullable(obj({ units: count, low: num, high: num })), '95% interval over independent works (units). Null when the figure is null.')
const strata = describe(obj(Object.fromEntries(['experience', 'language', 'market', 'difficulty', 'channel'].map((k) => [k, arr(obj({ value: nullable(str), tasks: count, delivered: count }))]))), 'Tasks and independent deliveries per stratum. value null: not filled in')
const effort = describe(obj({ known: amount, unknown_tasks: count }), 'known leaves out the tasks counted in unknown_tasks')
const kind = oneOf('production', 'maintenance', 'confirmation', 'review', 'model', 'infrastructure')
const shortfall = ['no_result', 'failed', 'timeout', 'abandoned', 'refused', 'not_found', 'author_helped', 'late', 'receipt_not_accepted', 'not_independently_reviewed', 'trial_use', 'other_version']
const named = describe(str, 'The version, or “Restricted version” when the caller may not see it')
const side = obj({ arm: str, delivered: count, assigned: count, hard_failures: count, total_cost_minor: describe(nullable(count), 'Null while a cost kind is missing'), uncertainty: describe(interval, 'For delivered over assigned'), strata })
const common = { experiment_id: str, synthetic: bool, window, note: str }

const propagation = obj({
  ...common, kind: is('propagation_time'), total: count, completed: count, incomplete: count, cut_off: time, median_hours: describe(nullable(amount), 'Null until more than half are done'), median_text: str,
  items: arr(obj({ method: named, hours: describe(nullable(amount), 'Null: not reused yet'), observed_hours: amount })),
})
const waiting = { cut_off: time, median_hours: describe(nullable(amount), 'Null until more than half are done, or when a time is unknown'), median_text: str }
const inheritance = obj({ ...common, kind: is('inheritance_rate'), env_id: str, ...ratioFields, uncertainty: describe(interval, 'Over capabilities'), failed: arr(versionRef), untested: describe(arr(versionRef), 'No valid independent pass in this environment within the window'), cut_off: time })
const handoff = obj({ ...common, kind: is('handoff_rate'), ...ratioFields, uncertainty: describe(interval, 'Over capabilities'),
  time_to_first_pass: describe(obj({ total: count, passed: count, not_passed: count, passed_at_unknown_time: count, timed_out_tasks: describe(count, 'Recorded as timeout, or past the deadline without a result'), ...waiting }), 'Per capability, from the first registration to the first independent pass'), failed: arr(named), untested: arr(named), contaminated: count, contaminated_because: arr(str) })
const netBenefit = obj({
  ...common, kind: is('net_benefit'), verified: is(false), finding: oneOf('not_shown', 'uncertain'), net_benefit_minor: is(null), currency: nullable(str),
  observed: nullable(obj({ cost_per_delivered_minor: obj({ baseline: cost, new: cost }), relative_reduction: nullable(num), total_difference_minor: nullable(int) })),
  minimum_benefit: nullable(num), units: obj({ planned: nullable(count), completed: count }),
  not_shown_because: arr(oneOf('costs_missing', 'currencies_differ', 'window_still_open', 'no_delivered_work', 'plan_incomplete', 'planned_units_not_reached', 'quality_worse', 'quality_below_margin', 'baseline_cost_zero', 'below_minimum_benefit')),
  missing_costs: arr(obj({ arm: str, kind, window: obj({ from: time, until: time }), reason: oneOf('not_recorded', 'other_window') })), baseline: side, new: side, contaminated: count, contaminated_because: arr(str),
})

const TRIAL = 'handoff-01', TASK = 'task-01', METHOD = 'capability:subtitle-check@2', FROM = '2026-12-24T00:00:00.000Z', TO = '2027-01-24T00:00:00.000Z', AT = '2026-12-28T09:00:00.000Z', ONE = { passed: 1, total: 1, rate: 1 }, KNOWN = { known: 30, unknown_tasks: 0 }, WIDE = { units: 1, low: 0.2065433, high: 1 }

export const pilotSchemas: Record<string, OpDoc> = {
  register_experiment: {
    output: obj({ experiment_id: str, status: oneOf('registered', 'already_registered') }, { digest: { type: 'string', pattern: '^[0-9a-f]{64}$' } }),
    example: {
      input: {
        experiment_id: TRIAL, purpose: 'handoff', arms: ['new'], rule_version: 'rules-1', observe_from: FROM, observe_until: TO,
        plan: { permission_ref: 'permission-01', stop_rule: '出现关键失败即停止', primary_comparison: '交接后能否独立完成', planned_units: 1, minimum_benefit: 0.15, quality_margin: 0.05, budget: { max_calls: 100, max_cost_minor: 50_000, max_minutes: 600, currency: 'CNY' }, reviewers: ['mei'] },
      },
      data: { experiment_id: TRIAL, status: 'registered', digest: 'c'.repeat(64) },
    },
  },
  register_opportunity: {
    output: obj({ opportunity_id: str, status: oneOf('registered', 'already_registered') }, {
      counts_in_denominator: describe(bool, 'False when an author would use their own method'), contaminated: describe(nullable(is('worked_in_new_arm_first')), 'Not null: this person learned the new way of working first'),
      strata_missing: describe(arr(oneOf('experience', 'language', 'market', 'difficulty', 'channel')), 'Not filled in. It cannot be added later.'), notices: arr(str),
    }),
    example: {
      input: { experiment_id: TRIAL, opportunity_id: TASK, arm: 'new', user: 'zhou', method: METHOD, sample_alias: '样本一', task_class: 'subtitle', deadline: '2027-01-10T00:00:00Z', strata: { experience: '新人', language: 'zh', difficulty: '中' }, risk_types: ['boundary_false_positive'] },
      data: { opportunity_id: TASK, status: 'registered', counts_in_denominator: true, contaminated: null, strata_missing: ['market', 'channel'], notices: [] },
    },
  },
  mark_contamination: {
    output: confirmable(obj({ opportunity_id: str, arm: str, contaminated: describe(str, 'The reason given') })),
    example: { input: { experiment_id: TRIAL, opportunity_id: TASK, reason: '完成人事先看过答案' }, data: { opportunity_id: TASK, arm: 'new', contaminated: '完成人事先看过答案' } },
  },
  record_result: {
    output: obj({ opportunity_id: str, status: oneOf('recorded', 'already_recorded') }, { on_time: bool, reviewed_by_caller: describe(bool, 'Whether the caller counts as an independent reviewer') }),
    example: {
      input: { experiment_id: TRIAL, opportunity_id: TASK, outcome: 'passed', author_help: false, completed_at: AT, blind: true, use_id: 'use_demo0001', method_used: METHOD, minutes: 30, review_minutes: 30, rework_minutes: 30, confirmation_minutes: 30, evaluation_minutes: 30, maintenance_minutes: 30, issue_types_seen: [], cost_minor: 1200, currency: 'CNY', hard_failure: false },
      data: { opportunity_id: TASK, status: 'recorded', on_time: true, reviewed_by_caller: true },
    },
  },
  record_pilot_cost: {
    output: obj({ status: oneOf('recorded', 'corrected', 'already_recorded'), revision: count }),
    example: {
      input: { experiment_id: TRIAL, arm: 'new', kind: 'review', amount_minor: 6000, currency: 'CNY', source: 'ledger', window: { from: FROM, to: TO }, revision: 1 },
      data: { status: 'recorded', revision: 1 },
    },
  },
  pilot_summary: {
    output: obj({
      experiment_id: str, purpose: oneOf('reuse', 'work_mode', 'handoff', 'propagation'), synthetic: bool, rule_version: str, window,
      arms: arr(obj({
        arm: str, basis: is('internal_review'), ...rates, proven_reuse: describe(ratio, 'Reuse whose delivery the business system accepted. rate is null until there is one.'),
        uncertainty: obj({ delivery: interval, reuse: interval, proven_reuse: interval, business_receipts: interval }),
        not_counted: describe({ ...map(count), propertyNames: { enum: shortfall } }, 'One reason for each registered task that did not succeed'), author_self_use_excluded: count, people: count,
        effort: obj({ minutes: effort, review_minutes: effort, rework_minutes: effort, confirmation_minutes: effort, evaluation_minutes: effort, maintenance_minutes: effort, cost_minor: obj({ known_by_currency: map(count), unknown_tasks: count }) }), contamination: obj({ flagged: count, reasons: arr(str) }),
        review_and_rework: describe(obj({ known_minutes: amount, assigned_tasks: count, unknown_tasks: count, minutes_per_task: cost, uncertainty: interval }), 'Review plus rework minutes of the group over all assigned tasks. Null while any task is unknown'),
        repeated_problems: describe(obj({ numerator: count, denominator: count, unknown: count, rate: share, uncertainty: interval, risk_not_stated: count }), 'Tasks where a known kind of problem occurred again, over tasks registered with that risk'),
        reviews: describe(obj({ blind: count, not_blind: count }), 'not_blind: the reviewer did not say that the group was hidden'), strata,
        environments: describe(arr(obj({ env_id: nullable(str), model: nullable(str), client: nullable(str), tasks: count })), 'From the uses reported with the results. env_id null: unknown'),
        business_receipts: obj({ accepted: count, linked: count, unknown: count, rate: share }),
      }, { sensitivity_without_flagged: describe(obj(rates), 'Only when tasks are flagged: the same rates without them'), sensitivity_uncertainty: obj({ delivery: interval, reuse: interval }) })),
      commercial_conclusion: is(null), expand_automatically: is(false), limits: arr(str),
    }),
    example: {
      input: { experiment_id: TRIAL, arm: 'new' },
      data: {
        experiment_id: TRIAL, purpose: 'handoff', synthetic: false, rule_version: 'rules-1', window: { from: FROM, until: TO, closed: false },
        arms: [{
          arm: 'new', basis: 'internal_review', delivery: ONE, reuse: ONE, proven_reuse: ONE, uncertainty: { delivery: WIDE, reuse: WIDE, proven_reuse: WIDE, business_receipts: WIDE }, not_counted: {}, author_self_use_excluded: 0, people: 1,
          effort: { minutes: KNOWN, review_minutes: KNOWN, rework_minutes: KNOWN, confirmation_minutes: KNOWN, evaluation_minutes: KNOWN, maintenance_minutes: KNOWN, cost_minor: { known_by_currency: { CNY: 1200 }, unknown_tasks: 0 } }, contamination: { flagged: 0, reasons: [] }, business_receipts: { accepted: 1, linked: 1, unknown: 0, rate: 1 },
          review_and_rework: { known_minutes: 60, assigned_tasks: 1, unknown_tasks: 0, minutes_per_task: 60, uncertainty: null }, repeated_problems: { numerator: 0, denominator: 1, unknown: 0, rate: 0, uncertainty: { units: 1, low: 0, high: 0.7934567 }, risk_not_stated: 0 },
          reviews: { blind: 1, not_blind: 0 }, strata: { experience: [{ value: '新人', tasks: 1, delivered: 1 }], language: [{ value: 'zh', tasks: 1, delivered: 1 }], market: [{ value: null, tasks: 1, delivered: 1 }], difficulty: [{ value: '中', tasks: 1, delivered: 1 }], channel: [{ value: null, tasks: 1, delivered: 1 }] },
          environments: [{ env_id: 'env_demo0001', model: 'model-a', client: 'codex', tasks: 1 }],
        }],
        commercial_conclusion: null, expand_automatically: false, limits: ['样本少时只用于决定下一轮验证。是否扩大试点由人决定。', '差异可能来自人员、样本或模型变化，不能据此断定原因。'],
      },
    },
  },
  learning_metrics: {
    output: describe(either(propagation, handoff, inheritance, netBenefit), 'kind follows the purpose of the trial: propagation, handoff, inheritance or work_mode'),
    example: {
      input: { experiment_id: TRIAL },
      data: {
        experiment_id: TRIAL, synthetic: false, window: { from: FROM, until: TO, closed: false }, kind: 'handoff_rate', ...ONE, uncertainty: WIDE, time_to_first_pass: { total: 1, passed: 1, not_passed: 0, passed_at_unknown_time: 0, timed_out_tasks: 0, cut_off: AT, median_hours: 105, median_text: '105 小时' }, failed: [], untested: [], contaminated: 0, contaminated_because: [],
        note: '其余 0 项风险未消除，其中 0 项已观察到未通过，0 项未测。未测不等于依赖原作者。',
      },
    },
  },
}
