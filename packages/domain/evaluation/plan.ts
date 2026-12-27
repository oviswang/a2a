/** Checks a pre-registration against reference/acceptance/experiment-template.json before any budget is granted. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { parseRef } from '#core/util.ts'
import { scan, substantive } from '#contracts/content-checks.mjs'
import type { PlanView } from './summary.ts'
import { delivery } from './delivery.ts'
import { assetVersion } from '#domain/access.ts'
import { capabilityVersion } from '#domain/capabilities/graph.ts'
import { requireRubric } from '#domain/capabilities/reviews.ts'
import { refOf } from './state.ts'

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, 'null'], ...extra })
const str = nullable('string', { maxLength: 1000 })
const list = { type: ['array', 'null'], maxItems: 50, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 200 } }
const obj = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: ['object', 'null'], additionalProperties: false, properties, ...extra })
/** Nulls are accepted so that an unfinished template gets a list of what is missing, not a schema error. */
export const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, properties: {
    status: str, live_enabled: nullable('boolean'), plan_id: { type: 'null' }, org_id: str, permission_ref: str, owner_ref: str, experiment: { enum: ['M', 'W', null] }, allowed_arms_by_experiment: { type: ['object', 'null'] },
    arms: list, environment_refs: list, sample_manifest_digest: str, independent_unit: str, planned_units: nullable('integer'), repeats: nullable('integer'), randomization_rule: str,
    primary_comparison: { enum: ['M1-M0', 'M2-M1', 'M3-M2', 'W1-W0', 'W2-W1', null] }, metric_definition: str,
    minimum_benefit: obj({ quality: { type: 'number', exclusiveMinimum: 0 }, relative_saving: { type: 'number', exclusiveMinimum: 0, maximum: 1 } }, { description: 'Smallest gain worth having: in quality units, and as a fraction of cost or time saved' }),
    quality_margin: nullable('number', { minimum: 0, description: 'Largest quality loss still acceptable, in quality units; for W, as a fraction of the tasks delivered' }),
    hard_gate_refs: { ...list, description: 'The fixed judgment versions the results are measured by, e.g. subtitle-rules@1. Each must be usable now and meant for all of the work under test' }, blind_review_protocol: str, reviewer_aliases: list, stop_rule: str,
    budget: obj({ max_calls: { type: 'integer' }, max_cost_minor: { type: 'integer' }, currency: nullable('string', { pattern: '^[A-Z]{3}$' }), max_minutes: { type: 'integer' } }),
    window_utc: obj({ from: nullable('string', { format: 'date-time' }), to: nullable('string', { format: 'date-time' }) }),
    capability_ref: { ...str, description: 'Fixed capability version under test, e.g. subtitle-check@2' },
    tasks: { ...list, description: 'Aliases of the independent tasks; their number is planned_units' },
    deliveries: obj({ M2: str, M3: str }, { description: 'Fixed delivery version used by arm M2 and arm M3, from publish_delivery' }),
    sample_isolation: obj({ development_digest: str, holdout_excluded_from_context: nullable('boolean'), separate_sessions: nullable('boolean') }),
    exploratory: { type: 'boolean', description: 'True only to observe an unknown environment. The result can never support more than a retest.' },
  },
}
const REQUIRED = ['live_enabled', 'permission_ref', 'owner_ref', 'experiment', 'arms', 'environment_refs', 'sample_manifest_digest', 'independent_unit', 'planned_units', 'repeats', 'randomization_rule', 'primary_comparison', 'metric_definition',
  'minimum_benefit.quality', 'minimum_benefit.relative_saving', 'quality_margin', 'hard_gate_refs', 'blind_review_protocol', 'reviewer_aliases', 'stop_rule', 'tasks', 'budget.currency', 'window_utc.from', 'window_utc.to',
  'sample_isolation.development_digest', 'sample_isolation.holdout_excluded_from_context', 'sample_isolation.separate_sessions']
