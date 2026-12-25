import { KINDS } from '#contracts/kinds.ts'
import { any, anyObject, applicability, arr, bool, confirmation, confirmationExample, confirmable, count, day, describe, int, is, map, nullable, obj, oneOf, str, time, versionRef as ref, type OpDoc, type Schema } from './types.ts'

const kind = oneOf(...KINDS), versionStatus = oneOf('draft', 'candidate', 'verified', 'suspended', 'retired'), audience = oneOf('org', 'restricted')
const level = describe(oneOf('unverified', 'not_yet_approved', 'recorded', 'independent_human_review'), 'How well this is supported. recorded: approved, but no independent human review of this version alone that still stands.')
const reason = describe(str, 'Maintainers and owners only: why it is not usable.')
const until = describe(nullable(str), 'The earliest end of the license, the content or the resource; null: no end.')
const payload = describe(anyObject, 'The fields of this kind.'), details = describe(anyObject, 'The extra fields of this kind.')
const diff = arr(obj({ field: str, before: describe(any, 'null: not there before.'), after: describe(any, 'null: taken out.') })), problems = describe(arr(obj({ field: str, rule: str })), 'What is still missing before a reviewer could accept it. Names a field and a rule, never the text.')
const flags = arr(oneOf('incomplete', 'origin_unknown', 'unverified')), similar = arr(obj({ ref, kind, title: str, overlap: oneOf('high', 'some') }))
const change = obj({ counterexample: obj({ input: str, expected: str, observed: str }), expected_change: str }, { rollback_when: describe(str, 'When to go back to the version named in rollback_ref. Missing on older proposals.') })
const reasonCode = oneOf('wrong', 'incomplete', 'duplicate', 'out_of_scope', 'other')
const newer = nullable(obj({ ref, changed_fields: arr(str) }))
const conflict = obj({ issue_id: str, other: obj({ ref, statement: nullable(str), source: nullable(str), valid_from: nullable(str), valid_until: nullable(str) }) })

const sheet = obj({
  purpose: oneOf('share', 'change'), kind, title: str, payload, details, applicability, license_id: str, audience, export_allowed: bool, target_org: str, base_ref: nullable(ref), diff,
  license: obj({ license_id: str, label: str, purposes: arr(str), valid_until: nullable(time) }), readers: { anyOf: [is('org'), arr(str)] }, reviewer: nullable(str), visible_during_review: str,
  source_ref: nullable(str), not_ready: problems, flags, duplicate_of: nullable(ref), similar, contradicts: arr(ref),
}, { change, regression_refs: arr(ref), rollback_ref: ref,
  open_issues: describe(arr(obj({ issue_id: str, issue_type: str, severity: oneOf('normal', 'critical'), occurrences: count })), 'Issues of the baseline that nobody has closed. A hint: the change need not answer all of them.'),
  earlier_rejections: describe(arr(obj({ reason_code: describe(nullable(reasonCode), 'null: none was recorded.'), date: day, same_content: describe(nullable(bool), 'true: the very same content. null: too old to tell.') })), 'Changes of the same baseline that were sent back before, without who or why in words. Ask the maintainer.') })
const preview: Schema = describe(obj({ ...confirmation['properties'] as Record<string, Schema>, preview: nullable(sheet), target_org_id: str, asset_id: str, base_revision: count, ready_for_review: bool, superseded_confirmations: count }),
  'A preview. Nothing is submitted until the person confirms on confirm_url and commit_share is called.')
const HOLDS = { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['CN'] }, SKILL = { inputs: '字幕文件', steps: '逐条核对起止时间', outputs: '问题列表' }
const SHOWN = { title: '字幕时间检查', payload: SKILL, applicability: HOLDS, audience: 'org', license_id: 'org-internal' }, DETAILS = { template_rev: 'skill-1', input_schema: { type: 'object' }, output_schema: { type: 'object' } }
const previewData = {
  ...confirmationExample, target_org_id: 'org_demo', asset_id: 'skill', base_revision: 1, ready_for_review: true, superseded_confirmations: 0,
  preview: { purpose: 'share', kind: 'skill', ...SHOWN, details: DETAILS, export_allowed: false, target_org: '示例工作室', base_ref: 'skill@1', diff: [{ field: 'payload.steps', before: '抽查', after: SKILL.steps }],
    license: { license_id: 'org-internal', label: '仅限组织内部使用', purposes: ['internal_production'], valid_until: null }, readers: 'org', reviewer: null, visible_during_review: '你和维护人', source_ref: null, not_ready: [], flags: [], duplicate_of: null, similar: [], contradicts: [] },
}
const CHANGE = { counterexample: { input: '上一条在 1000 毫秒结束，下一条在 999 毫秒开始', expected: '报告重叠', observed: '没有报告' }, expected_change: '重叠一毫秒也要报告', rollback_when: '两周内出现一次新的误报' }

