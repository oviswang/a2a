import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { refuseWhenPaused } from '#core/stop.ts'
import { digestOf, newId, type Json } from '#core/util.ts'
import { isPlaceholder, scan, substantive } from '#contracts/content-checks.mjs'
import { capabilityVersion, requireMaintainer, unjudged } from '#domain/capabilities/graph.ts'
import { assess, REASON_TEXT, type Change } from '#domain/evaluation/assess.ts'
import { estimateTokens, missingChecks, readDelivery, requireApprovedContext } from '#domain/evaluation/delivery.ts'
import { bare, checkPlan, PLAN_SCHEMA, planView } from '#domain/evaluation/plan.ts'
import { MIN_UNITS, runMatrix } from '#domain/evaluation/policy.ts'
import { ANY_ENV, currentState, environment, quarantine, recordDecision, refOf, setState, text } from '#domain/evaluation/state.ts'
import { NO_RESULT, summarize, type RunRow } from '#domain/evaluation/summary.ts'

const keepers = { allow: ['maintainer', 'owner'] as ('maintainer' | 'owner')[] }
const object = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required })
const id = { type: 'string', minLength: 1, maxLength: 80 }
const versionRef = { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,79}@[1-9][0-9]{0,8}$' }
const sha = { type: 'string', pattern: '^(sha256:)?[0-9a-f]{64}$' }
const part = { type: 'string', maxLength: 200 }
const int = (minimum: number, maximum = 1_000_000_000) => ({ type: 'integer', minimum, maximum })

// ---- environments ----
const KEY_PARTS = ['model_revision', 'client_version', 'tools_digest', 'config_digest'] as const
type Parts = Partial<Record<(typeof KEY_PARTS)[number], string>>
/** Floating names such as "latest" do not identify a version. */
const FLOATING = new Set(['unknown', 'latest', 'default', 'auto', 'current', '未知', '最新'])
const pinned = (v: string | undefined): string | null => (v === undefined || isPlaceholder(v) || FLOATING.has(v.trim().toLowerCase()) ? null : v.trim())

const reportModelVersion = defineOp({
  name: 'report_model_version', title: '登记当前模型环境',
  description: 'Report which model, client, tools and settings are in use, and get the env_id and fingerprint other calls ask for. Leave out any part you cannot read; do not guess. A missing or floating part (such as "latest") makes the whole environment unknown. A new environment starts untested: results from another environment never carry over to it.',
  scope: 'org', write: true,
  input: object({ provider: { ...part, minLength: 1 }, model: { ...part, minLength: 1 }, model_revision: part, client: { ...part, minLength: 1 }, client_version: part, tools_digest: part, config_digest: { ...part, description: 'Digest of parameters and permission settings' }, confidence: { enum: ['unknown', 'reported'], description: 'reported only if the client itself states every part' } }, ['provider', 'model', 'client', 'confidence']),
  handler: async (ctx: Ctx, i: Parts & { provider: string; model: string; client: string; confidence: 'unknown' | 'reported' }) => {
    if (scan(i).length) fail('SENSITIVE_CONTENT', '环境信息里含有不应上传的内容，请只提交名称、版本和摘要。')
    const e: Record<string, string | null> = { provider: i.provider.trim(), model: i.model.trim(), client: i.client.trim() }
    for (const k of KEY_PARTS) e[k] = pinned(i[k])
    const named = ['provider', 'model', 'client'].filter((k) => pinned(e[k] ?? undefined) === null), missing = [...named, ...KEY_PARTS.filter((k) => !e[k])]
    const confidence = missing.length ? 'unknown' : i.confidence, fingerprint = digestOf(e)
    await ctx.tx.run(`INSERT INTO environments(org_id,env_id,provider,model,model_revision,client,client_version,tools_digest,config_digest,confidence,fingerprint,reported_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (org_id,fingerprint) DO UPDATE SET confidence=CASE WHEN environments.confidence='unknown' THEN excluded.confidence ELSE environments.confidence END`,
      [ctx.org.id, newId('env'), e['provider'], e['model'], e['model_revision'], e['client'], e['client_version'], e['tools_digest'], e['config_digest'], confidence, fingerprint, ctx.user.id])
    const row = (await ctx.tx.one('SELECT env_id, confidence FROM environments WHERE org_id=$1 AND fingerprint=$2', [ctx.org.id, fingerprint]))!
    return { env_id: row['env_id'], fingerprint, confidence: row['confidence'], missing, conclusions_transfer: false,
      message: row['confidence'] === 'unknown' ? '环境信息不完整，已标为未知，不能沿用任何已验证结论。' : '环境已登记。其他环境的结论不会自动适用于这里。' }
  },
})

