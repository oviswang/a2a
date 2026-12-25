/** Results of ops/learning.ts. */
import { arr, bool, count, describe, is, nullable, obj, oneOf, str, time, versionRef, type OpDoc, type Schema } from './types.ts'

const status = oneOf('open', 'closed', 'reopened'), severity = oneOf('normal', 'critical')
const rate: Schema = nullable({ type: 'number', minimum: 0, maximum: 1 })
const evidence = obj({}, { expected: str, observed: str, reproducer_ref: str, regression_ref: str, baseline_ref: str, rollback_ref: str, review_id: str, run_id: str, failing_inputs: arr(str) })

const ISSUE = 'issue_demo0001', TARGET = 'capability:subtitle-check@2', FIXED = 'capability:subtitle-check@3', AT = '2026-12-24T08:00:00.000Z', WATCH = '2027-01-24T00:00:00.000Z', CHANGED = '相接的字幕不再误报为重叠。'

export const learningSchemas: Record<string, OpDoc> = {
  record_learning_event: {
    output: obj({
      issue_id: str, status, occurrences: describe(count, 'Separate attempts, not reports'), awaiting_confirmation: describe(bool, 'A critical report that nobody has confirmed yet, so it stops nothing'), duplicate: describe(bool, 'True when this event was already recorded'),
      reopened: describe(arr(str), 'Closed issues that this report opened again'), quarantined: bool,
    }),
    example: {
      input: { source: 'companion', event_id: 'run-20261224-01', target: TARGET, env_id: 'env_demo0001', issue_type: 'boundary_false_positive', severity: 'normal', attempt_alias: 'attempt-1', trait: 'touching-intervals', evidence: { expected: '不重叠', observed: '判为重叠', failing_inputs: ['case-07'] } },
      data: { issue_id: ISSUE, status: 'open', occurrences: 1, awaiting_confirmation: false, duplicate: false, reopened: [], quarantined: false },
    },
  },
  list_issues: {
    output: obj({ issues: arr(obj({
      issue_id: str, target: versionRef, env_id: describe(str, "'*' when no environment was given"), issue_type: str, trait: str, severity, status, occurrences: count, awaiting_confirmation: bool, created_at: time, updated_at: time,
      changed: describe(nullable(str), 'What the maintainer said when closing it'), watch_until: nullable(time),
    }, {
      fixed_ref: describe(nullable(versionRef), 'This and the following fields are for maintainers only'), regression_refs: arr(str), follow_up_by: nullable(str),
      attempts: arr(obj({ source: str, event_id: str, attempt_alias: str, severity, evidence, at: time })),
    })) }),
    example: {
      input: { status: 'unresolved', target: TARGET },
      data: { issues: [{
        issue_id: ISSUE, target: TARGET, env_id: 'env_demo0001', issue_type: 'boundary_false_positive', trait: 'touching-intervals', severity: 'normal', status: 'open', occurrences: 1, awaiting_confirmation: false, created_at: AT, updated_at: AT,
        changed: null, watch_until: null, fixed_ref: null, regression_refs: [], follow_up_by: null,
        attempts: [{ source: 'companion', event_id: 'run-20261224-01', attempt_alias: 'attempt-1', severity: 'normal', evidence: { expected: '不重叠', observed: '判为重叠', failing_inputs: ['case-07'] }, at: AT }],
      }] },
    },
  },
  close_issue: {
    output: obj({ issue_id: str, status: is('closed'), follow_up_by: str, watch_until: time, regression_evidence: describe(bool, 'Whether passing reviews of the fixed version were cited') }),
    example: {
      input: { issue_id: ISSUE, changed: CHANGED, follow_up_by: 'zhou', watch_until: WATCH, fixed_ref: FIXED, regression_refs: ['review_demo0001'] },
      data: { issue_id: ISSUE, status: 'closed', follow_up_by: 'zhou', watch_until: WATCH, regression_evidence: true },
    },
  },
  my_feedback_receipts: {
    output: obj({ receipts: arr(obj({
      issue_id: str, target: describe(nullable(versionRef), 'Null when the caller may no longer see that version'), issue_type: str, reported_at: time, status, changed: nullable(str),
      fixed: describe(nullable(obj({ ref: versionRef, verified: bool, recommended: bool })), 'Null when there is no fixed version the caller may see'), watch_until: nullable(time), message: str,
    })) }),
    example: {
      input: {},
      data: { receipts: [{ issue_id: ISSUE, target: TARGET, issue_type: 'boundary_false_positive', reported_at: AT, status: 'closed', changed: CHANGED, fixed: { ref: FIXED, verified: true, recommended: true }, watch_until: WATCH, message: '你反馈的问题已在新版本中修订，新版本已开始推荐。' }] },
    },
  },
  correction_summary: {
    output: obj({
      window: obj({ from: time, until: time, closed: bool }), reviewed: count, pending: count, withdrawn: count, accepted: obj({ count, rate: describe(rate, 'Null while nothing was reviewed') }),
      wrong: obj({ count, refusals_without_reason: count, rate: describe(rate, 'Null while nothing was reviewed or a refusal has no reason code') }), note: str,
    }),
    example: {
      input: { from: '2026-12-01T00:00:00Z', until: '2026-12-24T00:00:00Z' },
      data: {
        window: { from: '2026-12-01T00:00:00.000Z', until: '2026-12-24T00:00:00.000Z', closed: true }, reviewed: 8, pending: 2, withdrawn: 1, accepted: { count: 6, rate: 0.75 }, wrong: { count: 1, refusals_without_reason: 0, rate: 0.125 },
        note: '采纳率和错误率分开计算，待处理的不计入分母。退回时没有写明原因的，不能当作没有错误。',
      },
    },
  },
}
