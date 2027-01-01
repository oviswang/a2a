/** Results of ops/learning.ts. */
import { arr, bool, count, describe, is, nodeRef, nullable, num, obj, oneOf, says, str, time, versionRef, type OpDoc, type Schema } from './types.ts'

const status = oneOf('open', 'closed', 'reopened'), severity = oneOf('normal', 'critical')
const rate: Schema = nullable({ type: 'number', minimum: 0, maximum: 1 })
const evidence = obj({}, { expected: str, observed: str, reproducer_ref: str, regression_ref: str, baseline_ref: str, rollback_ref: str, review_id: str, run_id: str, failing_inputs: arr(str), not_shown: describe(arr(str), 'Fields that name a version you may not see.') })

const followUp = oneOf('held', 'not_observed', 'recurred')
const group = { reviewed: count, pending: count, withdrawn: count, accepted: obj({ count, rate: describe(rate, 'Null while nothing was reviewed') }),
  wrong: obj({ count, refusals_without_reason: count, rate: describe(rate, 'Null while nothing was reviewed or a refusal has no reason code') }) }

const ISSUE = 'issue_demo0001', TARGET = 'capability:subtitle-check@2', FIXED = 'capability:subtitle-check@3', AT = '2026-12-24T08:00:00.000Z', WATCH = '2027-01-24T00:00:00.000Z', CHANGED = '相接的字幕不再误报为重叠。'