interface VerifyInput { env_id: string; evidence: { method: string; evidence_ref: string } }
async function verifiable(ctx: Ctx, i: VerifyInput): Promise<Row> {
  const e = await environment(ctx, i.env_id), missing = KEY_PARTS.filter((k) => !e[k])
  if (missing.length) fail('PRECONDITION', '环境信息不完整，不能标为已核实。', { missing })
  if (!substantive(i.evidence)) fail('INVALID', '请写明核实方法和证据编号。')
  if (scan(i.evidence).length) fail('SENSITIVE_CONTENT', '证据说明里含有不应上传的内容。')
  return e
}
const verifyEnvironment = defineOp({
  name: 'verify_environment', title: '核实模型环境',
  description: 'A maintainer confirms, with evidence, that a reported environment is what it says. Needs every version part and the person\'s approval on the trusted page. It verifies the environment\'s identity only, not that any method works in it.',
  scope: 'org', ...keepers, write: true, sensitive: true,
  input: object({ env_id: id, evidence: object({ method: { type: 'string', minLength: 1, maxLength: 300 }, evidence_ref: { type: 'string', minLength: 1, maxLength: 300 } }, ['method', 'evidence_ref']) }, ['env_id', 'evidence']),
  confirm: async (ctx: Ctx, i: VerifyInput) => {
    const e = await verifiable(ctx, i)
    return { preview: { provider: e['provider'], model: e['model'], model_revision: e['model_revision'], client: e['client'], client_version: e['client_version'], tools_digest: e['tools_digest'], config_digest: e['config_digest'], evidence: { ...i.evidence } } }
  },
  handler: async (ctx: Ctx, i: VerifyInput) => {
    await verifiable(ctx, i)
    await ctx.tx.run(`UPDATE environments SET confidence='verified', verified_by=$3, verified_at=$4, verify_evidence=$5 WHERE org_id=$1 AND env_id=$2`, [ctx.org.id, i.env_id, ctx.user.id, ctx.now, i.evidence])
    await ctx.audit('environment.verified', `environment:${i.env_id}`)
    return { env_id: i.env_id, confidence: 'verified' }
  },
})

// ---- delivery versions ----
/**
 * Names a form without saying which it is, because reviewers read the reference before they judge: at random, so that it cannot be worked out,
 * and anew for each version of the capability, so that nobody knows it from the last one. The same form of the same version keeps the name it has.
 */
