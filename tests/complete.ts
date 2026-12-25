/** Complete, acceptable content for each kind. Synthetic. Starts nothing, so scripts can use it too. */
import type { Kind } from '#contracts/kinds.ts'

type Obj = Record<string, any>
export const LICENSE = 'studio-internal-demo'
export const applicability = { task_kinds: ['subtitle_check'], languages: ['zh'], markets: ['demo'] }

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