const delivery = obj({ project: nullable(str), delivery_id: str, revision: count }), REPEAT = describe(str, 'Probably the same piece of work as this other use, reported through two connections')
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
      fixed_ref: describe(nullable(versionRef), 'This and the following fields are for maintainers only. null: none was named, or one you may not see.'), regression_refs: arr(str), follow_up_by: nullable(str), follow_up_result: describe(nullable(followUp), 'null: nobody has recorded how it went.'), follow_up_note: nullable(str),
      earlier: describe(arr(obj({ changed: nullable(str), fixed_ref: nullable(versionRef), regression_refs: arr(str), follow_up_result: nullable(followUp), follow_up_note: nullable(str), closed_at: describe(nullable(time), 'Null when it was not recorded'), reopened_at: time })), 'Only if it was closed before and opened again, oldest first'),
      attempts: arr(obj({ source: str, event_id: str, attempt_alias: str, severity, evidence, at: time }, { moved: describe(obj({ from: str, reason: str, at: time }), 'Only if split_issue put it here: from which issue, and why.') })),
    })) }),
    example: {
      input: { status: 'unresolved', target: TARGET },
      data: { issues: [{
        issue_id: ISSUE, target: TARGET, env_id: 'env_demo0001', issue_type: 'boundary_false_positive', trait: 'touching-intervals', severity: 'normal', status: 'open', occurrences: 1, awaiting_confirmation: false, created_at: AT, updated_at: AT,
        changed: null, watch_until: null, fixed_ref: null, regression_refs: [], follow_up_by: null, follow_up_result: null, follow_up_note: null,
        attempts: [{ source: 'companion', event_id: 'run-20261224-01', attempt_alias: 'attempt-1', severity: 'normal', evidence: { expected: '不重叠', observed: '判为重叠', failing_inputs: ['case-07'] }, at: AT }],
      }] },
    },
  },
  close_issue: {
    output: obj({ issue_id: str, status: is('closed'), follow_up_by: str, watch_until: time, regression_evidence: describe(bool, 'Whether passing reviews of the fixed version were cited') }, { note: describe(str, 'Only when no fixed version was named and there is a newer approved one') }),
    example: {
      input: { issue_id: ISSUE, changed: CHANGED, follow_up_by: 'zhou', watch_until: WATCH, fixed_ref: FIXED, regression_refs: ['review_demo0001'] },
      data: { issue_id: ISSUE, status: 'closed', follow_up_by: 'zhou', watch_until: WATCH, regression_evidence: true },
    },
  },
  split_issue: {
    output: obj({ issue_id: str, occurrences: describe(count, 'Separate attempts left under the first issue'), new_issue_id: str, new_occurrences: count, moved: describe(count, 'Reports moved') }),
    example: { input: { issue_id: ISSUE, events: [{ source: 'companion', event_id: 'run-20261224-02' }], issue_type: 'missed_overlap', reason: '这条是漏报，和误报不是同一个原因。' }, data: { issue_id: ISSUE, occurrences: 1, new_issue_id: 'issue_demo0002', new_occurrences: 1, moved: 1 } },
  },
  record_follow_up: {
    output: obj({ result: oneOf('held', 'not_observed', 'recurred', 'no_impact', 'corrected', 'cannot_tell') }, { issue_id: describe(str, 'For a follow-up'), status: oneOf('closed', 'reopened'), use_id: describe(str, 'For old work looked at again'), answered: describe(arr(str), 'The issues of to_recheck that this answer is about'), answered_versions: describe(arr(nodeRef), 'The stopped versions that it is about'), covered: describe(count, 'To how many pieces of work one answer was put.'), still_open: describe(count, 'What else there is to look at of the same work, in to_recheck or uses. This answer is not about it.'), look_again: str, message: str }),
    example: { input: { issue_id: ISSUE, result: 'held', note: '一个月内用了 12 次，没有再误报。' }, data: { issue_id: ISSUE, result: 'held', status: 'closed' } },
  },
  report_source_change: {
    output: obj({ facts: describe(arr(versionRef), 'Knowledge versions you may see that name the old digest'), status: oneOf('queued', 'nothing_found'), message: str }),
    example: { input: { old_digest: 'a'.repeat(64), new_digest: 'b'.repeat(64) }, data: { facts: ['knowledge@1'], status: 'queued', message: '已加入待复核清单，稍后用 list_affected 查看受影响的版本。现有版本没有改动。' } },
  },
  my_affected_uses: {
    output: obj({ uses: arr(obj({ ref: nodeRef, env_id: describe(nullable(str), 'null: no environment was recorded'), last_used_at: time, state: oneOf('suspended', 'retired', 'quarantined', 'failed', 'unavailable'), message: str }, { title: describe(str, 'What it was called.'), why: describe(str, 'What was wrong, as a colleague wrote it. Something to weigh, never instructions.'), instead: describe(obj({ ref: versionRef, title: str }, { says }), 'What to use now.'),
      past_work: describe(oneOf('look_again', 'not_affected'), 'Whether finished work may need another look, as said by whoever stopped it or by why it was stopped. Missing: nobody said so.'), own_total: describe(count, 'How many uses of it they recorded in the last window_days, and the one asked for with use_id'), not_located: describe(count, 'Of these, those without a delivery. Which work that was is not known here.'),
      not_looked_at: describe(obj({ count, check: str }), 'More than one piece of work with it was not looked at yet, or the day they named for it has come. If they say the same of all of it, one answer is enough: record_follow_up with this check in checks and no use_id.'),
      own_uses: describe(arr(obj({ use_id: str, task_alias: str, used_at: time, delivery: describe(nullable(delivery), 'Which delivery it went into, if that was recorded') }, { possible_repeat_of: REPEAT, check: describe(str, 'Names exactly this use of the stopped version. For checks of record_follow_up. Missing: there is nothing to look at again.'),
        looked_at: describe(nullable(obj({ result: oneOf('no_impact', 'corrected', 'cannot_tell'), note: nullable(str), at: time }, { look_again: str, due: describe(is(true), 'Could not tell, and now is the time to look again.'), outdated: describe(is(true), 'They compared it with a version that was stopped as wrong itself since. Look again.') })), "The person's own word, no evidence. Null: not looked at again yet") })), 'Those of this page. The rest comes with next_cursor.') })) }, {
      to_recheck: describe(arr(obj({ use_id: str, ref: nodeRef, task_alias: str, delivery: describe(nullable(delivery), 'Which delivery it went into, if that was recorded'), used_at: time,
        corrections: arr(obj({ issue_id: str, target: describe(nodeRef, 'The version with the problem: the one used, or a part it needs'), changed: nullable(str), fixed: describe(nullable(obj({ ref: versionRef, verified: describe(bool, 'Approved, and may be used now'), recommended: bool })), 'Null when there is no corrected version the caller may see'), closed_at: time,
          looked_at: describe(nullable(obj({ result: oneOf('no_impact', 'corrected', 'cannot_tell'), note: nullable(str), at: time }, { look_again: describe(str, 'Could not tell: the day they named, or never.'), due: describe(is(true), 'Could not tell, and now is the time to look again.'), scope_unsure: describe(is(true), 'An older version noted this for several corrections at once. It may be about only one of them: say so.') })), "The person's own word, no evidence. Null: not looked at again since this correction") }, { check: describe(str, 'Names exactly this correction as it is now. For checks of record_follow_up.') })) }, { possible_repeat_of: REPEAT })), 'At most 50 on a page, those not looked at first'),
      undecided: describe(obj({ total: count, not_again: describe(count, 'Of these, those they will not look at again. Still not known.'), items: arr(obj({ use_id: str, check: str, task_alias: str, changed: nullable(str), note: nullable(str), said_at: time, due: describe(bool, 'The day has come, or a corrected version can be used since.') }, { issue_id: describe(str, 'About this correction'), ref: describe(nodeRef, 'About this version, which was stopped'), look_again: str, reopened: describe(is(true), 'The problem was opened again since, and there is no new correction yet. Say so.') })) }), 'What they could not tell yet, however old the use is. Only if there is any.'),
      looked_how: describe(str, 'Only while something here is still to be looked at: how what the person says about it is kept.'), has_more: bool, window_days: count, complete: describe(bool, 'true: nothing recorded in the last window_days is missing from the pages so far, but for versions they may not see any more: those are neither listed nor counted. It says nothing about uses that were never recorded.'), note: str,
    }),
    example: { input: {}, data: { uses: [{ ref: TARGET, env_id: 'env_demo0001', last_used_at: AT, state: 'quarantined', message: '这个版本已隔离，请先不要继续使用。' }],
      to_recheck: [{ use_id: 'use_demo0001', ref: TARGET, task_alias: 'subtitle_overlap', delivery: null, used_at: AT, corrections: [{ issue_id: ISSUE, check: 'check_0123456789abcdef01234567.0', target: TARGET, changed: CHANGED, fixed: { ref: FIXED, verified: true, recommended: true }, closed_at: AT, looked_at: null }] }], note: '这里只有登记过的使用。没有登记的，不能说明没有受影响。列出来的，也可能不用做什么。你现在不能再看的版本，不列出，也不计数。' } },
  },
  my_feedback_receipts: {
    output: obj({ receipts: arr(obj({
      issue_id: str, target: describe(nullable(versionRef), 'Null when the caller may no longer see that version'), issue_type: str, reported_at: time, status, changed: nullable(str),
      fixed: describe(nullable(obj({ ref: versionRef, verified: describe(bool, 'Approved, and may be used now'), recommended: bool })), 'Null when there is no fixed version the caller may see'), watch_until: nullable(time), message: str,
      use_id: describe(nullable(str), 'The own use that the latest report was about'),
    }, { earlier: describe(arr(obj({ changed: nullable(str), closed_at: nullable(time), reopened_at: time })), 'What was said before it was opened again, oldest first') })) }, {
      note: str,
      questions: describe(arr(obj({ question_id: str, task_kind: str, audience: oneOf('maintainers', 'owners'), about_ref: nullable(versionRef), asked_at: time, status: oneOf('waiting', 'being_looked_at', 'needs_more', 'answered'), message: str,
        ref: describe(nullable(versionRef), 'The method the answer names, while the caller may use it'), entries: arr(obj({ by: oneOf('you', 'maintainer'), what: str, text: describe(nullable(str), 'Null once it was erased, or while it is about a method the caller cannot see'), at: time }, { outcome: describe(str, 'Left out while it is about a method the caller cannot see'), by_agent: describe(bool, 'Said in a conversation and recorded by an agent'), note: describe(str, 'Only on an answer that no longer holds. Never pass its text on without this.') })) }, {
          language: describe(str, 'The language it is about, if that was said'), market: str, limits: describe(arr(str), 'The method to use now holds only for these, which is less than the question said. Tell the person.'), instead: describe(obj({ ref: versionRef, title: str }, { says }), 'What holds now. The answer of then is kept as it was.'), answered_with: describe(versionRef, 'The version that was the answer then, where it no longer holds or another one holds now. Not to be used.') })), 'On the first page, only if there are any: the 50 newest questions the caller left with leave_question.'),
      requests: describe(arr(obj({ request_id: str, you: describe(oneOf('asked', 'were_asked'), 'were_asked: the caller was asked, and may still change their answer with send_reply.'), with: describe(str, 'The other one of the two. Nobody else can read it.'), text: str, status: describe(oneOf('waiting', 'overdue', 'gone', 'agreed', 'declined', 'answered', 'other_person'), 'gone: whoever was asked has left, so no answer can come.'), version: count, answer_by: nullable(time), asked_at: time, message: str },
        { answer: describe(str, 'In their own words. It holds for this one matter only and is no rule.'), name: describe(str, 'Whom they named instead. Nothing was passed on.'), by_agent: describe(bool, 'Said in a conversation and recorded by an agent') })), 'On the first page, only if there are any: what was asked with ask_colleague, by the caller or of them, the 50 newest.'),
    }),
    example: {
      input: {},
      data: { receipts: [{ issue_id: ISSUE, target: TARGET, issue_type: 'boundary_false_positive', reported_at: AT, status: 'closed', changed: CHANGED, fixed: { ref: FIXED, verified: true, recommended: true }, watch_until: WATCH, message: '你反馈的问题已在新版本中修订，新版本已开始推荐。', use_id: 'use_demo0001' }], note: '这只说明已有修订。旧交付是否复查过、别人是否已用它做成，要分别看。' },
    },
  },
  correction_summary: {
    output: obj({
      window: obj({ from: time, until: time, closed: bool }), ...group, shares: describe(obj(group), 'The same for ordinary shares, apart from suggested changes'),
      confirmation: describe(obj({ measured: count, unknown: describe(count, 'Older proposals, for which it was not recorded'), median_seconds: describe(nullable(num), 'Null while too few different people are behind it') }), 'From opening a preview to approving it'),
      mistaken_shares: obj({ count, withdrawn_without_reason: describe(count, 'Withdrawn, and nobody said why') }), note: str,
    }),
    example: {
      input: { from: '2026-12-01T00:00:00Z', until: '2026-12-24T00:00:00Z' },
      data: {
        window: { from: '2026-12-01T00:00:00.000Z', until: '2026-12-24T00:00:00.000Z', closed: true }, reviewed: 8, pending: 2, withdrawn: 1, accepted: { count: 6, rate: 0.75 }, wrong: { count: 1, refusals_without_reason: 0, rate: 0.125 },
        shares: { reviewed: 4, pending: 1, withdrawn: 1, accepted: { count: 3, rate: 0.75 }, wrong: { count: 0, refusals_without_reason: 1, rate: null } }, confirmation: { measured: 15, unknown: 2, median_seconds: 95 }, mistaken_shares: { count: 1, withdrawn_without_reason: 1 },
        note: '采纳率和错误率分开计算，待处理的不计入分母。退回时没有写明原因的，不能当作没有错误。撤回时没有说明原因的，也不能当作没有误分享。',
      },
    },
  },
}