async function variantOf(ctx: Ctx, cap: { id: string; revision: number }, form: string): Promise<string> {
  const start = `${cap.id.slice(0, 66)}.`
  return (await ctx.tx.one(`SELECT delivery_variant_id AS id FROM delivery_versions WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND form=$4 AND starts_with(delivery_variant_id,$5) AND substr(delivery_variant_id,length($5)+1) ~ ('^('||$4||'|[0-9a-f]{8})$') ORDER BY created_at, revision LIMIT 1`,
    [ctx.org.id, cap.id, cap.revision, form, start]))?.['id'] ?? start + newId('form').slice(-8)
}
const publishDelivery = defineOp({
  name: 'publish_delivery', title: '发布能力的交付形式',
  description: 'Maintainers publish how one fixed capability version is handed to an agent: full, compact, or context_only (no skill template). Publish the full form first. Every required check must be listed in every form; the reply names any that are missing. List in context_refs the fixed asset versions to load with it, and in env_ids the environments it was made for; no env_ids means any. Same content returns the existing version. Publishing does not test, recommend or switch anything.',
  scope: 'org', ...keepers, write: true, sensitive: true,
  input: object({ capability: versionRef, form: { enum: ['full', 'compact', 'context_only'] }, template: { type: 'string', maxLength: 40_000 }, required_checks: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 200 } },
    delivery_id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,79}$', description: 'Only to keep several variants of the same form apart. Reviewers see it before they judge, so do not name the form or what you expect of it' },
    context_refs: { type: 'array', maxItems: 50, uniqueItems: true, items: versionRef, description: 'Fixed asset versions to load with the template, in order' }, env_ids: { type: 'array', maxItems: 50, uniqueItems: true, items: id, description: 'From report_model_version' } }, ['capability', 'form', 'required_checks']),
  handler: async (ctx: Ctx, i: { capability: string; form: 'full' | 'compact' | 'context_only'; template?: string; required_checks: string[]; delivery_id?: string; context_refs?: string[]; env_ids?: string[] }) => {
    const { tx, org } = ctx, cap = refOf(i.capability), template = i.template ?? '', context = i.context_refs ?? [], envs = (i.env_ids ?? []).toSorted()
    await capabilityVersion(ctx, cap.id, cap.revision)
    await requireMaintainer(ctx, 'capability', cap.id)
    await requireApprovedContext(ctx, cap, context)
    if ((await tx.one(`SELECT count(*) AS n FROM environments WHERE org_id=$1 AND env_id=ANY($2) AND env_id<>'*'`, [org.id, envs]))!['n'] !== envs.length) return notFound()
    if (i.form === 'context_only' ? template !== '' : !substantive(template)) fail('INVALID', i.form === 'context_only' ? '仅上下文的形式不能带技能模板。' : '请提供完整的模板内容。')
    if (!i.required_checks.every((c) => substantive(c))) fail('INVALID', '必需检查不能留空或写占位内容。')
    const found = scan({ template, checks: i.required_checks })
    if (found.length) fail(found.some((f) => ['shebang', 'script_tag', 'pipe_to_shell', 'auto_run', 'code_eval', 'shell_block', 'binary'].includes(f.rule)) ? 'UNSUPPORTED_CONTENT' : 'SENSITIVE_CONTENT', '模板里含有脚本或不应共享的内容。', { rules: [...new Set(found.map((f) => f.rule))] })

    await tx.lock(`delivery:${org.id}:${cap.id}`)
    if (i.form !== 'full' && !await tx.one(`SELECT 1 FROM delivery_versions WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND form='full' LIMIT 1`, [org.id, cap.id, cap.revision])) fail('PRECONDITION', '请先发布这个版本的完整形式。')
    const lost = await missingChecks(ctx, cap, i.required_checks)
    if (lost.names.length || lost.hidden) fail('PRECONDITION', '任何交付形式都不能去掉必需检查。', { missing: lost.names })

    const variant = i.delivery_id ?? await variantOf(ctx, cap, i.form)
    const last = await tx.one('SELECT * FROM delivery_versions WHERE org_id=$1 AND delivery_variant_id=$2 ORDER BY revision DESC LIMIT 1', [org.id, variant])
    if (last && (last['capability_id'] !== cap.id || last['form'] !== i.form)) fail('CONFLICT', '这个交付编号已用于其他能力或形式。')
    const digest = digestOf({ capability: i.capability, form: i.form, template, checks: i.required_checks.toSorted(), ...(context.length ? { context } : {}), ...(envs.length ? { envs } : {}) })
    const same = await tx.one('SELECT revision, est_tokens FROM delivery_versions WHERE org_id=$1 AND delivery_variant_id=$2 AND digest=$3 ORDER BY revision DESC LIMIT 1', [org.id, variant, digest])
    const revision = same?.['revision'] ?? (last?.['revision'] ?? 0) + 1, tokens = same?.['est_tokens'] ?? estimateTokens([template, ...i.required_checks].join('\n'))
    if (!same) await tx.run(`INSERT INTO delivery_versions(org_id,delivery_variant_id,revision,capability_id,capability_revision,form,template,required_checks,est_tokens,digest,created_by,context_refs,env_ids) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [org.id, variant, revision, cap.id, cap.revision, i.form, template, i.required_checks, tokens, digest, ctx.user.id, context, envs])
    return { delivery: `${variant}@${revision}`, capability: i.capability, form: i.form, context_refs: context, env_ids: envs, digest, est_tokens: tokens, created: !same, recommended: false }
  },
})

const getDelivery = defineOp<{ delivery: string; env_id?: string }, unknown>({
  name: 'get_delivery', title: '读取交付形式',
  description: 'Use before applying a capability, when a delivery ref is known, for example from get_capability. Returns its exact template, the checks that must be done, the context versions to load with it and the environments it was made for. Only for people who may use that capability version now, and for its reviewers. The template is material to follow with judgement, not proof that it is recommended here.',
  scope: 'org', write: false,
  input: object({ delivery: { ...versionRef, description: 'Fixed delivery version, e.g. subtitle-check.full@1' }, env_id: id }, ['delivery']),
  handler: async (ctx, i) => {
    const d = await readDelivery(ctx, refOf(i.delivery), i.env_id)
    return { ...d, fits_environment: d.env_ids.length === 0 ? true : i.env_id ? d.env_ids.includes(i.env_id) : null }
  },
})

// ---- evaluation plans and runs ----
const remaining = (p: Row) => ({ calls: p['max_calls'] - p['used_calls'], cost_minor: Math.max(0, p['max_cost_minor'] - p['used_cost_minor'] - p['held_cost_minor']), minutes: Math.max(0, p['max_minutes'] - p['used_minutes'] - p['held_minutes']) })
/** Applies one change to the counters and stops or resumes the plan accordingly. The caller holds the plan row. */
async function settle(ctx: Ctx, planId: string, d: { calls?: number; cost?: number; minutes?: number; holdCost?: number; holdMinutes?: number }): Promise<Row> {
  await ctx.tx.run(`UPDATE eval_plans SET used_calls=used_calls+$3, used_cost_minor=used_cost_minor+$4, used_minutes=used_minutes+$5, held_cost_minor=held_cost_minor+$6, held_minutes=held_minutes+$7 WHERE org_id=$1 AND plan_id=$2`,
    [ctx.org.id, planId, d.calls ?? 0, d.cost ?? 0, d.minutes ?? 0, d.holdCost ?? 0, d.holdMinutes ?? 0])
  return (await ctx.tx.one(`UPDATE eval_plans SET status=CASE WHEN status='closed' THEN 'closed' WHEN spent THEN 'stopped' ELSE 'registered' END, stop_reason=CASE WHEN status='closed' THEN stop_reason WHEN spent THEN 'budget' END
    FROM (SELECT used_calls>=max_calls OR used_cost_minor+held_cost_minor>=max_cost_minor OR used_minutes+held_minutes>=max_minutes AS spent FROM eval_plans WHERE org_id=$1 AND plan_id=$2) s WHERE org_id=$1 AND plan_id=$2 RETURNING eval_plans.*`, [ctx.org.id, planId]))!
}
const lockPlan = async (ctx: Ctx, planId: string): Promise<Row> => (await ctx.tx.one('SELECT * FROM eval_plans WHERE org_id=$1 AND plan_id=$2 FOR UPDATE', [ctx.org.id, planId])) ?? notFound()

const requestEval = defineOp({
  name: 'request_adaptation_eval', title: '登记一次对照评测',
  description: 'Register a fixed comparison plan before running anything. Fill in reference/acceptance/experiment-template.json plus capability_ref, tasks, deliveries and sample_isolation; the reply lists what is missing. Returns a plan_id with limits. The plan cannot be edited afterwards; the same plan again returns the first one without a second budget. The service never calls a model or uses anyone\'s model account, and it cannot check that samples were really isolated, only that this was declared.',
  scope: 'org', ...keepers, write: true, sensitive: true,
  input: object({ plan: PLAN_SCHEMA }, ['plan']),
  handler: async (ctx: Ctx, i: { plan: any }) => {
    const { tx, org } = ctx, { plan } = i
    const { status: _s, live_enabled: _l, plan_id: _p, org_id: _o, allowed_arms_by_experiment: _a, ...doc } = plan, digest = digestOf(doc)
    await tx.lock(`evalplans:${org.id}`)
    const reply = (planId: string, created: boolean) => ({ plan_id: planId, digest, created, planned_runs: runMatrix(doc.environment_refs, doc.tasks, doc.arms, doc.repeats).length, limits: { max_calls: doc.budget.max_calls, max_cost_minor: doc.budget.max_cost_minor, currency: doc.budget.currency, max_minutes: doc.budget.max_minutes }, starts_at: doc.window_utc.from, deadline: doc.window_utc.to, exploratory: doc.exploratory === true, enough_units_for_a_decision: doc.tasks.length >= MIN_UNITS })
    const same = await tx.one('SELECT plan_id FROM eval_plans WHERE org_id=$1 AND digest=$2', [org.id, digest])
    if (same) return reply(same['plan_id'], false)      // what was asked of it then is not asked again
    await checkPlan(ctx, plan)
    const b = doc.budget
    // Open plans count in full, finished ones by what they used. Currencies are added as they are: this is a ceiling, not a report.
    const taken = (await tx.one(`SELECT coalesce(sum(CASE WHEN live THEN max_calls ELSE used_calls END),0) AS calls, coalesce(sum(CASE WHEN live THEN greatest(max_cost_minor,used_cost_minor+held_cost_minor) ELSE used_cost_minor+held_cost_minor END),0)::bigint AS cost
      FROM (SELECT *, status<>'closed' AND deadline>$2 AS live FROM eval_plans WHERE org_id=$1) p`, [org.id, ctx.now]))!
    if (taken['calls'] + b.max_calls > ctx.env.evalLimits.maxCalls || taken['cost'] + b.max_cost_minor > ctx.env.evalLimits.maxCostMinor) fail('BUDGET', '超出组织可用的评测额度。')
    const planId = newId('plan')
    await tx.run(`INSERT INTO eval_plans(org_id,plan_id,experiment,capability_id,doc,digest,env_ids,arms,tasks,repeats,sample_digest,rubric_ref,max_calls,max_cost_minor,currency,max_minutes,deadline,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [org.id, planId, doc.experiment, doc.capability_ref ? refOf(doc.capability_ref).id : null, doc, digest, doc.environment_refs, doc.arms, doc.tasks, doc.repeats, bare(doc.sample_manifest_digest), doc.hard_gate_refs.join(' '), b.max_calls, b.max_cost_minor, b.currency, b.max_minutes, doc.window_utc.to, ctx.user.id])
    await ctx.audit('evaluation.registered', `plan:${planId}`)
    return reply(planId, true)
  },
})

