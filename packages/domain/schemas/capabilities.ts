import { KINDS } from '#contracts/kinds.ts'
import { any, anyObject, arr, bool, confirmable, count, describe, int, is, nodeRef, nullable, obj, oneOf, str, time, versionRef as ref, type OpDoc, type Schema } from './types.ts'

const kind = oneOf(...KINDS), verdict = oneOf('pass', 'fail', 'not_run'), versionStatus = oneOf('draft', 'candidate', 'verified', 'suspended', 'retired')
const relation = oneOf('depends_on', 'governed_by', 'uses_resource', 'validated_by', 'contradicted_by', 'derived_from', 'produced_outcome', 'supersedes'), requirement = oneOf('required', 'optional', 'evidence')
const state = oneOf('recommended', 'ready', 'verified', 'unverified', 'suspended', 'retired', 'quarantined', 'disputed', 'failed', 'unavailable')
const conditions = obj({ task_kinds: arr(str), languages: arr(str), markets: arr(str) }), reasons = arr(obj({ code: str, text: str }))
const saved: Schema = obj({ ref, capability_id: str, revision: int, status: is('candidate'), message: str })
const revisit = describe(nullable(time), 'When it has to be reviewed again. null: no date was set.')
const card = { ref, kind, title: str, author: describe(nullable(str), 'null: still to be reviewed by you. Shown after your own review.'), rights: str, valid_until: nullable(time), verified_at: nullable(time), revalidate_at: revisit, evidence_level: oneOf('待核实', '待复验', '已复验', '同事用过，已验证', '由负责人确认', '新方法，还没有验证') }
const cited = arr(obj({ ...card, relation, basis: str }, { environment_ref: describe(nullable(str), 'Like limits and notices, only for a success case: the environment it was recorded in. null: not recorded.'), limits: arr(str), notices: describe(arr(str), 'Tell the person: it was proven elsewhere, or with a version that cannot be used now.') })), reviewerKind = oneOf('human', 'model', 'program')
const written = describe(any, 'As the reviewer wrote it.')
const reviewCase = obj({ id: str, result: verdict }, { must_pass: bool, expected: written, observed: written, note: str })
/** What reviewers said about one version, and how disagreements were settled. */
export const opinionFields = {
  opinions: describe(arr(obj({ review_id: str, reviewer_id: describe(nullable(str), 'null, like the names: you wrote part of this version.'), reviewer: nullable(str), reviewer_kind: reviewerKind, independent: bool, can_veto: bool, verdict, hard_failure: bool, blind: bool, holdout: bool, env_id: nullable(str), sample_digest: str, sample_leaked: describe(bool, 'true: the sample became known, so this opinion no longer counts. A veto still does.'), rubric_ref: describe(str, 'not_shown: a standard you may not see.'), cases: arr(reviewCase), reasons: describe(nullable(str), 'null: written when reviewers were told that only maintainers read it.'), at: time }, { leak_reason: describe(str, 'How the sample became known. Only for maintainers and owners who wrote no part of this version.') })), 'Maintainers and owners only; of a single asset version also people asked to review it. Before your own review of a candidate, opinions_note says that there are some.'),
  rulings: arr(obj({ adjudication_id: str, adjudicator_id: nullable(str), adjudicator: nullable(str), verdict: oneOf('pass', 'fail'), reasons: str, settles: arr(str), sample_digest: str, at: time })), opinions_note: str,
}
const pointer = { capability_id: str, task_scope: str, env_id: str, revision: int, status: oneOf('active', 'suspended'), generation: describe(int, 'Pass it to set_default as expected_generation.') }

const HOLDS = { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['CN'] }, NONE = { task_kinds: [], languages: [], markets: [] }, POINTER = { capability_id: 'subtitle-check', task_scope: 'subtitle_check', env_id: 'env_demo' }
const VERSION = { capability_id: 'subtitle-check', title: '字幕时间检查', scope: '检查相邻字幕是否重叠，不检查文字内容。', applicability: HOLDS, required: ['skill@2', 'judgment@1'], evidence: ['success@1'], optional: [] }
const SAVED = '已保存为候选。通过独立复验并由维护人确认后，才会成为推荐。', ACCOUNT = '系统按账号判断独立性，不能识别同一个人的第二个账号；评审账号已留存，供维护人核对。'
const CARD = { ref: 'skill@2', kind: 'skill', title: '字幕时间检查', author: '林', rights: '仅限组织内部使用', valid_until: null, verified_at: '2026-12-20T08:00:00.000Z', revalidate_at: null, evidence_level: '已复验' }