const licenseTerms = { license_id: str, label: str, purposes: arr(str), can_read: bool, can_modify: bool, can_download: bool, can_export: bool, valid_until: nullable(time) }
const licenseRecord = { valid_from: time, epoch: describe(int, 'Pass it to manage_license as expected_epoch.'), status: oneOf('active', 'revoked') }
const LICENSE = { license_id: 'org-internal', label: '仅限组织内部使用', purposes: ['internal_production'], can_read: true, can_modify: true, can_download: false, can_export: false, valid_until: null }
const RECORD = { valid_from: '2026-12-01T08:00:00.000Z', epoch: 1, status: 'active' }

const heading = {
  submission_id: str, purpose: oneOf('share', 'change'), kind, title: describe(nullable(str), 'null once the content has been erased.'), asset_id: str, base_revision: describe(count, '0: a new asset.'), submitter: str, audience,
  status: oneOf('submitted', 'accepted', 'returned', 'rejected', 'withdrawn'), version: describe(int, 'Pass it to resolve_submission as expected_version.'), flags, submitted_at: time, result_ref: nullable(ref),
}
const HEADING = { submission_id: 'sub_demo', purpose: 'share', kind: 'skill', title: SHOWN.title, asset_id: 'skill', base_revision: 1, submitter: '林', audience: 'org', status: 'submitted', version: 1, flags: [], submitted_at: '2026-12-24T08:00:00.000Z', result_ref: null }