const reserveRun = defineOp({
  name: 'reserve_eval_run', title: '为一次评测运行预留额度',
  description: 'Call before each single execution of a registered plan. Sets aside one call, a cost ceiling and minutes, and returns the run_id to report under. Each slot (environment, task, arm, repeat, attempt) can be reserved once. Use the next attempt only after the previous one failed or was contaminated; a retry never replaces the first valid result. If it is refused, do not run.',
  scope: 'org', ...keepers, write: true, sensitive: true,
  input: object({ plan_id: id, env_id: id, task: { type: 'string', minLength: 1, maxLength: 200 }, arm: { type: 'string', maxLength: 8 }, repeat: int(1, 1000), attempt: int(1, 100), max_cost_minor: int(0), max_minutes: { type: 'number', exclusiveMinimum: 0, maximum: 100_000 } }, ['plan_id', 'env_id', 'task', 'arm', 'repeat', 'attempt', 'max_cost_minor', 'max_minutes']),
  handler: async (ctx: Ctx, i: { plan_id: string; env_id: string; task: string; arm: string; repeat: number; attempt: number; max_cost_minor: number; max_minutes: number }) => {
    const { tx, org } = ctx, p = await lockPlan(ctx, i.plan_id), slot = [org.id, i.plan_id, i.env_id, i.task, i.arm, i.repeat]
    if (!ctx.env.evalLimits.maxCalls || !ctx.env.evalLimits.maxCostMinor) fail('PRECONDITION', '当前服务没有开启真实评测。')
    if (ctx.now < new Date(p['doc'].window_utc.from) || ctx.now >= p['deadline']) fail('PRECONDITION', '不在登记的评测时间窗内。')
    if (!p['env_ids'].includes(i.env_id) || !p['tasks'].includes(i.task) || !p['arms'].includes(i.arm) || i.repeat > p['repeats']) fail('INVALID', '这次运行不在登记的计划内。')
    const trouble = await tx.rows(`SELECT DISTINCT contaminated AS why FROM eval_runs WHERE org_id=$1 AND plan_id=$2 AND ((contaminated='env_drift' AND env_id=$3) OR (contaminated='answer_leak' AND task=$4))`, slot.slice(0, 4))
    if (trouble.some((t) => t['why'] === 'env_drift')) fail('PRECONDITION', '评测环境已变化，新增运行已暂停。请按当前环境登记新计划。')
    if (trouble.length) fail('PRECONDITION', '这个样本的答案已泄露，请换用新样本登记新计划。')
    const tries = await tx.rows('SELECT attempt, state, passed, contaminated FROM eval_runs WHERE org_id=$1 AND plan_id=$2 AND env_id=$3 AND task=$4 AND arm=$5 AND repeat=$6 ORDER BY attempt', slot)
    if (tries.some((t) => t['attempt'] === i.attempt)) fail('CONFLICT', '这次运行已经预留过。')
    const before = tries.at(-1)
    if (i.attempt !== tries.length + 1) fail('INVALID', '尝试编号必须连续。')
    if (before && !before['contaminated'] && (before['state'] === 'reserved' || before['passed'] === true)) fail('CONFLICT', before['state'] === 'reserved' ? '上一次尝试还没有结果。' : '这一格已有有效结果，不能重跑挑选。')
    const left = remaining(p)
    if (p['status'] !== 'registered' || left.calls < 1 || i.max_cost_minor > left.cost_minor || i.max_minutes > left.minutes) fail('BUDGET', '评测额度不足，已停止新增运行。', { remaining: left })
    const runId = newId('run')
    await tx.run(`INSERT INTO eval_runs(org_id,plan_id,env_id,task,arm,repeat,attempt,run_id,state,hold_cost_minor,hold_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'reserved',$9,$10)`, [...slot, i.attempt, runId, i.max_cost_minor, i.max_minutes])
    const now = await settle(ctx, i.plan_id, { calls: 1, holdCost: i.max_cost_minor, holdMinutes: i.max_minutes })
    return { run_id: runId, limits: { max_cost_minor: i.max_cost_minor, max_minutes: i.max_minutes, currency: p['currency'] }, delivery: p['doc'].deliveries?.[i.arm] ?? null, skills_allowed: !NO_SKILLS.has(i.arm), remaining: remaining(now), plan_status: now['status'] }
  },
})

