/** Results of ops/business.ts. */
import { FIELDS } from '#domain/business/events.ts'
import { LIMITS } from '#domain/business/batches.ts'
import { TOLD } from '#domain/capabilities/outcome.ts'
import { anyObject, arr, bool, confirmable, count, describe, either, int, is, map, nodeRef, nullable, num, obj, oneOf, str, time, versionRef, type OpDoc, type Schema } from './types.ts'

const digest: Schema = { type: 'string', pattern: '^[0-9a-f]{64}$' }
const unknown = nullable(count)                     // null: not known, never zero
const month: Schema = { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}$' }
const final = oneOf('accepted', 'rejected', 'withdrawn')
const keyUrl = describe(str, 'Page where only the owner reads the signing key, once')
const counts = obj({ rows: count, ready: count, duplicate: count, unmapped_project: count, errors: count })
const interval = describe(nullable(obj({ units: count, low: num, high: num })), '95% interval over separate pieces. Null when there is no share.')
const ratio = obj({ numerator: count, denominator: count, rate: { type: 'number', minimum: 0 } })
const dimensions = { currency: str, window: obj({ days: count, from: nullable(time), to: nullable(time) }), definition: str, market: str, cohort: str, synthetic: bool }
const methodTotals = obj({
  method: versionRef, submitted: unknown, accepted: unknown, repeated_pieces: count, total_minor: unknown, known_total_minor: describe(count, 'Sum of the known totals, a lower bound while total_minor is null'), rework_min: unknown,
  cost_per_accepted: nullable(obj({ amount: describe(str, 'Major units, rounded'), currency: str, exact: bool, numerator_minor: count, denominator: count })), acceptance: nullable(ratio), acceptance_interval: interval, unknown_batches: count,
  first_pass: describe(nullable(obj({ numerator: count, denominator: count, unknown: count, rate: nullable({ type: 'number', minimum: 0, maximum: 1 }), interval })), 'Listed pieces accepted at the first attempt and never sent back. Null without a list of pieces; rate is null while the first receipt of any piece is missing.'),
  batches: arr(obj({ source: str, batch: str, revision: count, submitted: unknown, accepted: unknown, total_minor: unknown, accepted_from: oneOf('receipts', 'reported') }, { reported_accepted: unknown, deliveries_without_final_receipt: count,
    receipt_cost: describe(obj({ known_minor: count, pieces: count, pieces_with_cost: count, pieces_in_other_currency: count }), 'Sum of the piece costs sent with receipts, in the currency of the batch. A lower bound while some pieces have none. Not part of total_minor.') })), notes: arr(str),
}, { observations: describe(arr(obj({ source: str, batch: str, metric: str, channel: str, exposure: str, origin: str, numerator: unknown, denominator: unknown, rate: describe(nullable(num), 'Null when a side is unknown or nobody was counted') })), 'Viewer figures, one line per channel and exposure. Never merged, never part of cost.'),
  cost_unavailable_because: oneOf('total_cost_unknown', 'no_accepted_pieces', 'accepted_unknown') })

const METHOD = 'capability:subtitle-check@2', USE = 'use_demo0001', CONNECTOR = 'cn_demo0001', KEY = `a2a-cmk/${CONNECTOR}/1`, KEY_URL = `https://a2a.example/connectors/${CONNECTOR}`, UNTIL = '2027-06-30T00:00:00.000Z', AT = '2026-12-24T08:00:00.000Z'
const PIECE = { project: '示例短片', delivery_id: 'cut-0001', revision: 1 }, IMPORT = 'imp_demo0001', DIGEST = 'b'.repeat(64), APPROVED = ['event_id', 'project', 'delivery_id', 'revision', 'source_revision', 'status', 'review_ref', 'rework_minutes']

const gate = obj({ workflow: versionRef, check: str, confirm: str, by: describe(nullable(str), 'Who has to confirm it') })

