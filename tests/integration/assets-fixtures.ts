/** Complete, acceptable content for each kind, and helpers to walk a proposal through. Synthetic. */
import assert from 'node:assert/strict'
import type { Session, World } from '../harness.ts'
import type { Kind } from '#contracts/kinds.ts'

type Obj = Record<string, any>
export const LICENSE = 'studio-internal-demo'
export const applicability = { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] }

export { world } from '../harness.ts'

/** Records other modules own, which outcome, success and learning must be able to cite. */
export async function arrangeRecords(w: World) {
  await w.sql(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ('studio','env-1','p','m','codex','reported','f1','user_zhou')`)
  await w.sql(`INSERT INTO batches(org_id,source,batch_id,method_type,method_id,method_rev,currency,definition,market,cohort,window_from,window_to,window_days,digest,created_by)
    VALUES ('studio','ledger','demo-b','asset','skill',1,'CNY','cost-v1','demo','c1','2026-12-01T00:00:00Z','2026-12-08T00:00:00Z',7,'d','user_mei')`)
  await w.sql(`INSERT INTO reviews(org_id,review_id,env_id,target_type,target_id,target_rev,sample_digest,rubric_ref,reviewer_id,reviewer_kind,independent,verdict,reasons) VALUES ('studio','rev-1','env-1','asset','skill',1,'s','judgment@1','user_zhou','human',true,'pass','五条都对')`)
}

export const complete: Record<Kind, { payload: Obj; details: Obj }> = {
  knowledge: { payload: { source: '交付规格第四版', valid_from: '2026-12-10T00:00:00+08:00', scope: '竖屏样片交付规格' }, details: { statement: '帧率固定为二十五', source_digest: 'a'.repeat(64) } },
  skill: { payload: { inputs: '两个毫秒区间', steps: '先校验起止，再比较最大起点和最小终点', outputs: '重叠或不重叠' }, details: { template_rev: '1', input_schema: { type: 'array', items: { type: 'integer' } }, output_schema: { type: 'boolean' } } },
  workflow: { payload: { sequence: '核对母版，再交付', human_gate: '帧率由剪辑师确认', recovery: '帧率不符时回到核对母版' },
    details: { ordered_steps: [{ id: 'master', action: '核对母版' }, { id: 'deliver', action: '导出并交付', confirm: '成片帧率与母版一致', by: '剪辑师' }], required_checks: ['deliver'], resume_point: 'master' } },
  judgment: { payload: { rubric: '关键字幕不得提前泄露情节', pass_example: '转场后出现名字', fail_example: '转场前出现名字' }, details: { rubric_rev: 'v2', reasons: ['观众会提前知道答案'], pass_ref: 'success@1', fail_ref: 'failure@1' } },
  success: { payload: { context: '同语言样片', method_ref: 'skill@1', evidence: '验收单 demo-02' }, details: { environment_ref: 'env-1', result_ref: 'rev-1', limits: ['只在中文样片上验证过'] } },
  failure: { payload: { repro: '[0,1000) 与 [1000,1800)', expected: '不重叠', observed: '误报重叠' }, details: { reproducer_ref: 'skill@1', expected: '不重叠', observed: '误报重叠', severity: 'normal' } },
  decision: { payload: { choice: '保留人工终审', alternative: '全自动交付', revisit: '用例补齐后' }, details: { options: ['保留人工终审', '全自动交付'], rationale: '审美判断还不能交给程序', evidence_refs: ['skill@1'], rejected: [{ option: '全自动交付', why: '漏掉的问题无人发现' }], assumptions: ['审美用例还不完整'], owner: 'mei', review_trigger: { at: '2027-03-01T00:00:00+08:00' } } },
  outcome: { payload: { batch: 'demo-b', metric: 'cost_per_accepted', source: 'ledger' }, details: { batch_ref: 'ledger/demo-b', definition_rev: 'cost-v1', method_ref: 'skill@1', window: { from: '2026-12-01T00:00:00Z', to: '2026-12-08T00:00:00Z' }, unit: 'CNY 分/条' } },
  resource: { payload: { resource_ref: 'voice-demo-1', allowed_use: '仅供内部复核', expires_at: '2027-04-30T00:00:00+08:00' }, details: { rights_ref: LICENSE, allowed_uses: ['internal_review'], custodian: 'mei', valid_until: '2027-04-01T00:00:00+08:00' } },
  learning: { payload: { problem_ref: 'failure@1', verification: '等待独立盲测', rollback_ref: 'skill@1' }, details: { issue_ref: 'failure@1', baseline_ref: 'skill@1', proposal_ref: 'subtitle-check@1', evidence_refs: [], rollback_ref: 'skill@1' } },
}
export const share = (kind: Kind, more: Obj = {}): Obj => ({ kind, title: `示例 ${kind}`, ...structuredClone(complete[kind]), applicability, audience: 'org', license_id: LICENSE, export_allowed: true, origin: { org_id: 'studio' }, ...more })

/** prepare → the person approves → commit. Returns the receipt. */
export async function submit(s: Session, input: Obj, op = 'prepare_share') {
  const p = await s.call(op, input)
  assert.equal(p.status, 'confirmation_required')
  await s.approve(p.intent_id)
  return s.call('commit_share', { intent_id: p.intent_id })
}
export const accept = (keeper: Session, submission_id: string, more: Obj = {}) => keeper.call('resolve_submission', { submission_id, expected_version: 1, decision: 'accept', reason: '内容完整，进入复验', ...more })
/** Stands in for the review and promotion that other modules own. */
export const markVerified = (w: World, ref: string) => w.sql(`UPDATE asset_versions SET status='verified', verified_at=$2 WHERE org_id='studio' AND asset_id||'@'||revision=$1`, [ref, w.clock])
/** The real way to that state: a person who wrote none of it reviews the version, and its maintainer approves it in person. */
export async function approve(keeper: Session, reviewer: Session, ref: string) {
  await reviewer.confirmed('record_review', { target: `asset:${ref}`, sample_digest: `sample-${ref.replace('@', '-')}`, rubric_ref: 'judgment@1', verdict: 'pass', hard_failure: false, blind: true, holdout: true, cases: [{ id: 'c1', result: 'pass' }], reasons: '逐条核对，内容可用。' })
  assert.equal((await keeper.confirmed('approve_version', { ref, reason: '独立复验通过' })).status, 'verified')
}
/** Every place text could end up outside the proposal itself. */
export async function traces(w: World, needle: string): Promise<string[]> {
  const tables = (await w.sql(`SELECT c.relname FROM pg_class c WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace`)).map((r) => r.relname)
  const hits = []
  for (const t of tables) if ((await w.sql(`SELECT 1 FROM "${t}" x WHERE position($1 IN x::text)>0 LIMIT 1`, [needle])).length) hits.push(t)
  if (w.logs.some((l) => l.includes(needle))) hits.push('logs')
  if ([...w.objects.map].some(([k, b]) => k.includes(needle) || Buffer.from(b).includes(needle))) hits.push('objects')
  return hits.sort()
}
/** The demo judgment is written for Chinese subtitles in one market. Where a test reviews other work by it, it names no conditions and so holds for all of it, past the rule that a version never changes. */
export const judgeAll = (w: World): Promise<unknown> => w.sql(`DO $$ BEGIN SET LOCAL session_replication_role=replica;
  UPDATE asset_versions SET applicability='{}' WHERE org_id='studio' AND asset_id='judgment'; END $$`)