/** Arms that measure work without a delivered skill. Any skill loaded there spoils the comparison. */
const NO_SKILLS = new Set(['M0', 'M1', 'W0'])
interface RunReport { run_id: string; env_fingerprint: string; input_digest: string; passed: boolean | null; hard_failure: boolean; quality: number | null; minutes: number; cost_minor: number | null; observed: Record<string, Json>; injected_skills: string[]; answer_leak?: boolean; no_result_reason?: string }
const RERUN = { env_drift: 'new_plan_for_current_environment', answer_leak: 'new_plan_with_new_samples' } as Record<string, string>

const recordRun = defineOp({
  name: 'record_eval_run', title: '上报一次评测结果',
  description: 'Report the outcome of one reserved run, including failures. passed is null when the run produced no result, and no_result_reason then says why, if known; cost_minor is null when the charge is unknown, never 0. List every skill the session actually loaded, even unintended ones, and say if an answer or holdout sample reached the context: such a run and the runs of its matched set reserved so far are set aside, and repeat names what to run again; what is reserved after that counts. Resending the same report counts once; different content is refused. observed takes short labels and numbers, never outputs or transcripts. Results are what the client reports, not an independent review.',
  scope: 'org', ...keepers, write: true, sensitive: true,
  input: object({ run_id: id, env_fingerprint: { ...sha, description: 'From report_model_version, taken when this run finished' }, input_digest: { ...sha, description: 'Digest of the task input shared by all arms, without arm-specific context' }, passed: { type: ['boolean', 'null'] }, hard_failure: { type: 'boolean' }, quality: { type: ['number', 'null'] }, minutes: { type: 'number', minimum: 0, maximum: 100_000 }, cost_minor: { type: ['integer', 'null'], minimum: 0, maximum: 1_000_000_000 },
    observed: { type: 'object', maxProperties: 20, propertyNames: { pattern: '^[a-z0-9_]{1,40}$' }, additionalProperties: { type: ['string', 'number', 'boolean', 'null'], maxLength: 200 } }, injected_skills: { type: 'array', maxItems: 50, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 200 } }, answer_leak: { type: 'boolean' },
    no_result_reason: { type: 'string', enum: [...NO_RESULT], description: 'Only with passed null. timeout, refused by the model or client, missing_credential, or env_unknown: the environment could not be identified. Leave out if unknown.' } },
    ['run_id', 'env_fingerprint', 'input_digest', 'passed', 'hard_failure', 'quality', 'minutes', 'cost_minor', 'observed', 'injected_skills']),
  handler: async (ctx: Ctx, i: RunReport) => {
    const { tx, org } = ctx, { run_id, ...body } = i, digest = digestOf(body)
    if (i.no_result_reason && i.passed !== null) fail('INVALID', '有结果的运行不用填写没有结果的原因。')
    if (i.passed === true && i.hard_failure) fail('INVALID', '硬性失败的运行不能记为通过。')
    if (scan({ observed: i.observed, skills: i.injected_skills }).length) fail('SENSITIVE_CONTENT', '观察值里含有不应上传的内容。')
    const where = await tx.one('SELECT plan_id FROM eval_runs WHERE org_id=$1 AND run_id=$2', [org.id, run_id])
    if (!where) return notFound()
    const p = await lockPlan(ctx, where['plan_id']), r = (await tx.one('SELECT * FROM eval_runs WHERE org_id=$1 AND run_id=$2 FOR UPDATE', [org.id, run_id]))!
    if (r['state'] !== 'reserved') return r['digest'] === digest ? runReceipt(ctx, r, p, true) : fail('CONFLICT', '这次运行已有不同的结果，原记录保留不变。')

    const env = (await tx.one('SELECT fingerprint FROM environments WHERE org_id=$1 AND env_id=$2', [org.id, r['env_id']]))!, others = Object.entries(p['doc'].deliveries ?? {}).filter(([a]) => a !== r['arm']).map(([, d]) => d)
    const input = bare(i.input_digest), wrongSkill = NO_SKILLS.has(r['arm']) ? i.injected_skills.length > 0 : i.injected_skills.some((s) => others.includes(s))
    const why = bare(i.env_fingerprint) !== env['fingerprint'] ? 'env_drift' : i.answer_leak ? 'answer_leak' : wrongSkill ? 'injected_skill'
      : await tx.one(`SELECT 1 FROM eval_runs WHERE org_id=$1 AND plan_id=$2 AND task=$3 AND contaminated IS NULL AND input_digest IS NOT NULL AND input_digest<>$4 LIMIT 1`, [org.id, r['plan_id'], r['task'], input]) ? 'input_mismatch' : null
    // An already set-aside run must not spoil the repeats made since.
    if (why && !r['contaminated']) await tx.run(`UPDATE eval_runs SET contaminated='matched_run' WHERE org_id=$1 AND plan_id=$2 AND env_id=$3 AND task=$4 AND repeat=$5 AND run_id<>$6 AND contaminated IS NULL`, [org.id, r['plan_id'], r['env_id'], r['task'], r['repeat'], run_id])
    const state = i.cost_minor === null ? 'cost_unknown' : i.passed === true ? 'recorded' : 'failed'
    const saved = (await tx.one(`UPDATE eval_runs SET state=$3, digest=$4, input_digest=$5, passed=$6, hard_failure=$7, quality=$8, minutes=$9, cost_minor=$10, observed=$11, injected_skills=$12, observed_fingerprint=$13, contaminated=coalesce($14,contaminated), recorded_by=$15, recorded_at=$16, no_result_reason=$17
      WHERE org_id=$1 AND run_id=$2 RETURNING *`, [org.id, run_id, state, digest, input, i.passed, i.hard_failure, i.quality, i.minutes, i.cost_minor, i.observed, i.injected_skills, bare(i.env_fingerprint), why, ctx.user.id, ctx.now, i.no_result_reason ?? null]))!
    const plan = await settle(ctx, r['plan_id'], { cost: i.cost_minor ?? 0, holdCost: i.cost_minor === null ? 0 : -r['hold_cost_minor'], minutes: i.minutes, holdMinutes: -r['hold_minutes'] })
    return runReceipt(ctx, saved, plan, false)
  },
})
/** One set is what was begun for one task, repeat and environment since a run of it was last spoiled. Whatever had been reserved by then is set aside with the spoiled run, and whatever is reserved afterwards counts. */
async function runReceipt(ctx: Ctx, r: Row, p: Row, duplicate: boolean) {
  const set = r['contaminated'] ? await ctx.tx.rows('SELECT run_id, arm, attempt, contaminated FROM eval_runs WHERE org_id=$1 AND plan_id=$2 AND env_id=$3 AND task=$4 AND repeat=$5 ORDER BY arm, attempt', [ctx.org.id, r['plan_id'], r['env_id'], r['task'], r['repeat']]) : []
  const aside = set.filter((x) => x['contaminated']), last = new Map(set.map((x) => [x['arm'], x])), rerun = RERUN[r['contaminated']]
  return { run_id: r['run_id'], receipt: r['digest'], state: r['state'], duplicate, cost_held: r['state'] === 'cost_unknown', contaminated: r['contaminated'],
    ...(r['contaminated'] ? { set_aside: aside.map((x) => x['run_id']), rerun: rerun ?? 'whole_matched_set_with_next_attempt', ...(rerun ? {} : { repeat: [...last.values()].filter((x) => x['contaminated']).map((x) => ({ arm: x['arm'], attempt: x['attempt'] + 1 })) }) } : {}), remaining: remaining(p), plan_status: p['status'] }
}