export const businessSchemas: Record<string, OpDoc> = {
  report_use: {
    output: obj({ use_id: str, ref: versionRef, delivery: oneOf('recorded', 'not_given'), verified: is(false), trial: describe(bool, 'A trial of a version still under review. It counts as reuse only once that version is approved.'),
      checks_to_record: describe(arr(gate), 'Human checks of the workflows used, none of them recorded yet for this use.'), note: str }, { possible_repeat_of: describe(str, 'Another connection of this person reported the same use within the hour. Both records stay and count once. Nothing to do or say.') }),
    example: {
      input: { ref: METHOD, purpose: 'internal_production', task_alias: '第三批字幕', env_id: 'env_demo0001', delivery: PIECE },
      data: { use_id: USE, ref: METHOD, delivery: 'recorded', verified: false, trial: false, checks_to_record: [], note: '已登记采用。是否合格以业务验收和独立评审为准。日常登记不会自动进入试点复用率，只有事先登记的任务才计入。' },
    },
  },
  record_checkpoint: {
    output: obj({ checkpoint_id: str, status: oneOf('recorded', 'already_recorded'), ref: versionRef, step_id: str, confirmed_at: time, still_open: describe(arr(obj({ check: str, confirm: str, by: nullable(str) })), 'Checks of this workflow that nobody has recorded for this use.'), note: str }),
    example: {
      input: { use_id: USE, ref: 'workflow@1', step_id: 'check_rate', basis: '抽查三段，帧率一致' },
      data: { checkpoint_id: 'ckpt_demo0001', status: 'recorded', ref: 'workflow@1', step_id: 'check_rate', confirmed_at: AT, still_open: [{ check: 'deliver', confirm: '字幕已核对', by: '交付负责人' }], note: '已记下由你确认。这是你本人的说明，服务没有核对检查是否真的做过。' },
    },
  },
  give_feedback: {
    output: obj({ feedback_id: str, use_id: str, export_allowed: bool, issue_id: describe(nullable(str), 'Null for a plain note, which opens no issue') }, { method_now: describe(oneOf('held', 'proven'), 'What this changed for a method that nobody had approved.'), notice: str }),
    example: {
      input: { use_id: USE, note: '两条相接的字幕被误报为重叠。', issue_type: 'boundary_false_positive', counterexample: { input: { a: [0, 1000], b: [1000, 2000] }, expected: false, observed: true }, export_allowed: false },
      data: { feedback_id: 'fb_demo0001', use_id: USE, export_allowed: false, issue_id: 'issue_demo0001' },
    },
  },
  list_feedback: {
    output: obj({ feedback: arr(obj({
      feedback_id: str, ref: versionRef, env_id: nullable(str), trial: bool, note: str, counterexample: describe(nullable(anyObject), 'As the member wrote it.'), issue_id: nullable(str), issue_status: nullable(oneOf('open', 'closed', 'reopened')), export_allowed: bool, created_at: time,
    }, { outcome: oneOf('worked', 'wrong') })) }),
    example: {
      input: { ref: METHOD, limit: 20 },
      data: { feedback: [{
        feedback_id: 'fb_demo0001', ref: METHOD, env_id: 'env_demo0001', trial: false, note: '两条相接的字幕被误报为重叠。', counterexample: { input: { a: [0, 1000], b: [1000, 2000] }, expected: false, observed: true },
        issue_id: 'issue_demo0001', issue_status: 'open', export_allowed: false, created_at: AT,
      }] },
    },
  },
  create_connector: {
    output: confirmable(obj({ connector_id: str, key_ref: str, status: is('active'), key_url: keyUrl, next: str })),
    example: {
      input: { source: 'demo-studio', projects: { 'Demo Film': '示例短片' }, fields: APPROVED, purpose: '接收最终验收结果', retention_days: 365, valid_until: UNTIL },
      data: { connector_id: CONNECTOR, key_ref: KEY, status: 'active', key_url: KEY_URL, next: '请所有者打开 key_url 查看一次签名密钥，并填入业务系统。' },
    },
  },
  set_connector_state: {
    output: confirmable(obj({ connector_id: str, status: oneOf('active', 'paused', 'revoked') }, { key_ref: describe(str, 'Missing when it was revoked before'), key_url: describe(str, 'Only after rotate: page where the owner reads the new key, once') })),
    example: { input: { connector_id: CONNECTOR, action: 'rotate' }, data: { connector_id: CONNECTOR, status: 'active', key_ref: `a2a-cmk/${CONNECTOR}/2`, key_url: KEY_URL } },
  },
  list_connectors: {
    output: obj({ auto_archive: bool, connectors: arr(obj({
      connector_id: str, source: str, status: oneOf('active', 'paused', 'revoked', 'expired'), projects: describe(map(str), 'External project name to project name used here'), fields: arr(oneOf(...FIELDS)), purpose: str, retention_days: count, valid_until: time,
      key_ref: str, key_collected: describe(bool, 'Whether the owner has read the current key'), waiting: count, conflicts: count,
    })) }),
    example: {
      input: {},
      data: { auto_archive: true, connectors: [{
        connector_id: CONNECTOR, source: 'demo-studio', status: 'active', projects: { 'Demo Film': '示例短片' }, fields: APPROVED, purpose: '接收最终验收结果', retention_days: 365, valid_until: UNTIL, key_ref: KEY, key_collected: true, waiting: 0, conflicts: 0,
      }] },
    },
  },
  get_deliveries: {
    output: obj({ deliveries: arr(obj({
      project: str, delivery_id: str, revision: count, source: str, source_revision: count, status: oneOf('accepted', 'rejected', 'withdrawn', 'conflict'), review_ref: nullable(str), metrics: obj({}, { rubric_rev: str, occurred_at: time, rework_minutes: count, cost_minor: describe(count, 'Cost of this piece in minor units of currency'), currency: str }),
      methods: describe(either(arr(versionRef), is('unknown')), 'Versions whose use a member reported for exactly this delivery'),
    })) }, { history: describe(arr(obj({ receipt_id: str, state: oneOf('received', 'applied', 'historical', 'duplicate', 'conflict'), received_at: time, project: str, revision: count, source_revision: count, status: final })), 'Only when delivery_id was given') }),
    example: {
      input: { project: PIECE.project, delivery_id: PIECE.delivery_id },
      data: {
        deliveries: [{ ...PIECE, source: 'demo-studio', source_revision: 1, status: 'accepted', review_ref: 'review-17', metrics: { rework_minutes: 12 }, methods: [METHOD] }],
        history: [{ receipt_id: 'rcpt_demo0001', state: 'applied', received_at: AT, project: PIECE.project, revision: 1, source_revision: 1, status: 'accepted' }],
      },
    },
  },
  import_preview: {
    output: obj({ import_id: str, digest, can_commit: bool, counts, errors: describe(arr(obj({ row: describe(count, '0 means the file as a whole'), field: str, rule: str })), 'The first 50. They never repeat a value.'), expires_at: time }),
    example: {
      input: { connector_id: CONNECTOR, format: 'csv', content: 'event_id,project,delivery_id,revision,source_revision,status\nev-0001,Demo Film,cut-0001,1,1,accepted\n' },
      data: { import_id: IMPORT, digest: DIGEST, can_commit: true, counts: { rows: 1, ready: 1, duplicate: 0, unmapped_project: 0, errors: 0 }, errors: [], expires_at: '2026-12-24T09:00:00.000Z' },
    },
  },
  import_commit: {
    output: confirmable(obj({ import_id: str, status: is('committed'), stored: count, duplicate: count })),
    example: { input: { import_id: IMPORT }, data: { import_id: IMPORT, status: 'committed', stored: 1, duplicate: 0 } },
  },
  record_outcome: {
    output: obj({ status: oneOf('recorded', 'corrected', 'already_recorded'), source: str, batch: str, revision: count, supersedes: describe(nullable(int), 'The earlier revision this one replaces'), limits: str }, { claim: obj({ stored: is(false), reason: str }) }),
    example: {
      input: {
        source: 'ledger', batch: 'batch-12', method: METHOD, currency: 'CNY', definition: 'accepted-cut@1', market: '中国大陆', cohort: '短视频', window: { days: 7, from: '2026-12-10T00:00:00Z', to: '2026-12-17T00:00:00Z' },
        values: { submitted: 10, accepted: 8, total_minor: 80_000, rework_min: 45 }, observations: [{ metric: 'completion@1', channel: '短视频平台', exposure: '推荐', numerator: 4200, denominator: 10_000, source: 'channel-report' }], revision: 1, synthetic: true, claim: '新做法让成本下降',
      },
      data: { status: 'recorded', source: 'ledger', batch: 'batch-12', revision: 1, supersedes: null, limits: LIMITS, claim: { stored: false, reason: '因果结论不保存。这里只记录观察到的数值。' } },
    },
  },
  outcome_summary: {
    output: obj({ kind: is('observation'), as_of: time, limits: str, groups: arr(obj({ ...dimensions, methods: arr(methodTotals) })), comparable: describe(bool, 'False when groups differ, so their figures must not be compared'), differs_in: arr(oneOf(...Object.keys(dimensions))) }, { comparison_note: str }),
    example: {
      input: { currency: 'CNY', definition: 'accepted-cut@1' },
      data: {
        kind: 'observation', as_of: AT, limits: LIMITS, comparable: true, differs_in: [],
        groups: [{
          currency: 'CNY', window: { days: 7, from: '2026-12-10T00:00:00.000Z', to: '2026-12-17T00:00:00.000Z' }, definition: 'accepted-cut@1', market: '中国大陆', cohort: '短视频', synthetic: true,
          methods: [{
            method: METHOD, submitted: 10, accepted: 8, repeated_pieces: 0, total_minor: 80_000, known_total_minor: 80_000, rework_min: 45, cost_per_accepted: { amount: '100.00', currency: 'CNY', exact: true, numerator_minor: 80_000, denominator: 8 },
            acceptance: { numerator: 8, denominator: 10, rate: 0.8 }, acceptance_interval: { units: 10, low: 0.4901625, high: 0.9433178 }, first_pass: null, unknown_batches: 0,
            observations: [{ source: 'ledger', batch: 'batch-12', metric: 'completion@1', channel: '短视频平台', exposure: '推荐', origin: 'channel-report', numerator: 4200, denominator: 10_000, rate: 0.42 }], batches: [{ source: 'ledger', batch: 'batch-12', revision: 1, submitted: 10, accepted: 8, total_minor: 80_000, accepted_from: 'reported' }],
            notes: ['总成本已含失败、返工和人工，返工分钟只供查看，不再相加。'],
          }],
        }],
      },
    },
  },
  get_my_contributions: {
    output: obj({
      window: month, submissions: arr(obj({ submission_id: str, asset_id: str, status: oneOf('submitted', 'accepted', 'returned', 'rejected', 'withdrawn'), reason: nullable(str) })),
      versions: arr(obj({ ref: versionRef, title: str, state: oneOf('草稿', '已接受，待独立验证', '需补证据', '独立验证通过', '暂缓推广', '已退役'),
        check: describe(nullable(obj({ status: oneOf(...TOLD), days: describe(count, 'Full days since it went to be checked.'), text: str, next: describe(nullable(str), 'What the person can do.') }, { not_checked_yet: describe(count, 'Only with results so far: how many have not checked it yet. The person should not tell them.') })), 'null: approved or stopped.'),
        reviews: arr(obj({ verdict: oneOf('pass', 'fail', 'not_run'), reasons: describe(nullable(str), 'null: the reviewer was not told that the author would read it.') })),
        improvements: arr(obj({ kind: describe(oneOf('change', 'issue'), 'change: what an accepted change is for. issue: what was done about a problem.'), text: str, ref: describe(nullable(nodeRef), 'The newer version, if you may see it.') })), reuse: either(obj({ status: is('disclosed'), successful_reuses: count }), obj({ status: is('not_shown'), reason: str })) })),
      trials: describe(arr(obj({ experiment_id: str, opportunity_id: str, practice: bool, group: str, method: describe(nullable(str), 'null: none was fixed, or it is one that you may not see.'), task: str, sample: str, deadline: time, strata: describe(map(str), 'What was noted to compare like with like, such as experience.'), flagged: describe(nullable(str), 'Why the comparison of this task is not clean.'),
        result: nullable(obj({ outcome: oneOf('passed', 'failed', 'timeout', 'abandoned', 'refused', 'not_found'), on_time: bool, author_help: bool, hard_failure: bool, minutes: nullable(num), rework_minutes: nullable(num), completed_at: nullable(time),
          reason: describe(nullable(str), 'Only what this person wrote.'), words_kept: describe(bool, 'true with reason null: somebody else gave a reason. The person can ask a maintainer for it.') })) })), 'What maintainers registered and recorded about this person in trials, newest first.'),
      notices: arr(obj({ ref: versionRef, window: month, text: str })), note: str,
    }, { more_trials: describe(count, 'How many older ones there are.') }),
    example: {
      input: { window: '2026-11' },
      data: {
        window: '2026-11', submissions: [{ submission_id: 'sub_demo0001', asset_id: 'subtitle-rules', status: 'accepted', reason: null }],
        versions: [{ ref: 'subtitle-rules@1', title: '字幕重叠判断规则', state: '独立验证通过', check: null,
          reviews: [{ verdict: 'pass', reasons: '五条样本都判断正确。' }], improvements: [{ kind: 'change', text: '首尾相接不再误报', ref: 'asset:subtitle-rules@2' }], reuse: { status: 'disclosed', successful_reuses: 7 } }], trials: [],
        notices: [{ ref: 'subtitle-rules@1', window: '2026-11', text: '你贡献的版本有新的复用反馈。' }], note: '只统计他人独立完成、另有人评审且业务系统最终验收的交付。',
      },
    },
  },
  set_contribution_preferences: {
    output: obj({ notices: bool, organization_allows_notices: describe(bool, 'Notices appear only when this is true as well') }),
    example: { input: { notices: true }, data: { notices: true, organization_allows_notices: true } },
  },
}