export const assetSchemas: Record<string, OpDoc> = {
  search_assets: {
    output: obj({ items: arr(obj({ ref, kind, title: str, summary: str, author: str, status: versionStatus, applicability, evidence_level: level, verified_at: nullable(time), revalidate_at: nullable(time), valid_until: until, usable: bool }, { reason, environment: describe(oneOf('verified', 'unknown', 'blocked'), 'Only when env_id was given: whether this version holds there. unknown: nobody has shown it.') })) }),
    example: { input: { query: '字幕 时间', kinds: ['skill'], limit: 20 }, data: { items: [{ ref: 'skill@2', kind: 'skill', title: SHOWN.title, summary: SKILL.inputs, author: '林', status: 'verified', applicability: HOLDS, evidence_level: 'independent_human_review', verified_at: '2026-12-20T08:00:00.000Z', revalidate_at: null, valid_until: null, usable: true }] } },
  },
  get_version: {
    output: obj({ ref, kind, title: str, author: str, maintainer: describe(nullable(str), 'Who looks after it now. null: that person has left.'), payload, details: nullable(details), applicability, digest: str, status: versionStatus, scope: audience, evidence_level: level, verified_at: nullable(time), revalidate_at: nullable(time), valid_until: until,
      license: obj({ license_id: str, label: str, purposes: arr(str), can_modify: bool, can_download: bool, valid_until: nullable(time) }), usable: bool, newer_version: newer },
    { reason, notice: str, conflicts: describe(arr(conflict), 'Maintainers and owners only: open contradictions, for resolve_conflict.') }),
    example: { input: { ref: 'skill@2' }, data: { ref: 'skill@2', kind: 'skill', title: SHOWN.title, author: '林', maintainer: '梅', payload: SKILL, details: DETAILS, applicability: HOLDS, digest: 'a'.repeat(64), status: 'verified', scope: 'org', evidence_level: 'recorded', verified_at: '2026-12-20T08:00:00.000Z', revalidate_at: null, valid_until: null,
      license: { license_id: 'org-internal', label: LICENSE.label, purposes: LICENSE.purposes, can_modify: true, can_download: false, valid_until: null }, usable: true, newer_version: null } },
  },
  request_download: {
    output: obj({ ref, filename: str, media_type: oneOf('application/json', 'text/markdown'), digest: describe(str, 'Digest of the version, not of this file.'), content: describe(str, 'The whole file: JSON text, or a SKILL.md.') }, { folder: describe(str, 'Only for skill_md: the name of the folder that the file has to be in.') }),
    example: { input: { ref: 'skill@2' }, data: { ref: 'skill@2', filename: 'skill@2.json', media_type: 'application/json', digest: 'a'.repeat(64), content: '{"details":null,"kind":"skill","payload":{"inputs":"字幕文件"},"ref":"skill@2","rights":"仅限组织内部使用","title":"字幕时间检查"}' } },
  },
  suggest_assets: {
    output: obj({ cards: arr(obj({ ref, kind, title: str, why: arr(str), limits: describe(arr(str), 'Always show these together with the card.'), est_tokens: obj({ total: count, body: count }) })), budget_tokens: int, reduced_by_budget: describe(bool, 'true: something that fits was left out to stay within the budget.') },
      { in_progress: obj({ ref, blocked: describe(bool, 'true: stop using this version now.') }, { newer_version: newer, notice: str }) }),
    example: { input: { task_kind: 'subtitle_check', language: 'zh', explicit: true }, data: { cards: [{ ref: 'skill@2', kind: 'skill', title: SHOWN.title, why: ['适用于任务 subtitle_check', '语言符合 zh'], limits: ['仅限语言：zh', '尚未在当前环境验证'], est_tokens: { total: 220, body: 90 } }], budget_tokens: 1200, reduced_by_budget: false } },
  },
  check_workflow: {
    output: obj({ can_continue: bool, pending: arr(obj({ check: str, confirm: nullable(str), by: describe(nullable(str), 'Who has to confirm it.') })) }, { recovery: str, resume_point: nullable(str), notice: str }),
    example: { input: { ref: 'workflow@1', next_step: 'deliver', confirmed: [] }, data: { can_continue: false, pending: [{ check: 'deliver', confirm: '帧率已核对', by: '交付负责人' }], recovery: '回到核对步骤', resume_point: 'check_rate', notice: '请先完成待确认项，再继续交付。' } },
  },
  discover_candidates: {
    output: obj({ suggestion: obj({ kind, matched: describe(bool, 'false: no sign of any kind was found; the kind is only a fallback.'), alternatives: arr(kind), fields: obj({ payload: arr(str), details: map(obj({ required: bool, schema: describe(anyObject, 'JSON Schema of this field.') })) }) }),
      risks: arr(oneOf('personal_contact', 'overclaim', 'origin_unknown')), similar, notice: str }),
    example: { input: { summary: '检查字幕时，如何发现一毫秒的重叠', consent: { allow_remote_dedupe: true } }, data: {
      suggestion: { kind: 'skill', matched: true, alternatives: [], fields: { payload: ['inputs', 'steps', 'outputs'], details: { template_rev: { required: true, schema: { type: 'string', minLength: 1, maxLength: 200 } } } } },
      risks: ['origin_unknown'], similar: [{ ref: 'skill@2', kind: 'skill', title: SHOWN.title, overlap: 'some' }], notice: '这只是分类建议和相似内容，没有保存或共享任何东西。相似不等于相同。' } },
  },
  prepare_share: { output: preview, example: { input: { kind: 'skill', asset_id: 'skill', base_revision: 1, ...SHOWN, details: DETAILS }, data: previewData } },
  propose_change: {
    output: preview,
    example: { input: { baseline_ref: 'skill@1', payload: SKILL, details: DETAILS, ...CHANGE, regression_refs: ['failure@1'], rollback_ref: 'skill@1' },
      data: { ...previewData, preview: { ...previewData.preview, purpose: 'change', source_ref: 'skill@1', change: CHANGE, regression_refs: ['failure@1'], rollback_ref: 'skill@1',
        open_issues: [{ issue_id: 'issue_demo', issue_type: 'missed_overlap', severity: 'normal', occurrences: 2 }], earlier_rejections: [{ reason_code: 'incomplete', date: '2026-12-20', same_content: false }] } } },
  },
  cancel_share: {
    output: obj({ intent_id: str, status: is('cancelled'), material_erased: is(true) }),
    example: { input: { intent_id: 'intent_demo' }, data: { intent_id: 'intent_demo', status: 'cancelled', material_erased: true } },
  },
  commit_share: {
    output: obj({ submission_id: str, status: is('submitted'), kind, asset_id: str, base_revision: count, audience, digest: str, submitted_at: time, notice: str }),
    example: { input: { intent_id: 'intent_demo' }, data: { submission_id: 'sub_demo', status: 'submitted', kind: 'skill', asset_id: 'skill', base_revision: 1, audience: 'org', digest: 'a'.repeat(64), submitted_at: '2026-12-24T08:05:00.000Z', notice: '已提交给审核人，还没有成为组织版本。' } },
  },
  list_submissions: { output: obj({ items: arr(obj(heading)) }), example: { input: { waiting_for_me: true }, data: { items: [HEADING] } } },
  get_submission: {
    output: obj({ ...heading, content: describe(nullable(obj({ title: str }, { payload, details, applicability, reader_ids: arr(str), change })), 'null once erased. After acceptance the version holds the body, and only the counterexample behind a change is kept here.'),
      license_id: str, export_allowed: bool, digest: str, source_ref: nullable(str), regression_refs: arr(ref), rollback_ref: nullable(ref), reason: nullable(str), corrected_kind: nullable(kind) },
    { diff, compared_with: nullable(ref), not_ready: problems, missing_regression_refs: arr(ref), contradicts: arr(ref) }),
    example: { input: { submission_id: 'sub_demo' }, data: { ...HEADING, content: { title: SHOWN.title, payload: SKILL, details: DETAILS, applicability: HOLDS, reader_ids: [] }, license_id: 'org-internal', export_allowed: false, digest: 'a'.repeat(64), source_ref: null, regression_refs: [], rollback_ref: null, reason: null, corrected_kind: null,
      diff: [{ field: 'payload.steps', before: '抽查', after: SKILL.steps }], compared_with: 'skill@1', not_ready: [] } },
  },
  withdraw_submission: {
    output: obj({ submission_id: str, status: is('withdrawn') }),
    example: { input: { submission_id: 'sub_demo', reason: 'shared_by_mistake' }, data: { submission_id: 'sub_demo', status: 'withdrawn' } },
  },
  resolve_submission: {
    output: obj({ submission_id: str, status: oneOf('accepted', 'returned', 'rejected'), version: int, corrected_kind: nullable(kind) }, {
      ref, version_status: is('candidate'), conflicts: describe(arr(obj({ with: ref, issue_ids: arr(str) })), 'Approved knowledge this one contradicts; settle with resolve_conflict.'), notice: str, skipped_readers: arr(str), readers_notice: str }),
    example: { input: { submission_id: 'sub_demo', expected_version: 1, decision: 'accept', reason: '方法清楚，已核对样本。' }, data: { submission_id: 'sub_demo', status: 'accepted', version: 2, corrected_kind: null, ref: 'skill@2', version_status: 'candidate', conflicts: [], notice: '已成为候选版本，通过独立真人复验后才能推荐。' } },
  },
  resolve_conflict: {
    output: obj({ kept: ref, suspended: arr(ref), usable: describe(bool, 'Whether the newest version of what was kept can be used now.') }),
    example: { input: { issue_ids: ['issue_demo'], keep_ref: 'knowledge@2', reason: '以新规格为准。' }, data: { kept: 'knowledge@2', suspended: ['old-spec@1'], usable: true } },
  },
  manage_license: {
    output: confirmable(describe(obj({ ...licenseTerms, ...licenseRecord }), 'The license as it now stands.')),
    example: { input: { action: 'create', license_id: 'org-internal', label: LICENSE.label, purposes: LICENSE.purposes, can_read: true, can_modify: true }, data: { ...LICENSE, ...RECORD } },
  },
  list_licenses: {
    output: obj({ items: arr(obj(licenseTerms, { ...licenseRecord, versions: describe(count, 'Versions under it. Like valid_from, epoch and status, for owners only.') })) }),
    example: { input: { limit: 50 }, data: { items: [{ ...LICENSE, ...RECORD, versions: 3 }] } },
  },
  grant_access: {
    output: confirmable(obj({ grant_id: str, asset_id: str, revision: describe(nullable(int), 'null: all revisions, including future ones.'), user_id: str, actions: arr(oneOf('read', 'download', 'review')) })),
    example: { input: { asset_id: 'skill', user_id: 'user_demo', actions: ['read'], purpose: '参与复验' }, data: { grant_id: 'grant_demo', asset_id: 'skill', revision: null, user_id: 'user_demo', actions: ['read'] } },
  },
  revoke_access: {
    output: obj({ grant_ids: arr(str), status: is('revoked') }),
    example: { input: { grant_id: 'grant_demo' }, data: { grant_ids: ['grant_demo'], status: 'revoked' } },
  },
  suspend_version: {
    output: obj({ ref, status: is('suspended') }),
    example: { input: { ref: 'skill@1', reason: 'critical_failure' }, data: { ref: 'skill@1', status: 'suspended' } },
  },
}