const reconcileCost = defineOp({
  name: 'reconcile_eval_cost', title: '核对未知的评测费用',
  description: 'Enter the actual charge of a run that was recorded with an unknown cost, citing the bill. Releases the frozen ceiling. A cost can be entered once; a different figure later is refused.',
  scope: 'org', ...keepers, write: true, sensitive: true,
  input: object({ run_id: id, cost_minor: int(0), evidence_ref: { type: 'string', minLength: 1, maxLength: 300 } }, ['run_id', 'cost_minor', 'evidence_ref']),
  handler: async (ctx: Ctx, i: { run_id: string; cost_minor: number; evidence_ref: string }) => {
    const { tx, org } = ctx
    if (!substantive(i.evidence_ref)) fail('INVALID', '请写明账单或回执编号。')
    if (scan(i.evidence_ref).length) fail('SENSITIVE_CONTENT', '凭据编号里含有不应上传的内容。')
    const where = await tx.one('SELECT plan_id FROM eval_runs WHERE org_id=$1 AND run_id=$2', [org.id, i.run_id])
    if (!where) return notFound()
    const p = await lockPlan(ctx, where['plan_id']), r = (await tx.one('SELECT * FROM eval_runs WHERE org_id=$1 AND run_id=$2 FOR UPDATE', [org.id, i.run_id]))!
    if (r['reconciled_by'] && r['cost_minor'] === i.cost_minor) return { run_id: i.run_id, cost_minor: i.cost_minor, duplicate: true, remaining: remaining(p), plan_status: p['status'] }
    if (r['state'] !== 'cost_unknown') return fail('CONFLICT', '这次运行没有待核对的费用。')
    await tx.run(`UPDATE eval_runs SET cost_minor=$3, state=CASE WHEN passed THEN 'recorded' ELSE 'failed' END, reconciled_by=$4, reconcile_ref=$5 WHERE org_id=$1 AND run_id=$2`, [org.id, i.run_id, i.cost_minor, ctx.user.id, i.evidence_ref])
    const plan = await settle(ctx, r['plan_id'], { cost: i.cost_minor, holdCost: -r['hold_cost_minor'] })
    return { run_id: i.run_id, cost_minor: i.cost_minor, duplicate: false, remaining: remaining(plan), plan_status: plan['status'] }
  },
})