const next = describe(str, 'Who does what now. Tell the person.')
export const capabilitySchemas: Record<string, OpDoc> = {
  create_capability: { output: saved, example: { input: VERSION, data: { ref: 'subtitle-check@1', capability_id: 'subtitle-check', revision: 1, status: 'candidate', message: SAVED } } },
  publish_capability_version: { output: saved, example: { input: { ...VERSION, base_revision: 1 }, data: { ref: 'subtitle-check@2', capability_id: 'subtitle-check', revision: 2, status: 'candidate', message: SAVED } } },
  get_capability: {
    output: obj({ items: arr(obj({
      ref, capability_id: str, revision: int, title: str, scope: str, version_status: versionStatus, available: bool, conditions: obj({ applies_to: conditions, needs_review: conditions }),
      recommendation: obj({ recommended: bool, status: state, label: str, outside: describe(arr(oneOf('task_kinds', 'languages', 'markets')), 'Asked-for conditions it was not verified for.'), why: str }, { reasons: describe(reasons, 'Maintainers and owners only.') }), revalidate_at: describe(nullable(time), 'When the recommendation in the environment asked for has to be reviewed again. null: no date was set, or it is not recommended there.'),
    }, {
      delivery: describe(ref, 'The exact form to load with get_delivery.'), newer_basis: obj({ versions: arr(obj({ ref, newer: ref })), notice: str }),
      method: describe(arr(obj({ ...card, content: describe(anyObject, 'The fields of this kind.') })), 'Like every field below, only when one capability was asked for by its id.'), evidence: cited, optional: cited,
      environments: arr(obj({ env_id: str, provider: str, model: str, model_revision: nullable(str), client: str, confidence: oneOf('unknown', 'reported', 'verified'), status: state, label: str })),
      versions: arr(obj({ ref, status: versionStatus })),
      ...opinionFields,
      history: describe(arr(obj({ at: time, kind: describe(oneOf('recommendation', 'adaptation'), 'A change of what is recommended, or what was decided when an environment changed.'), action: oneOf('promote', 'suspend', 'rollback', 'retire', 'keep', 'simplify', 'rebuild', 'quarantine', 'retest'),
        from_revision: nullable(int), to_revision: nullable(int), task_scope: str, env_id: str, reason: str, by: nullable(str) })), 'Maintainers and owners only: the latest 50 decisions about any version of it, newest first.'),
    })) }),
    example: { input: { capability_id: 'subtitle-check', env_id: 'env_demo', task_kind: 'subtitle_check' }, data: { items: [{
      ref: 'subtitle-check@2', capability_id: 'subtitle-check', revision: 2, title: VERSION.title, scope: VERSION.scope, version_status: 'verified', available: true, conditions: { applies_to: HOLDS, needs_review: NONE },
      recommendation: { recommended: true, status: 'recommended', label: '推荐', outside: [], why: '在这个环境中经独立复验，并由维护人确认。请先核对适用条件。' }, revalidate_at: '2027-06-01T00:00:00.000Z', delivery: 'subtitle-compact@1',
      method: [{ ...CARD, content: { inputs: '字幕文件', steps: '逐条核对起止时间', outputs: '问题列表' } }], evidence: [{ ...CARD, ref: 'success@1', kind: 'success', title: '首批样片', relation: 'validated_by', basis: '随能力版本发布', environment_ref: 'env_demo', limits: ['只在中文样片上验证过'], notices: [] }], optional: [],
      environments: [{ env_id: 'env_demo', provider: 'demo', model: 'demo-model', model_revision: '1', client: 'claude_code', confidence: 'reported', status: 'recommended', label: '推荐' }], versions: [{ ref: 'subtitle-check@2', status: 'verified' }],
    }] } },
  },
  link_assets: {
    output: obj({ link_id: str, src: nodeRef, dst: nodeRef, relation, requirement }, { conflicts: describe(arr(obj({ with: ref, issue_ids: arr(str) })), 'Only for contradicted_by between two pieces of knowledge: the open conflict, for resolve_conflict.') }),
    example: { input: { src: 'asset:skill@2', dst: 'asset:judgment@1', relation: 'governed_by', requirement: 'evidence', basis: '按这份标准核对。' }, data: { link_id: 'link_demo', src: 'asset:skill@2', dst: 'asset:judgment@1', relation: 'governed_by', requirement: 'evidence' } },
  },
  list_affected: {
    output: obj({ recorded: arr(obj({ ref: nodeRef, cause_ref: str, cause: describe(str, 'Such as license_expired, conflict, superseded or ledger_corrected: a batch quoted by an outcome was corrected.'), noted_at: time })), index_pending: describe(bool, 'true: `recorded` is still catching up.') }, {
      blocking: describe(arr(obj({ ref: nodeRef })), 'Like review and recommendations, only when ref was given: what cannot be used without it.'), review: arr(obj({ ref: nodeRef, relation })),
      recommendations: arr(obj({ capability: ref, task_scope: str, env_id: str, status: oneOf('active', 'suspended') })) }),
    example: { input: { ref: 'asset:judgment@1' }, data: { blocking: [{ ref: 'capability:subtitle-check@2' }], review: [{ ref: 'asset:decision@1', relation: 'derived_from' }], recommendations: [{ capability: 'subtitle-check@2', task_scope: 'subtitle_check', env_id: 'env_demo', status: 'active' }],
      recorded: [{ ref: 'capability:subtitle-check@2', cause_ref: 'asset:judgment@1', cause: 'license_expired', noted_at: '2026-12-24T08:00:00.000Z' }], index_pending: false } },
  },
  record_review: {
    output: confirmable(obj({ review_id: str, target: nodeRef, reviewer_id: str, reviewer_kind: reviewerKind, verdict, hard_failure: bool, independent: bool, counts_as: oneOf('独立复验意见', '辅助意见'), needs_adjudication: describe(bool, 'true: independent reviewers now disagree; a third person has to settle it.'), note: str }, { next })),
    example: { input: { target: 'capability:subtitle-check@2', env_id: 'env_demo', sample_digest: 'sha256:demo', rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'case-1', result: 'pass', must_pass: true }], reasons: '五条样本全部判断正确。' },
      data: { review_id: 'review_demo', target: 'capability:subtitle-check@2', reviewer_id: 'user_demo', reviewer_kind: 'human', verdict: 'pass', hard_failure: false, independent: true, counts_as: '独立复验意见', needs_adjudication: false, note: ACCOUNT } },
  },
  adjudicate: {
    output: confirmable(obj({ adjudication_id: str, target: nodeRef, verdict: oneOf('pass', 'fail'), settles: describe(arr(str), 'review_id of the opinions this settles.'), kept: str, note: str })),
    example: { input: { target: 'capability:subtitle-check@2', sample_digest: 'sha256:demo', env_id: 'env_demo', verdict: 'pass', reasons: '重看样本后，第一位评审的判断正确。' }, data: { adjudication_id: 'ruling_demo', target: 'capability:subtitle-check@2', verdict: 'pass', settles: ['review_demo1', 'review_demo2'], kept: '双方意见均已保留。', note: ACCOUNT } },
  },
  mark_sample_leaked: {
    output: confirmable(obj({ sample_digest: str, voided_reviews: describe(count, 'Independent opinions that no longer count, on the versions listed.'), versions: describe(arr(nodeRef), 'Versions that need a new review on a new sample, as far as you may see them.'), message: str })),
    example: { input: { sample_digest: 'sha256:demo', reason: '样本答案出现在了群聊里。' }, data: { sample_digest: 'sha256:demo', voided_reviews: 2, versions: ['capability:subtitle-check@2'], message: '已登记。请换新样本，重新独立复验这些版本。' } },
  },
  approve_version: {
    output: confirmable(obj({ ref, status: is('verified'), revalidate_at: revisit, message: str }, { next, stopped: describe(ref, 'The version before, which was said to be wrong: it ended with this approval.') })),
    example: { input: { ref: 'decision@2', reason: '复验通过，来源清楚。', revalidate_at: '2027-06-01T00:00:00.000Z' }, data: { ref: 'decision@2', status: 'verified', revalidate_at: '2027-06-01T00:00:00.000Z', message: '已批准。可见范围内的同事现在能搜索和查看，推荐没有变化。' } },
  },
  set_default: {
    output: confirmable(obj(pointer, {
      revalidate_at: describe(revisit, 'Only for promote and rollback: when it has to be reviewed again. null: no date was set.'), approved: describe(arr(ref), 'Required versions approved together with it.'), stopped: describe(arr(ref), 'Earlier versions that were said to be wrong and ended with that.'), applies_to: conditions, needs_review: conditions,
      rolled_back: describe(bool, 'Only for rollback. false: the older version can no longer be used, and the recommendation is suspended.'), message: str, reasons })),
    example: { input: { ...POINTER, action: 'promote', to_revision: 2, expected_generation: 1, reason: '独立复验通过。', revalidate_at: '2027-06-01T00:00:00.000Z' }, data: { ...POINTER, revision: 2, status: 'active', generation: 2, revalidate_at: '2027-06-01T00:00:00.000Z', approved: ['skill@2'], applies_to: HOLDS, needs_review: NONE } },
  },
  quarantine_default: {
    output: obj({ quarantined: arr(obj({ ...pointer, status: is('suspended') })), message: str }),
    example: { input: { ...POINTER, reason: '漏报重叠字幕。' }, data: { quarantined: [{ ...POINTER, revision: 2, status: 'suspended', generation: 3 }], message: '已隔离。重新独立复验并由维护人确认后才能恢复。' } },
  },
  list_due_reviews: {
    output: obj({ items: arr(obj({ ref, kind: oneOf(...KINDS, 'capability', 'delivery'), title: str, owner: describe(nullable(str), 'Whom to ask: the person a decision names, else whoever maintains it now. null: nobody active, or the author of a version that you may still review.'), due: arr({ anyOf: [
      obj({ code: is('date_reached'), text: str, since: time }), obj({ code: is('new_evidence'), text: str, evidence: arr(obj({ ref, title: str, basis: str, linked_at: time })) }),
      obj({ code: is('review_void'), text: str, reviews: describe(arr(obj({ review_id: str, rubric_ref: describe(nullable({ anyOf: [ref, is('a2a:general-review@1')] }), 'null: a standard you may not see. a2a:general-review@1: the general one that the service provides.'), env_id: nullable(str), why: oneOf('sample_leaked', 'not_a_judgment', 'never_approved', 'withdrawn', 'out_of_scope'), text: str })), 'The reviews it was approved on, kept as they are.') }),
      obj({ code: is('part_void'), text: str, needs: describe(arr(nodeRef), 'What it requires and has to be reviewed again. Its own reviews stand. Without any that you may not see.') }),
      obj({ code: is('rubric_changed'), text: str, rubrics: arr(ref) })] }) }, {
    task_scope: describe(str, 'Like env_id, only for a capability: the recommendation that is due.'), env_id: str, decision: obj({ choice: str, alternative: str, revisit: str, options: nullable(arr(str)), rationale: describe(nullable(str), 'Why it was chosen. null here and below: not written down.'), rejected: nullable(arr(obj({ option: str, why: str }))), evidence_refs: nullable(arr(str)), assumptions: nullable(arr(str)), when: nullable(str) }), earlier: arr(obj({ ref, choice: str, alternative: str })) })),
      follow_ups: describe(arr(obj({ issue_id: str, target: nodeRef, issue_type: str, changed: nullable(str), watch_until: time, follow_up_by: str, still_member: describe(bool, 'false: that person has left, so somebody else has to look.'), mine: bool })), 'Closed issues whose watch has ended and whose result nobody has recorded.'), next_step: describe(str, 'For what is listed here.') }),
    example: { input: {}, data: { items: [{ ref: 'decision@2', kind: 'decision', title: '字幕检查方式', owner: '林', due: [{ code: 'date_reached', text: '已到复验日期。', since: '2026-12-20T00:00:00.000Z' }],
      decision: { choice: '先检查时间，再检查文字', alternative: '两项一起检查', revisit: '2026-12-20', options: ['先检查时间', '一起检查'], rationale: '时间错误会让文字检查白做', rejected: [{ option: '一起检查', why: '两类问题混在一起，容易漏掉' }], evidence_refs: ['failure@1'], assumptions: ['字幕按时间排序'], when: null }, earlier: [{ ref: 'decision@1', choice: '两项一起检查', alternative: '人工抽查' }] }],
    follow_ups: [{ issue_id: 'issue_demo', target: 'capability:subtitle-check@2', issue_type: 'boundary_false_positive', changed: '相接的字幕不再误报为重叠。', watch_until: '2026-12-20T00:00:00.000Z', follow_up_by: '周', still_member: true, mine: false }],
    next_step: '决定需要改动时，用 propose_change 另存新版本，旧决定和备选方案会保留。继续沿用时，先重新独立复验，再由维护人写明新的复验日期。等待回访的问题，由写明的回访人看过实际结果后，用 record_follow_up 登记。' } },
  },
}