const LIMITS = ['planned_units', 'repeats', 'budget.max_calls', 'budget.max_cost_minor', 'budget.max_minutes']
const SHA = /^(?:sha256:)?[0-9a-f]{64}$/
const at = (doc: any, path: string): unknown => path.split('.').reduce((o, k) => o?.[k], doc)

/** Asked first, so that nobody fills in a plan that cannot be registered here. */
export function evaluationsOn(env: Ctx['env']): void { if (!env.evalLimits.maxCalls || !env.evalLimits.maxCostMinor) fail('PRECONDITION', '当前服务没有开启真实评测。') }
export async function checkPlan(ctx: Ctx, doc: any): Promise<void> {
  const { tx, org, env, now } = ctx
  evaluationsOn(env)
  if (scan(doc).length) fail('SENSITIVE_CONTENT', '评测计划里含有不应上传的内容。')
  const missing = [...REQUIRED, ...(doc.experiment === 'M' ? ['capability_ref'] : [])].filter((p) => !substantive(at(doc, p)))
  if (missing.length) fail('INVALID', '评测计划缺少必填项。', { missing })
  const zero = LIMITS.filter((p) => !((at(doc, p) as number) > 0))
  if (zero.length) fail('INVALID', '评测上限和数量都必须大于零。', { zero })
  if (doc.live_enabled !== true) fail('PRECONDITION', '这份计划还没有开启真实评测。')
  if (doc.org_id != null && doc.org_id !== org.id) fail('INVALID', '计划里的组织与当前会话不一致。')

  const from = new Date(doc.window_utc.from), to = new Date(doc.window_utc.to)
  if (to <= from || to <= now) fail('INVALID', '评测时间窗无效或已过期。')
  if (doc.planned_units !== doc.tasks.length) fail('INVALID', '独立样本数必须与任务清单一致。')
  if (!doc.arms.every((a: string) => (doc.experiment === 'M' ? ['M0', 'M1', 'M2', 'M3'] : ['W0', 'W1', 'W2']).includes(a))) fail('INVALID', 'M 组与 W 组必须分开登记。')
  const [candidate, baseline] = doc.primary_comparison.split('-') as [string, string]
  if (!doc.arms.includes(baseline) || !doc.arms.includes(candidate)) fail('PRECONDITION', '计划缺少主要比较所需的基线或候选组。')

  const iso = doc.sample_isolation
  if (!SHA.test(doc.sample_manifest_digest) || !SHA.test(iso.development_digest)) fail('INVALID', '样本清单需要提供 SHA-256 摘要。')
  if (iso.holdout_excluded_from_context !== true || iso.separate_sessions !== true || bare(iso.development_digest) === bare(doc.sample_manifest_digest)) fail('PRECONDITION', '评测样本没有与开发样本和生成上下文隔离。')
  if (await tx.one(`SELECT 1 FROM eval_runs r JOIN eval_plans p USING (org_id,plan_id) WHERE r.org_id=$1 AND p.sample_digest=$2 AND r.contaminated='answer_leak' LIMIT 1`, [org.id, bare(doc.sample_manifest_digest)])) fail('PRECONDITION', '这批样本的答案已经泄露，请换用新样本。')

  const known = await tx.rows('SELECT env_id, confidence FROM environments WHERE org_id=$1 AND env_id=ANY($2) AND env_id<>\'*\'', [org.id, doc.environment_refs])
  if (known.length !== doc.environment_refs.length) return notFound()
  if (!doc.exploratory && known.some((e) => e['confidence'] === 'unknown')) fail('PRECONDITION', '环境信息不完整，只能登记为探索性观察。')
  if (doc.experiment === 'M') await checkDeliveries(ctx, doc)
  // Measured by the same kind of rule as a review, so the same rules are refused.
  const cap = doc.capability_ref ? refOf(doc.capability_ref) : null
  if (cap) await capabilityVersion(ctx, cap.id, cap.revision)
  for (const ref of doc.hard_gate_refs as string[]) {
    const r = parseRef(ref) ?? fail('INVALID', '评分规则必须写明固定版本，例如 judgment@1。')
    await requireRubric(ctx, await assetVersion(ctx, r.id, r.revision, 'can_see'), cap && { type: 'capability', ...cap })
  }
}
/** The registered snapshot behind a real trial of W0, W1 and W2, or a refusal that names what differs from it. */
export async function checkTrial(ctx: Ctx, planId: string, t: { arms: string[]; from: string; until: string; plan: Record<string, any> }): Promise<void> {
  const p = await ctx.tx.one(`SELECT doc FROM eval_plans WHERE org_id=app_org() AND plan_id=$1 AND experiment='W' FOR UPDATE`, [planId])
  if (!p) return notFound()
  const { doc } = p, { plan } = t, same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((x) => b.includes(x)), time = (s: string) => new Date(s).getTime()
  const agrees: Record<string, boolean> = {
    arms: same(t.arms, doc.arms), primary_comparison: plan['primary_comparison'] === doc.primary_comparison && doc.primary_comparison === `${plan['new_arm']}-${plan['baseline_arm']}`,
    window: time(t.from) === time(doc.window_utc.from) && time(t.until) === time(doc.window_utc.to), minimum_benefit: plan['minimum_benefit'] === doc.minimum_benefit.relative_saving,
    ...Object.fromEntries(['permission_ref', 'stop_rule', 'planned_units', 'quality_margin'].map((k) => [k, plan[k] === doc[k]])),
    ...Object.fromEntries(['max_calls', 'max_cost_minor', 'max_minutes', 'currency'].map((k) => [`budget.${k}`, plan['budget']?.[k] === doc.budget[k]])),
  }
  const differs = Object.keys(agrees).filter((k) => !agrees[k])
  if (differs.length) fail('PRECONDITION', '试验方案与登记的评测计划不一致。', { differs })
  // Otherwise a trial could be run twice and only the better one shown.
  if (await ctx.tx.one(`SELECT 1 FROM experiments WHERE org_id=app_org() AND doc->>'plan_id'=$1 AND NOT synthetic LIMIT 1`, [planId])) fail('CONFLICT', '这份评测计划已用于另一个试验，请为这次试验单独登记。')
}
export const bare = (digest: string): string => digest.replace(/^sha256:/, '')