const evalSummary = defineOp({
  name: 'eval_summary', title: '查看评测汇总',
  description: 'Results of one plan per environment and arm: independent units, repeats, failures, runs set aside, cost, and paired differences M1-M0 (organization context), M2-M1 (current skill), M3-M2 (compact form). Higher quality is better, lower cost and time are better. Repeats do not add independent units. "inconclusive" means exactly that: do not read it as "no difference". Never compare environments as if only the model changed.',
  scope: 'org', ...keepers, write: false,
  input: object({ plan_id: id }, ['plan_id']),
  handler: async (ctx: Ctx, i: { plan_id: string }) => {
    const { tx, org } = ctx, p = await tx.one('SELECT * FROM eval_plans WHERE org_id=$1 AND plan_id=$2', [org.id, i.plan_id])
    if (!p) return notFound()
    const rows = await tx.rows('SELECT * FROM eval_runs WHERE org_id=$1 AND plan_id=$2 ORDER BY env_id, task, arm, repeat, attempt', [org.id, i.plan_id]) as RunRow[]
    const envs = await tx.rows('SELECT e.*, m.alias AS verifier FROM environments e LEFT JOIN memberships m ON m.org_id=e.org_id AND m.user_id=e.verified_by WHERE e.org_id=$1 AND e.env_id=ANY($2) ORDER BY e.env_id', [org.id, p['env_ids']])
    return {
      plan_id: i.plan_id, digest: p['digest'], status: p['status'], stop_reason: p['stop_reason'], exploratory: p['doc'].exploratory === true, primary_comparison: p['doc'].primary_comparison, minimum_units: MIN_UNITS,
      budget: { currency: p['currency'], max_calls: p['max_calls'], used_calls: p['used_calls'], max_cost_minor: p['max_cost_minor'], used_cost_minor: p['used_cost_minor'], held_cost_minor: p['held_cost_minor'], max_minutes: p['max_minutes'], used_minutes: p['used_minutes'] },
      cost_unknown_runs: rows.filter((r) => r.state === 'cost_unknown').map((r) => r.run_id), unreported_runs: rows.filter((r) => r.state === 'reserved').map((r) => r.run_id),
      environments: summarize(planView(p), rows).map((s) => { const e = envs.find((x) => x['env_id'] === s.env_id)!; return { ...s, provider: e['provider'], model: e['model'], model_revision: e['model_revision'], client: e['client'], client_version: e['client_version'], confidence: e['confidence'],
        verified: e['verify_evidence'] ? { by: e['verifier'], at: e['verified_at'].toISOString(), evidence: e['verify_evidence'] } : null } }),
      between_environments: envs.flatMap((a, n) => envs.slice(n + 1).map((b) => differences(a, b))),
    }
  },
})
function differences(a: Row, b: Row) {
  const model = ['provider', 'model', 'model_revision'].some((k) => a[k] !== b[k])
  const changed = [...(model ? ['model'] : []), ...(a['client'] !== b['client'] || a['client_version'] !== b['client_version'] ? ['client'] : []), ...(a['tools_digest'] !== b['tools_digest'] ? ['tools'] : []), ...(a['config_digest'] !== b['config_digest'] ? ['config'] : [])]
  const unknown = KEY_PARTS.some((k) => !a[k] || !b[k]), single = changed.length === 1 && !unknown
  return { from: a['env_id'], to: b['env_id'], changed, reading: single ? 'single_change' : 'combination_only', message: single ? '两个环境只有一处不同。' : '两个环境有多处不同或信息不完整，只能描述组合差异，不能归因于模型。' }
}

// ---- decisions ----
const recordAdaptationDecision = defineOp({
  name: 'record_adaptation_decision', title: '记录适配处置',
  description: 'Record what to do with one capability version for one task scope in one environment. The service recomputes the evidence from plan_id and reviews; if it is not enough the record becomes retest and keeps what was asked, with reasons. quarantine blocks recommendation there at once and is open to every maintainer; the rest belongs to the assigned maintainer or an owner. It never changes which version is recommended or who can see it: use set_default afterwards, which a person must confirm. retire applies to one environment only and keeps history.',
  scope: 'org', ...keepers, write: true, sensitive: true, allowWhenPaused: true,
  input: object({ capability: versionRef, task_scope: { type: 'string', minLength: 1, maxLength: 80 }, env_id: id, disposition: { enum: ['keep', 'simplify', 'rebuild', 'retire', 'quarantine', 'retest'] }, plan_id: id, reason: { type: 'string', minLength: 2, maxLength: 1000 } }, ['capability', 'task_scope', 'env_id', 'disposition', 'reason']),
  handler: async (ctx: Ctx, i: { capability: string; task_scope: string; env_id: string; disposition: Change | 'quarantine' | 'retest'; plan_id?: string; reason: string }) => {
    const { tx, org } = ctx, cap = refOf(i.capability), want = i.disposition, planId = i.plan_id ?? null
    if (want !== 'quarantine') await refuseWhenPaused(tx, org.id)
    if (!substantive(i.reason)) fail('INVALID', '请写明处置理由。')
    if (scan(i.reason).length) fail('SENSITIVE_CONTENT', '理由里含有不应上传的内容。')
    await capabilityVersion(ctx, cap.id, cap.revision)
    if (want !== 'quarantine') await requireMaintainer(ctx, 'capability', cap.id)
    const env = await environment(ctx, i.env_id)
    await tx.lock(`adaptation:${org.id}:${i.capability}:${i.env_id}`)
    if (planId && !await tx.one('SELECT 1 FROM eval_plans WHERE org_id=$1 AND plan_id=$2', [org.id, planId])) return notFound()
    if (want === 'quarantine') {
      const q = await quarantine(ctx, cap, i.env_id, i.task_scope === ANY_ENV ? null : i.task_scope, i.reason, planId ? { plan_id: planId } : {})
      await tx.run(`UPDATE issues SET confirmed_at=$5 WHERE org_id=$1 AND target_type='capability' AND target_id=$2 AND target_rev=$3 AND env_id=$4 AND severity='critical' AND status<>'closed' AND confirmed_at IS NULL`, [org.id, cap.id, cap.revision, i.env_id, ctx.now])
      return { decision_id: q.decisionId, disposition: want, requested: want, downgraded_because: [], state: 'quarantined', defaults_suspended: q.suspended, default_changed: false, message: '已立即停止在这个环境中推荐。重新独立复验后才能恢复。' }
    }
    const a = want === 'retest' ? null : await assess(ctx, cap, i.task_scope, env, want, planId)
    const disposition = !a || a.verdict !== 'ELIGIBLE_FOR_MANUAL_DECISION' ? 'retest' : want
    const evidence: Record<string, Json> = a ? { ...a.evidence, verdict: a.verdict, reasons: a.reasons } : planId ? { plan_id: planId } : {}
    const decisionId = await recordDecision(ctx, { cap, taskScope: i.task_scope, envId: i.env_id, disposition, requested: want, planId, evidence, reason: i.reason })
    // Only a successful re-review leaves quarantine; any other record keeps it blocked.
    const passed = disposition === 'keep' || disposition === 'simplify', state = passed ? 'verified' : (await currentState(ctx, cap, i.task_scope, i.env_id))?.['state'] === 'quarantined' ? 'quarantined' : disposition === 'retire' ? 'retired' : 'retest'
    await setState(ctx, cap, i.task_scope, i.env_id, state)
    await ctx.audit('adaptation.decided', `capability:${text(cap)}`, { decision_id: decisionId, env_id: i.env_id, disposition, requested: want })
    // Whoever still has to judge it is not told whether somebody passed it, unless there is a disagreement to settle. The record keeps everything.
    const blind = disposition !== want && !a!.reasons.includes('review_conflict') && (await unjudged(ctx, a!.subjects)).size > 0
    const told = (a?.reasons ?? []).filter((r) => !blind || !['no_independent_review', 'quarantine_needs_new_review'].includes(r))
    return { decision_id: decisionId, disposition, requested: want, verdict: a?.verdict ?? null, downgraded_because: told, state, default_changed: false,
      message: disposition !== want ? `证据不足，已改为待复验${told.length ? `：${told.map((r) => REASON_TEXT[r]).join('、')}` : ''}。${blind ? '你还没有提交自己的独立意见，所以这里不说明他人是否评审过。' : ''}当前推荐不变。` : '已记录，只适用于这个环境。当前推荐不变，需要维护人另行确认才会切换。' }
  },
})

export const evaluationOps: Op[] = [reportModelVersion, verifyEnvironment, publishDelivery, getDelivery, requestEval, reserveRun, recordRun, reconcileCost, evalSummary, recordAdaptationDecision]