async function checkDeliveries(ctx: Ctx, doc: any): Promise<void> {
  const cap = refOf(doc.capability_ref), arms = ['M2', 'M3'].filter((a) => doc.arms.includes(a)), refs = doc.deliveries ?? {}
  if (!await ctx.tx.one('SELECT 1 FROM capability_versions WHERE org_id=$1 AND capability_id=$2 AND revision=$3', [ctx.org.id, cap.id, cap.revision])) return notFound()
  if (arms.some((a) => !refs[a])) fail('PRECONDITION', '缺少基线或候选的固定交付版本。', { missing: arms.filter((a) => !refs[a]).map((a) => `deliveries.${a}`) })
  if (arms.length === 2 && refs.M2 === refs.M3) fail('PRECONDITION', '基线和候选不能是同一个交付版本。')
  for (const a of arms) {
    const d = await delivery(ctx, refs[a])
    if (!d || d['capability_id'] !== cap.id || d['capability_revision'] !== cap.revision) return notFound()
    if (d['env_ids'].length && !doc.environment_refs.every((e: string) => d['env_ids'].includes(e))) fail('PRECONDITION', '交付版本没有登记适用于计划中的全部环境。')
  }
}

export const planView = (p: Row): PlanView => ({ env_ids: p['env_ids'], arms: p['arms'], tasks: p['tasks'], repeats: p['repeats'], minBenefit: p['doc'].minimum_benefit.quality, margin: p['doc'].quality_margin, minSaving: p['doc'].minimum_benefit.relative_saving })
