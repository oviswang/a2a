import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { digestOf } from '#core/util.ts'
import { checkTrial, evaluationsOn } from '#domain/evaluation/plan.ts'
import { estimate, mean, shareInterval } from '#domain/evaluation/policy.ts'
import { isKeeper } from '#domain/access.ts'
import { authorsOf, capabilityVersions, nodeRef, requiredNodes } from '../capabilities/graph.ts'
import { statesOf, type Status } from '../capabilities/state.ts'
import { delivered, opportunityRows, proven, provenAt, reused, schedulePublication, selfUse, waiting } from '../business/reuse.ts'
import { clean, displayNames, memberByAlias, method, methodString, parseMethod } from '../business/refs.ts'
import { code, int, label, methodRef, obj, orNull, REVISION, str, when } from '../business/schema.ts'

const KEEPERS = ['maintainer', 'owner'] as const
const COSTS = ['production', 'maintenance', 'confirmation', 'review', 'model', 'infrastructure'] as const
const experiment = async (ctx: Ctx, id: string): Promise<Row> => await ctx.tx.one('SELECT * FROM experiments WHERE org_id=app_org() AND experiment_id=$1', [id]) ?? notFound()
const opportunity = async (ctx: Ctx, e: string, id: string): Promise<Row> => await ctx.tx.one('SELECT * FROM opportunities WHERE org_id=app_org() AND experiment_id=$1 AND opportunity_id=$2 FOR UPDATE', [e, id]) ?? notFound()
/** Same content again is a replay; other content under a used id is refused. */
const replay = (prior: Row | undefined, digest: string): boolean => prior ? prior['digest'] === digest || fail('CONFLICT', '这个编号已登记了不同内容，原记录未改动。') : false

const AFTER_NEW_ARM = 'worked_in_new_arm_first'
/** Taken before any task of such a trial is locked, because one person's tasks in several trials bear on each other. */
const lockWorkModes = (ctx: Ctx): Promise<unknown> => ctx.tx.lock(`work_mode:${ctx.org.id}`)
/** Deadlines only say what was planned. Marks every old-way task that this person really finished after a new-way one of the same class, in whichever trial. */
const markOrder = (ctx: Ctx, o: Row): Promise<unknown> => ctx.tx.run(`WITH t AS (SELECT o.experiment_id, o.opportunity_id, o.arm=x.doc->>'new_arm' AS trained, r.completed_at FROM opportunities o JOIN experiments x USING (org_id,experiment_id) JOIN opportunity_results r USING (org_id,experiment_id,opportunity_id)
    WHERE o.org_id=app_org() AND x.purpose='work_mode' AND o.user_id=$1 AND o.task_class=$2 AND r.completed_at IS NOT NULL)
  UPDATE opportunities o SET contaminated=$3 FROM t WHERE o.org_id=app_org() AND o.experiment_id=t.experiment_id AND o.opportunity_id=t.opportunity_id AND NOT t.trained AND o.contaminated IS NULL AND t.completed_at>(SELECT min(n.completed_at) FROM t n WHERE n.trained)`, [o['user_id'], o['task_class'], AFTER_NEW_ARM])
/** What makes tasks comparable. A stratum nobody filled in is reported as unknown. */
const STRATA = ['experience', 'language', 'market', 'difficulty', 'channel'] as const
const PURPOSES = ['reuse', 'work_mode', 'handoff', 'propagation', 'inheritance'] as const
/** Short codes, so that the same kind of problem is spelled the same way everywhere. */
const issueCodes = { type: 'array', items: str(60, { pattern: '^[a-z0-9][a-z0-9_-]{0,59}$' }), maxItems: 20, uniqueItems: true }

/* ---------- registration ---------- */
interface Plan { permission_ref?: string; stop_rule?: string; primary_comparison?: string; planned_units?: number; minimum_benefit?: number; quality_margin?: number; budget?: Record<string, unknown>; baseline_arm?: string; new_arm?: string; reviewers?: string[] }
interface NewExperiment { experiment_id: string; plan_id?: string; purpose: string; arms: string[]; rule_version: string; observe_from: string; observe_until: string; synthetic?: boolean; plan?: Plan; targets?: { env_id: string; capabilities: string[] } }
/** A real run may not start with an open blank or a zero limit. */
function gaps(i: NewExperiment): string[] {
  const p = i.plan ?? {}, missing: string[] = i.purpose === 'work_mode' && !i.plan_id ? ['plan_id'] : []
  missing.push(...(['permission_ref', 'stop_rule', 'primary_comparison', 'planned_units', 'minimum_benefit', 'quality_margin'] as const).filter((k) => p[k] === undefined))
  return [...missing, ...['max_calls', 'max_cost_minor', 'max_minutes', 'currency'].filter((k) => !p.budget?.[k]).map((k) => `budget.${k}`)]
}
const registerExperiment = defineOp<NewExperiment, unknown>({
  name: 'register_experiment', title: '登记试验', scope: 'org', allow: [...KEEPERS], write: true,
  description: "Fix a trial's purpose, groups, rule version and observation window before anything happens. Unless synthetic is true, the plan must state permission, stop rule, planned units, minimum benefit, quality margin and non-zero budgets. purpose: reuse, work_mode (W0/W1/W2), handoff, propagation, or inheritance: which of the named capabilities have been reviewed again and hold in one new environment; it needs targets and takes no tasks. A real work_mode trial also needs plan_id: register the complete W plan with request_adaptation_eval first; groups, comparison, limits, thresholds and window here must match it. Where the service has real evaluations switched off, there is no such plan and no real work_mode trial. It cannot be edited afterwards.",
  input: obj({
    experiment_id: code, purpose: { type: 'string', enum: [...PURPOSES] }, arms: { type: 'array', items: code, uniqueItems: true, minItems: 1, maxItems: 8 },
    plan_id: { ...code, description: 'work_mode only: the plan returned by request_adaptation_eval for experiment W.' },
    targets: { ...obj({ env_id: { ...code, description: 'The new environment, from report_model_version.' }, capabilities: { type: 'array', items: { ...methodRef, pattern: '^capability:[a-z0-9][a-z0-9._-]*@[1-9][0-9]{0,8}$' }, uniqueItems: true, minItems: 1, maxItems: 200 } }, ['env_id', 'capabilities']), description: 'inheritance only: every capability version that has to be reviewed again there. All of them stay in the denominator.' },
    rule_version: code, observe_from: when, observe_until: when, synthetic: { type: 'boolean', description: 'True for made-up practice data. Such results never count as contributions.' },
    plan: obj({ permission_ref: code, stop_rule: str(500), primary_comparison: { ...str(300), description: 'For work_mode new arm minus baseline, e.g. W2-W1.' }, planned_units: { ...int(1, 100_000), description: 'Number of independent works over all groups.' }, minimum_benefit: { type: 'number', exclusiveMinimum: 0, maximum: 1, description: 'Smallest cost reduction per delivered piece worth having, as a fraction, e.g. 0.15.' },
      quality_margin: { type: 'number', minimum: 0, maximum: 1, description: 'Largest acceptable drop in the share of tasks delivered, as a fraction.' },
      budget: obj({ max_calls: int(0, 1e9), max_cost_minor: int(0, 1e12), max_minutes: int(0, 1e9), currency: str(3, { pattern: '^[A-Z]{3}$' }) }), baseline_arm: code, new_arm: code,
      reviewers: { type: 'array', items: label, maxItems: 50, uniqueItems: true, description: 'Aliases of members asked to judge results.' } }),
  }, ['experiment_id', 'purpose', 'arms', 'rule_version', 'observe_from', 'observe_until']),
  handler: async (ctx, i) => {
    clean(i.plan)
    const digest = digestOf(i), plan = i.plan ?? {}
    await ctx.tx.lock(`experiment:${ctx.org.id}:${i.experiment_id}`)
    if (replay(await ctx.tx.one('SELECT digest FROM experiments WHERE org_id=app_org() AND experiment_id=$1', [i.experiment_id]), digest)) return { experiment_id: i.experiment_id, status: 'already_registered' }
    if (new Date(i.observe_until) <= ctx.now || new Date(i.observe_from) >= new Date(i.observe_until)) fail('INVALID', '观察窗口须在今后结束，且结束晚于开始。')
    if (i.purpose === 'work_mode' && !i.synthetic && !i.plan_id) evaluationsOn(ctx.env)      // the plan it is about to be asked for cannot be had here
    const missing = i.synthetic ? [] : gaps(i)
    if (missing.length) fail('NOT_READY', '试验方案还没有填完整，不能开始真实运行。', { missing })
    if (i.purpose === 'work_mode' && !(plan.baseline_arm && plan.new_arm && plan.baseline_arm !== plan.new_arm && i.arms.includes(plan.baseline_arm) && i.arms.includes(plan.new_arm))) fail('INVALID', '请写明对照组和新做法所在的组。')
    if ((i.purpose === 'inheritance') !== !!i.targets) fail('INVALID', i.targets ? '只有新环境复验试验需要列出能力清单。' : '请写明新环境和应复验的能力版本。')
    if (i.targets) {
      if (!await ctx.tx.one('SELECT 1 FROM environments WHERE org_id=app_org() AND env_id=$1', [i.targets.env_id])) return notFound()
      for (const ref of i.targets.capabilities) await method(ctx, ref, 'can_see')
    }
    if (i.plan_id) {
      if (i.purpose !== 'work_mode') fail('INVALID', '只有工作方式试验需要引用评测计划。')
      await checkTrial(ctx, i.plan_id, { arms: i.arms, from: i.observe_from, until: i.observe_until, plan })
    }
    const reviewers: string[] = []
    for (const a of plan.reviewers ?? []) reviewers.push(await memberByAlias(ctx, a))
    await ctx.tx.run('INSERT INTO experiments(org_id,experiment_id,purpose,arms,rule_version,observe_from,observe_until,synthetic,doc,digest,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [ctx.org.id, i.experiment_id, i.purpose, i.arms, i.rule_version, new Date(i.observe_from), new Date(i.observe_until), i.synthetic ?? false, { ...plan, reviewers, ...(i.plan_id ? { plan_id: i.plan_id } : {}), ...(i.targets ? { targets: i.targets } : {}) }, digest, ctx.user.id, ctx.now])
    return { experiment_id: i.experiment_id, status: 'registered', digest }
  },
})

interface NewOpportunity { experiment_id: string; opportunity_id: string; arm: string; user: string; method?: string; sample_alias: string; task_class: string; deadline: string; strata?: Partial<Record<typeof STRATA[number], string>>; risk_types?: string[] }
const registerOpportunity = defineOp<NewOpportunity, unknown>({
  name: 'register_opportunity', title: '登记任务机会', scope: 'org', allow: [...KEEPERS], write: true,
  description: "Register one task a named member will do, before any result of the trial exists. Fixes group, sample, deadline and, where the group uses one, the exact version. The method's author is looked up, not taken from input. Fill in strata now, because a registration cannot be changed: they are how groups are compared like with like. Use a different sample of the same difficulty in each group. Everything registered stays in the denominator, except an author using their own method, which is listed apart.",
  input: obj({ experiment_id: code, opportunity_id: code, arm: code, user: { ...label, description: 'Alias of the member who will do the task.' }, method: methodRef, sample_alias: label, task_class: code, deadline: when,
    strata: { ...obj({ experience: { ...label, description: 'How experienced the member is, e.g. new or senior.' }, language: label, market: label, difficulty: label, channel: label }), description: 'Whatever is known. Anything left out is shown as unknown.' },
    risk_types: { ...issueCodes, description: 'Codes of problems already on record, see list_issues, that this task could run into. An empty list says there are none; leave it out if nobody looked.' } },
    ['experiment_id', 'opportunity_id', 'arm', 'user', 'sample_alias', 'task_class', 'deadline']),
  handler: async (ctx, i) => {
    clean({ sample: i.sample_alias, strata: i.strata })
    await ctx.tx.lock(`experiment:${ctx.org.id}:${i.experiment_id}`)
    const e = await experiment(ctx, i.experiment_id), digest = digestOf(i), deadline = new Date(i.deadline)
    if (e['purpose'] === 'work_mode') await lockWorkModes(ctx)
    if (replay(await ctx.tx.one('SELECT digest FROM opportunities WHERE org_id=app_org() AND experiment_id=$1 AND opportunity_id=$2', [i.experiment_id, i.opportunity_id]), digest)) return { opportunity_id: i.opportunity_id, status: 'already_registered' }
    if (await ctx.tx.one('SELECT 1 FROM opportunity_results WHERE org_id=app_org() AND experiment_id=$1 LIMIT 1', [i.experiment_id])) fail('PRECONDITION', '已经有结果，不能再增加任务。')
    if (e['purpose'] === 'inheritance') fail('INVALID', '新环境复验按能力清单直接核对，不登记任务。')
    if (!e['arms'].includes(i.arm)) fail('INVALID', '试验中没有这个组。')
    if (deadline <= ctx.now || deadline > e['observe_until']) fail('INVALID', '截止时间须在今后，且不晚于观察窗口结束。')
    if (['handoff', 'propagation'].includes(e['purpose']) && !i.method) fail('INVALID', '请写明要交接的固定版本。')
    const m = i.method ? await method(ctx, i.method, 'can_see') : null, user = await memberByAlias(ctx, i.user)
    if (await ctx.tx.one('SELECT 1 FROM opportunities WHERE org_id=app_org() AND experiment_id=$1 AND user_id=$2 AND sample_alias=$3', [i.experiment_id, user, i.sample_alias])) fail('CONFLICT', '同一人不能重复处理同一个样本。')
    // Whoever works the new way first carries it into a later comparison task of the same class.
    const newArm = e['purpose'] === 'work_mode' && i.arm === e['doc'].new_arm
    const trained = e['purpose'] === 'work_mode' && !newArm && await ctx.tx.one(`SELECT 1 FROM opportunities o JOIN experiments x USING (org_id,experiment_id)
      WHERE o.org_id=app_org() AND x.purpose='work_mode' AND o.arm=x.doc->>'new_arm' AND o.user_id=$1 AND o.task_class=$2 AND o.deadline<=$3`, [user, i.task_class, deadline])
    const contaminated = trained ? AFTER_NEW_ARM : null
    if (newArm) await ctx.tx.run(`UPDATE opportunities o SET contaminated=$4 FROM experiments x WHERE o.org_id=app_org() AND x.org_id=o.org_id AND x.experiment_id=o.experiment_id AND x.purpose='work_mode' AND o.arm<>x.doc->>'new_arm' AND o.user_id=$1 AND o.task_class=$2 AND o.deadline>=$3 AND o.contaminated IS NULL
      AND NOT EXISTS (SELECT 1 FROM opportunity_results r WHERE r.org_id=o.org_id AND r.experiment_id=o.experiment_id AND r.opportunity_id=o.opportunity_id)`, [user, i.task_class, deadline, AFTER_NEW_ARM])      // what is finished came before
    await ctx.tx.run(`INSERT INTO opportunities(org_id,experiment_id,opportunity_id,arm,author_id,user_id,method_ref,sample_alias,task_class,deadline,digest,contaminated,created_by,created_at,strata,risk_types) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [ctx.org.id, i.experiment_id, i.opportunity_id, i.arm, m?.authorId ?? null, user, m?.ref ?? null, i.sample_alias, i.task_class, deadline, digest, contaminated, ctx.user.id, ctx.now, i.strata ?? {}, i.risk_types ?? null])
    const elsewhere = await ctx.tx.one('SELECT 1 FROM opportunities WHERE org_id=app_org() AND experiment_id=$1 AND sample_alias=$2 AND arm<>$3 LIMIT 1', [i.experiment_id, i.sample_alias, i.arm])
    return { opportunity_id: i.opportunity_id, status: 'registered', counts_in_denominator: m?.authorId !== user, contaminated, strata_missing: STRATA.filter((k) => !i.strata?.[k]),
      notices: elsewhere ? ['同一个样本也登记在另一组。各组应使用难度相同的不同样本，否则后做的人可能受前面结果影响。'] : [] }
  },
})

const markContamination = defineOp<{ experiment_id: string; opportunity_id: string; reason: string }, unknown>({
  name: 'mark_contamination', title: '标记样本污染', scope: 'org', allow: [...KEEPERS], write: true,
  description: 'Flag a registered task whose comparison is no longer clean, for example a member trained in W2 returning to W1 for similar work. The original group is kept and the main result still includes it; the summary adds a separate sensitivity analysis without it. Cannot be undone, so the person approves it on the trusted page.',
  input: obj({ experiment_id: code, opportunity_id: code, reason: str(300) }, ['experiment_id', 'opportunity_id', 'reason']),
  confirmSometimes: true,
  confirm: async (ctx, i) => {
    clean(i.reason)
    const o = await opportunity(ctx, i.experiment_id, i.opportunity_id)
    return o['contaminated'] !== null ? null : { preview: { 试点任务: i.opportunity_id, 理由: i.reason, 说明: '确认后标为受到影响，不能取消。原来的分组和结果都保留。' } }
  },
  handler: async (ctx, i) => {
    clean(i.reason)
    const o = await opportunity(ctx, i.experiment_id, i.opportunity_id)
    if (o['contaminated'] !== null && o['contaminated'] !== i.reason) fail('CONFLICT', '已有污染标记，原因未改动。')
    await ctx.tx.run('UPDATE opportunities SET contaminated=$3 WHERE org_id=app_org() AND experiment_id=$1 AND opportunity_id=$2', [i.experiment_id, i.opportunity_id, i.reason])
    await ctx.audit('pilot.contaminated', `${i.experiment_id}/${i.opportunity_id}`)
    return { opportunity_id: i.opportunity_id, arm: o['arm'], contaminated: i.reason }
  },
})

/* ---------- results ---------- */
interface NewResult { experiment_id: string; opportunity_id: string; outcome: string; author_help: boolean; completed_at?: string; blind?: boolean; use_id?: string; method_used?: string
  minutes?: number; review_minutes?: number; rework_minutes?: number; confirmation_minutes?: number; evaluation_minutes?: number; maintenance_minutes?: number; issue_types_seen?: string[]; cost_minor?: number; currency?: string; hard_failure?: boolean; reason?: string }
const minutes = orNull({ type: 'number', minimum: 0, maximum: 1_000_000 })
const recordResult = defineOp<NewResult, unknown>({
  name: 'record_result', title: '登记任务结果', scope: 'org', write: true,
  description: "Record the single final result of a registered task. 'passed' can only be recorded by the reviewer personally, signed in as themselves, and the reviewer may be neither the method's author nor the person who did the task. The person who did it may record timeout, abandoned, refused, not_found or failed; refused means that the person or the client declined the task. Nobody judges the same sample twice in one trial: ask another reviewer. Leave out minutes that are unknown, never send 0 for them. Say honestly if the author helped. Show the person the exact reason and send it only once they said yes. If it did not succeed, begin reason with not_triggered (nothing was looked up), wrong_kind, not_found, version_unusable, misused (only for the independent reviewer to say), receipt_missing or unknown. What was looked up is seen on the person's own screen, with their consent, never asked from the service. A task without a result still counts as not completed.",
  input: obj({
    experiment_id: code, opportunity_id: code, outcome: { type: 'string', enum: ['passed', 'failed', 'timeout', 'abandoned', 'refused', 'not_found'] }, author_help: { type: 'boolean' },
    completed_at: { ...when, description: 'When the work was finished. Required for passed. Lateness is decided by the server.' }, blind: { type: 'boolean', description: 'True if the reviewer judged without knowing the group.' },
    use_id: { ...code, description: 'From report_use, if the member reported the use. It fixes which version was used.' }, method_used: methodRef,
    minutes: { ...minutes, description: 'Making the piece, without rework.' }, review_minutes: minutes, rework_minutes: { ...minutes, description: 'Correcting it after review.' }, confirmation_minutes: { ...minutes, description: 'Human checks along the way.' }, evaluation_minutes: minutes, maintenance_minutes: minutes,
    issue_types_seen: { ...issueCodes, description: 'Which of the risk_types of this task really occurred. An empty list says none did; leave it out if nobody looked.' }, cost_minor: orNull(int(0, 1e12)), currency: str(3, { pattern: '^[A-Z]{3}$' }), hard_failure: { type: 'boolean' }, reason: str(500),
  }, ['experiment_id', 'opportunity_id', 'outcome', 'author_help']),
  handler: async (ctx, i) => {
    const { tx } = ctx, me = ctx.user.id
    await tx.lock(`experiment:${ctx.org.id}:${i.experiment_id}`)
    const e = await experiment(ctx, i.experiment_id)
    if (e['purpose'] === 'work_mode') await lockWorkModes(ctx)
    const o = await opportunity(ctx, i.experiment_id, i.opportunity_id), digest = digestOf({ ...i, by: me })
    const doer = o['user_id'] === me
    if (!doer && !isKeeper(ctx) && !(e['doc'].reviewers ?? []).includes(me)) return notFound()
    clean(i.reason)
    if (replay(await tx.one('SELECT digest FROM opportunity_results WHERE org_id=app_org() AND experiment_id=$1 AND opportunity_id=$2', [i.experiment_id, i.opportunity_id]), digest)) return { opportunity_id: i.opportunity_id, status: 'already_recorded' }

    let used = i.method_used ?? null
    if (i.use_id) {
      const u = await tx.one('SELECT * FROM uses WHERE org_id=app_org() AND use_id=$1', [i.use_id])
      if (!u || u['user_id'] !== o['user_id']) return notFound()
      const actual = methodString(u['ref_type'], u['ref_id'], u['ref_rev'])
      if (used && used !== actual) fail('CONFLICT', '采用记录中的版本与填写的版本不一致。')
      if (u['created_at'] < o['created_at']) fail('PRECONDITION', '这次采用发生在任务登记之前，不能计入。')
      // A use that was reported through two connections is one use, whichever of its records is named.
      if (await tx.one('SELECT 1 FROM opportunity_results r JOIN uses x USING (org_id,use_id) WHERE r.org_id=app_org() AND coalesce(x.repeat_of,x.use_id)=$1', [u['repeat_of'] ?? i.use_id])) fail('CONFLICT', '这次采用已用于另一个任务。')
      used = actual
    }
    const done = i.completed_at ? new Date(i.completed_at) : null
    if (done && (done > ctx.now || done < o['created_at'])) fail('INVALID', '完成时间须在任务登记之后，且不晚于现在。')
    // Independence is read from who is signed in, never from a name in the request.
    let independent = !doer && o['author_id'] !== me
    // A method is made of parts; whoever wrote one of them is not an outside judge of the whole.
    if (independent && o['method_ref']) independent = !(await authorsOf(tx, await requiredNodes(tx, [parseMethod(o['method_ref'])]))).has(me)
    if (i.outcome === 'passed') {
      if (!independent) fail('PRECONDITION', '通过结论须由作者和完成人之外的评审本人登记。')
      if (!done) fail('INVALID', '请填写完成时间。')
      if (i.hard_failure) fail('INVALID', '出现关键失败时不能登记为通过。')
    }
    if (i.issue_types_seen && !o['risk_types'] || i.issue_types_seen?.some((t) => !o['risk_types'].includes(t))) fail('INVALID', '只能填写任务登记时列出的问题类型。')
    // A second look at a sample is coloured by the first, whichever group it is in.
    if (independent && ['passed', 'failed'].includes(i.outcome) && await tx.one(`SELECT 1 FROM opportunity_results r JOIN opportunities x USING (org_id,experiment_id,opportunity_id)
      WHERE r.org_id=app_org() AND r.experiment_id=$1 AND r.reviewer_id=$2 AND r.outcome IN ('passed','failed') AND x.sample_alias=$3`, [i.experiment_id, me, o['sample_alias']])) fail('CONFLICT', '你已评审过这个样本，请换一位评审人。')
    if (i.cost_minor != null && !i.currency) fail('INVALID', '填写费用时请写明币种。')
    await tx.run(`INSERT INTO opportunity_results(org_id,experiment_id,opportunity_id,outcome,author_help,on_time,blind,reviewer_id,method_used,use_id,minutes,review_minutes,maintenance_minutes,cost_minor,currency,hard_failure,reason,digest,recorded_by,recorded_at,completed_at,rework_minutes,confirmation_minutes,evaluation_minutes,issue_types_seen)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
      [ctx.org.id, i.experiment_id, i.opportunity_id, i.outcome, i.author_help, done !== null && done <= o['deadline'], i.blind ?? false, independent ? me : null, used, i.use_id ?? null,
        i.minutes ?? null, i.review_minutes ?? null, i.maintenance_minutes ?? null, i.cost_minor ?? null, i.currency ?? null, i.hard_failure ?? false, i.reason ?? null, digest, me, ctx.now,
        done, i.rework_minutes ?? null, i.confirmation_minutes ?? null, i.evaluation_minutes ?? null, i.issue_types_seen ?? null])
    if (done && e['purpose'] === 'work_mode') await markOrder(ctx, o)
    if (i.outcome === 'passed' && i.use_id) await schedulePublication(tx, ctx.org.id, ctx.now)
    return { opportunity_id: i.opportunity_id, status: 'recorded', on_time: done !== null && done <= o['deadline'], reviewed_by_caller: independent }
  },
})
const recordPilotCost = defineOp<{ experiment_id: string; arm: string; kind: string; amount_minor: number; currency: string; source: string; window: { from: string; to: string }; revision?: number }, unknown>({
  name: 'record_pilot_cost', title: '登记试验成本', scope: 'org', allow: [...KEEPERS], write: true,
  description: "Record one group's total cost of one kind over the trial window, in integer minor units, from a named ledger. Kinds: production, maintenance, confirmation, review, model, infrastructure. If a kind truly cost nothing, record 0; anything not recorded is reported as missing and blocks any net benefit figure. Correct with a higher revision.",
  input: obj({ experiment_id: code, arm: code, kind: { type: 'string', enum: [...COSTS] }, amount_minor: int(0, 1e12), currency: str(3, { pattern: '^[A-Z]{3}$' }), source: code, window: obj({ from: when, to: when }, ['from', 'to']), revision: REVISION },
    ['experiment_id', 'arm', 'kind', 'amount_minor', 'currency', 'source', 'window']),
  handler: async (ctx, i) => {
    const e = await experiment(ctx, i.experiment_id), revision = i.revision ?? 1, digest = digestOf({ ...i, revision })
    if (!e['arms'].includes(i.arm)) fail('INVALID', '试验中没有这个组。')
    await ctx.tx.lock(`cost:${ctx.org.id}:${i.experiment_id}:${i.arm}:${i.kind}`)
    const past = await ctx.tx.rows('SELECT revision, digest FROM pilot_costs WHERE org_id=app_org() AND experiment_id=$1 AND arm=$2 AND kind=$3 ORDER BY revision DESC', [i.experiment_id, i.arm, i.kind])
    if (replay(past.find((p) => p['revision'] === revision), digest)) return { status: 'already_recorded', revision }
    if (past[0] && revision < past[0]['revision']) fail('CONFLICT', '已有更新的修订，不能补写旧修订。')
    await ctx.tx.run('INSERT INTO pilot_costs(org_id,experiment_id,arm,kind,revision,amount_minor,currency,source,window_from,window_to,digest,recorded_by,recorded_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [ctx.org.id, i.experiment_id, i.arm, i.kind, revision, i.amount_minor, i.currency, i.source, new Date(i.window.from), new Date(i.window.to), digest, ctx.user.id, ctx.now])
    return { status: past.length ? 'corrected' : 'recorded', revision }
  },
})

/* ---------- reports ---------- */
const ratio = (numerator: number, denominator: number) => ({ passed: numerator, total: denominator, rate: denominator ? numerator / denominator : null })
const count = (rows: Row[], f: (r: Row) => unknown): number => rows.filter((r) => f(r)).length
const rates = (rows: Row[]) => {
  const fixed = rows.filter((r) => r['method_ref'] !== null)
  return { delivery: ratio(count(rows, delivered), rows.length), reuse: fixed.length || !rows.length ? ratio(count(fixed, reused), fixed.length) : null }
}
/** Independent works behind these tasks. Several people on one sample still make one work. */
const works = (rows: Row[]): number => new Set(rows.map((r) => r['sample_alias'])).size
function groupBy<K>(rows: Row[], key: (r: Row) => K): Map<K, Row[]> {
  const out = new Map<K, Row[]>()
  for (const r of rows) out.set(key(r), [...out.get(key(r)) ?? [], r])
  return out
}
const spread = (r: { rate: number | null }, rows: Row[]) => shareInterval(r.rate, works(rows))
const uncertainty = (rows: Row[]) => { const x = rates(rows); return { delivery: spread(x.delivery, rows), reuse: x.reuse && spread(x.reuse, rows.filter((r) => r['method_ref'] !== null)) } }
const strataOf = (rows: Row[]) => Object.fromEntries(STRATA.map((k) => {
  const by = groupBy(rows, (r): string | null => r['strata'][k] ?? null)
  return [k, [...by].map(([value, xs]) => ({ value, tasks: xs.length, delivered: count(xs, delivered) })).sort((a, b) => a.value === null ? 1 : b.value === null ? -1 : a.value < b.value ? -1 : 1)]
}))
/** Tasks where a known kind of problem came back, over the tasks where it could. Each task counts once, however many kinds occurred. */
function repeats(rows: Row[]) {
  const risky = rows.filter((r) => r['risk_types']?.length), hit = count(risky, (r) => r['issue_types_seen']?.length), unknown = count(risky, (r) => r['issue_types_seen'] === null)
  const rate = risky.length && !unknown ? hit / risky.length : null
  return { numerator: hit, denominator: risky.length, unknown, rate, uncertainty: spread({ rate }, risky), risk_not_stated: count(rows, (r) => r['risk_types'] === null) }
}
/** Review and rework of the whole group, spread over every assigned task. Unknown while any task is unknown. */
function burden(rows: Row[]) {
  const of = (r: Row): number | null => r['review_minutes'] === null || r['rework_minutes'] === null ? null : r['review_minutes'] + r['rework_minutes'], unknown = count(rows, (r) => of(r) === null)
  const per = rows.length && !unknown ? mean(rows.map((r) => of(r)!)) : null, e = per === null ? null : estimate([...groupBy(rows, (r) => r['sample_alias']).values()].map((xs) => mean(xs.map((r) => of(r)!))!))
  return { known_minutes: rows.reduce((a, r) => a + (r['review_minutes'] ?? 0) + (r['rework_minutes'] ?? 0), 0), assigned_tasks: rows.length, unknown_tasks: unknown, minutes_per_task: per,
    uncertainty: e && e.low !== null ? { units: e.n, low: Math.max(0, per! - (e.mean! - e.low)), high: per! + (e.high! - e.mean!) } : null }
}
/** Which model and client each group really worked with, as far as uses were reported. */
const environmentsOf = (rows: Row[], known: Map<string | null, Row>) => [...groupBy(rows, (r): string | null => r['used_env'] ?? null)]
  .map(([env, xs]) => ({ env_id: env, model: known.get(env)?.['model'] ?? null, client: known.get(env)?.['client'] ?? null, tasks: xs.length })).sort((a, b) => b.tasks - a.tasks)
/** One reason per registered task that did not succeed, so the parts add up to the denominator. */
const shortfall = (r: Row): string => r['outcome'] === null ? 'no_result' : r['outcome'] !== 'passed' ? r['outcome'] : r['author_help'] ? 'author_helped' : !r['on_time'] ? 'late'
  : r['linked'] && r['receipt'] !== 'accepted' ? 'receipt_not_accepted' : !delivered(r) ? 'not_independently_reviewed' : waiting(r) ? 'trial_use' : 'other_version'
const effort = (rows: Row[]) => {
  const cost: Record<string, number> = {}
  for (const r of rows) if (r['cost_minor'] !== null) cost[r['currency']] = (cost[r['currency']] ?? 0) + r['cost_minor']
  return { ...Object.fromEntries((['minutes', 'review_minutes', 'rework_minutes', 'confirmation_minutes', 'evaluation_minutes', 'maintenance_minutes'] as const).map((k) =>
    [k, { known: rows.reduce((a, r) => a + (r[k] ?? 0), 0), unknown_tasks: count(rows, (r) => r[k] === null) }])),
    cost_minor: { known_by_currency: cost, unknown_tasks: count(rows, (r) => r['cost_minor'] === null) } }
}
const window = (e: Row, now: Date) => ({ from: e['observe_from'].toISOString(), until: e['observe_until'].toISOString(), closed: e['observe_until'] <= now })

const pilotSummary = defineOp<{ experiment_id: string; arm?: string }, unknown>({
  name: 'pilot_summary', title: '查看试点结果', scope: 'org', allow: [...KEEPERS], write: false,
  description: "Per group: registered tasks by members other than the author, how many were delivered independently, and how many used exactly the fixed version. Those two are internal review results. proven_reuse also requires a reported use whose delivery the business system accepted; its rate is null until there is one. Failures, timeouts and missing results stay in the denominator; an empty group gives null. Lists reasons, unknown effort, how the tasks are spread over the registered strata, which environments were really used, how many verdicts were blind, how often a known kind of problem came back, and review plus rework minutes per assigned task. Each rate comes with a 95% interval over independent works, and is null when it cannot be worked out. If tasks were flagged as contaminated, a separate analysis without them is added. It does not show cause, commercial value or whether to expand the trial; a person decides that.",
  input: obj({ experiment_id: code, arm: code }, ['experiment_id']),
  handler: async (ctx, i) => {
    const e = await experiment(ctx, i.experiment_id)
    if (e['purpose'] === 'inheritance') fail('PRECONDITION', '新环境复验请查看学习指标。')
    if (i.arm && !e['arms'].includes(i.arm)) fail('INVALID', '试验中没有这个组。')
    const all = await opportunityRows(ctx.tx, ctx.now, { experiment: i.experiment_id })
    const environments = new Map((await ctx.tx.rows('SELECT env_id, model, client FROM environments WHERE org_id=app_org() AND env_id=ANY($1)', [all.map((r) => r['used_env'])])).map((x): [string | null, Row] => [x['env_id'], x]))
    const arms = (i.arm ? [i.arm] : e['arms'] as string[]).map((arm) => {
      const mine = all.filter((r) => r['arm'] === arm), rows = mine.filter((r) => !selfUse(r)), dirty = rows.filter((r) => r['contaminated'] !== null), clear = rows.filter((r) => r['contaminated'] === null)
      const reasons: Record<string, number> = {}
      for (const r of rows) if (r['method_ref'] === null ? !delivered(r) : !reused(r)) reasons[shortfall(r)] = (reasons[shortfall(r)] ?? 0) + 1
      const withReceipt = rows.filter((r) => r['linked']), fixed = rows.filter((r) => r['method_ref'] !== null), confirmed = ratio(count(fixed, proven), fixed.length)
      const provenReuse = { ...confirmed, rate: withReceipt.some((r) => r['receipt'] === 'accepted') ? confirmed.rate : null }, judged = rows.filter((r) => r['reviewer_id'] !== null), blind = count(judged, (r) => r['blind'])
      const receipts = { accepted: count(withReceipt, (r) => r['receipt'] === 'accepted'), linked: withReceipt.length, unknown: rows.length - withReceipt.length, rate: withReceipt.length ? count(withReceipt, (r) => r['receipt'] === 'accepted') / withReceipt.length : null }
      return {
        arm, basis: 'internal_review', ...rates(rows), proven_reuse: provenReuse, uncertainty: { ...uncertainty(rows), proven_reuse: spread(provenReuse, fixed), business_receipts: spread(receipts, withReceipt) }, not_counted: reasons, author_self_use_excluded: mine.length - rows.length, people: new Set(rows.map((r) => r['user_id'])).size, effort: effort(rows), review_and_rework: burden(rows), repeated_problems: repeats(rows),
        reviews: { blind, not_blind: judged.length - blind }, strata: strataOf(rows), environments: environmentsOf(rows, environments),
        contamination: { flagged: dirty.length, reasons: because(dirty) },
        ...(dirty.length ? { sensitivity_without_flagged: rates(clear), sensitivity_uncertainty: uncertainty(clear) } : {}),
        business_receipts: receipts,
      }
    })
    const receipts = arms.some((a) => a.business_receipts.linked > 0)
    return {
      experiment_id: i.experiment_id, purpose: e['purpose'], synthetic: e['synthetic'], rule_version: e['rule_version'], window: window(e, ctx.now), arms,
      commercial_conclusion: null, expand_automatically: false,
      limits: [...(receipts ? [] : ['只有内部评审，没有业务验收回执，不能推断商业收益。']), ...(arms.some((a) => a.reviews.not_blind > 0) ? ['有结论不是盲评，评审人可能受组别影响。'] : []), '样本少时只用于决定下一轮验证。是否扩大试点由人决定。', '差异可能来自人员、样本或模型变化，不能据此断定原因。'],
    }
  },
})

const HOUR = 3_600_000
/** Unfinished items rank after every finished one, so the middle is known once more than half are done. */
function median(done: number[], total: number): { median_hours: number | null; median_text: string } {
  const xs = done.toSorted((a, b) => a - b), mid = (total - 1) / 2, m = xs.length * 2 > total ? (xs[Math.floor(mid)]! + xs[Math.ceil(mid)]!) / 2 : null
  return { median_hours: m, median_text: m === null ? '未达到' : `${Math.round(m * 10) / 10} 小时` }
}
const cutOff = (ctx: Ctx, e: Row): Date => e['observe_until'] < ctx.now ? e['observe_until'] : ctx.now
async function propagation(ctx: Ctx, e: Row, rows: Row[]) {
  const cut = cutOff(ctx, e), refs = [...new Set(rows.map((r) => r['method_ref'] as string))]
  // A version row is written when its proposal is accepted, so that is where the clock starts.
  const started = new Map((await ctx.tx.rows(`SELECT 'asset:'||asset_id||'@'||revision AS ref, created_at FROM asset_versions WHERE org_id=app_org()
    UNION ALL SELECT 'capability:'||capability_id||'@'||revision, created_at FROM capability_versions WHERE org_id=app_org()`)).map((r): [string, Date] => [r['ref'], r['created_at']]))
  const names = await displayNames(ctx, refs), hours = (ref: string, end: Date) => Math.max(0, end.getTime() - started.get(ref)!.getTime()) / HOUR
  const items = refs.map((ref) => {
    const first = rows.filter((r) => r['method_ref'] === ref && proven(r)).map(provenAt).filter((d) => d <= cut).sort((a, b) => a.getTime() - b.getTime())[0]
    return { method: names.get(ref), hours: first ? hours(ref, first) : null, observed_hours: hours(ref, cut) }
  })
  const done = items.filter((x) => x.hours !== null).map((x) => x.hours!), n = items.length
  return { kind: 'propagation_time', total: n, completed: done.length, incomplete: n - done.length, cut_off: cut.toISOString(), ...median(done, n), items,
    note: '未完成的经验保留到截止时间，不只看已成功的部分。' }
}

/** Why tasks were marked as contaminated, each reason once: for whoever reads that some were. */
const because = (rows: Row[]): string[] => [...new Set(rows.flatMap((r) => (r['contaminated'] === null ? [] : [r['contaminated'] as string])))]

/** Every preregistered capability is in the denominator, including those never tried. It passes when every task registered for it did: mixed results do not, and a task nobody reports leaves it untested. */
async function handoff(ctx: Ctx, e: Row, rows: Row[]) {
  const by: Record<'passed' | 'failed' | 'untested', string[]> = { passed: [], failed: [], untested: [] }
  for (const ref of new Set(rows.map((r) => r['method_ref'] as string))) {
    const asked = rows.filter((r) => r['method_ref'] === ref && !selfUse(r)), tried = asked.filter((r) => r['outcome'] !== null && r['outcome'] !== 'refused')
    by[!tried.every(reused) ? 'failed' : tried.length && tried.length === asked.length ? 'passed' : 'untested'].push(ref)
  }
  const names = await displayNames(ctx, Object.values(by).flat()), show = (refs: string[]) => refs.map((r) => names.get(r))
  const n = by.passed.length + by.failed.length + by.untested.length, share = ratio(by.passed.length, n)
  return { kind: 'handoff_rate', ...share, uncertainty: shareInterval(share.rate, n), time_to_first_pass: firstPasses(ctx, e, rows.filter((r) => !selfUse(r))), failed: show(by.failed), untested: show(by.untested), contaminated: count(rows, (r) => r['contaminated'] !== null), contaminated_because: because(rows),
    note: `其余 ${n - by.passed.length} 项风险未消除，其中 ${by.failed.length} 项已观察到未通过，${by.untested.length} 项未测。未测不等于依赖原作者。` }
}

/** From being asked to take over to the first result an outside reviewer passed. */
function firstPasses(ctx: Ctx, e: Row, rows: Row[]) {
  const cut = cutOff(ctx, e), groups = [...groupBy(rows, (r) => r['method_ref'] as string).values()], hours: number[] = []
  let undated = 0
  for (const g of groups) {
    const passes = g.filter(reused), start = Math.min(...g.map((r) => r['created_at'].getTime()))
    if (passes.some((r) => r['completed_at'] === null)) { undated++; continue }              // recorded before the time was kept
    const first = Math.min(...passes.map((r) => r['completed_at'].getTime()).filter((t) => t <= cut.getTime()))
    if (Number.isFinite(first)) hours.push((first - start) / HOUR)
  }
  return { total: groups.length, passed: hours.length + undated, not_passed: groups.length - hours.length - undated, passed_at_unknown_time: undated, cut_off: cut.toISOString(),
    timed_out_tasks: count(rows, (r) => r['outcome'] === 'timeout' || r['outcome'] === null && r['deadline'] <= cut), ...(undated ? { median_hours: null, median_text: '未知' } : median(hours, groups.length)) }
}

const HOLDS: Status[] = ['recommended', 'verified', 'ready'], BROKEN: Status[] = ['failed', 'disputed', 'quarantined', 'suspended', 'retired']
/** Every capability on the list is in the denominator. Reviews of the whole version in exactly this environment and within the window count, whatever holds elsewhere. */
async function inheritance(ctx: Ctx, e: Row) {
  const { env_id, capabilities } = e['doc'].targets as { env_id: string; capabilities: string[] }, by: Record<'passed' | 'failed' | 'untested', string[]> = { passed: [], failed: [], untested: [] }
  const methods = capabilities.map((ref) => ({ ...parseMethod(ref), type: 'capability' as const })), found = await capabilityVersions(ctx, methods), states = await statesOf(ctx, methods.map((m) => ({ cap: found.get(nodeRef(m)) ?? notFound() })), env_id)
  for (const [n, ref] of capabilities.entries()) {
    const { status, evaluation } = states[n]!
    const fresh = evaluation.passes.some((p) => p.env_id === env_id && p.created_at >= e['observe_from'] && p.created_at <= e['observe_until'])
    by[[status, ...evaluation.blockers.map((b) => b.status)].some((x) => BROKEN.includes(x)) ? 'failed' : HOLDS.includes(status) && fresh ? 'passed' : 'untested'].push(ref)
  }
  const share = ratio(by.passed.length, capabilities.length)
  return { kind: 'inheritance_rate', env_id, ...share, uncertainty: shareInterval(share.rate, capabilities.length), failed: by.failed, untested: by.untested, cut_off: cutOff(ctx, e).toISOString(),
    note: `应复验 ${capabilities.length} 项，通过 ${by.passed.length} 项，未通过或已停用 ${by.failed.length} 项，未测 ${by.untested.length} 项。未测的留在分母里，不推断结果。` }
}

async function netBenefit(ctx: Ctx, e: Row, rows: Row[]) {
  const arms = [e['doc'].baseline_arm, e['doc'].new_arm] as [string, string], span = { from: e['observe_from'].toISOString(), until: e['observe_until'].toISOString() }
  const costs = await ctx.tx.rows('SELECT DISTINCT ON (arm,kind) * FROM pilot_costs WHERE org_id=app_org() AND experiment_id=$1 ORDER BY arm, kind, revision DESC', [e['experiment_id']])
  const missing: Record<string, unknown>[] = []
  const side = (arm: string) => {
    const mine = rows.filter((r) => r['arm'] === arm && !selfUse(r))
    let total: number | null = 0
    for (const kind of COSTS) {
      const c = costs.find((x) => x['arm'] === arm && x['kind'] === kind)
      const why = !c ? 'not_recorded' : c['window_from'].getTime() !== e['observe_from'].getTime() || c['window_to'].getTime() !== e['observe_until'].getTime() ? 'other_window' : null
      if (why) { missing.push({ arm, kind, window: span, reason: why }); total = null } else if (total !== null) total += c!['amount_minor']
    }
    return { arm, delivered: count(mine, delivered), assigned: mine.length, hard_failures: count(mine, (r) => r['hard_failure']), total_cost_minor: total, uncertainty: spread(ratio(count(mine, delivered), mine.length), mine), strata: strataOf(mine) }
  }
  const [base, next] = [side(arms[0]), side(arms[1])], plan = e['doc'], currencies = new Set(costs.filter((c) => arms.includes(c['arm'])).map((c) => c['currency']))
  const units = new Set(rows.filter((r) => arms.includes(r['arm']) && !selfUse(r) && r['outcome'] !== null).map((r) => r['sample_alias'])).size
  const known = !missing.length && currencies.size === 1 && !!base.delivered && !!next.delivered
  // Per delivered piece, so that groups of different size compare. A free baseline leaves nothing to save.
  const [before, after] = known ? [base.total_cost_minor! / base.delivered, next.total_cost_minor! / next.delivered] : [null, null]
  const reduction = before && after !== null ? (before - after) / before : null, drop = base.assigned && next.assigned ? base.delivered / base.assigned - next.delivered / next.assigned : 0
  const blocked = [
    ...(missing.length ? ['costs_missing'] : []), ...(currencies.size > 1 ? ['currencies_differ'] : []), ...(ctx.now < e['observe_until'] ? ['window_still_open'] : []),
    ...(!base.delivered || !next.delivered ? ['no_delivered_work'] : []), ...(plan.planned_units === undefined || plan.minimum_benefit === undefined || plan.quality_margin === undefined ? ['plan_incomplete'] : []),
    ...(units < plan.planned_units ? ['planned_units_not_reached'] : []), ...(next.hard_failures > base.hard_failures ? ['quality_worse'] : []), ...(drop > plan.quality_margin + 1e-9 ? ['quality_below_margin'] : []),
    ...(before === 0 ? ['baseline_cost_zero'] : reduction !== null && reduction < plan.minimum_benefit - 1e-9 ? ['below_minimum_benefit'] : []),
  ]
  // Costs are recorded per group, not per work, so no interval over independent works exists and nothing can be called verified.
  return { kind: 'net_benefit', verified: false, finding: blocked.length ? 'not_shown' : 'uncertain', net_benefit_minor: null, currency: currencies.size === 1 ? [...currencies][0] : null,
    observed: known ? { cost_per_delivered_minor: { baseline: before, new: after }, relative_reduction: reduction, total_difference_minor: base.delivered === next.delivered ? base.total_cost_minor! - next.total_cost_minor! : null } : null,
    minimum_benefit: plan.minimum_benefit ?? null, units: { planned: plan.planned_units ?? null, completed: units },
    not_shown_because: blocked, missing_costs: missing, baseline: base, new: next, contaminated: count(rows, (r) => r['contaminated'] !== null), contaminated_because: because(rows),
    note: blocked.length ? '条件不齐，不显示净收益。缺少的账源不按零处理。' : '观察到的降幅达到了预先登记的门槛，但成本只按组登记，不能按独立作品估计误差，结论仍不确定。也不能证明由新做法导致。' }
}

const learningMetrics = defineOp<{ experiment_id: string }, unknown>({
  name: 'learning_metrics', title: '查看学习指标', scope: 'org', allow: [...KEEPERS], write: false,
  description: 'For a propagation trial: time from acceptance to first proven reuse by someone else, keeping unfinished items; the median is given only when more than half finished. For handoff: passed over all preregistered capabilities, with failed and untested listed apart, and the time from being asked to take over to the first independent pass. For inheritance: the same share for the capabilities listed for one new environment, from the reviews recorded there; it counts capabilities, not tasks. For work_mode: the observed cost reduction per delivered piece against the preregistered minimum, and what is missing. It is at best uncertain, never verified, because costs are recorded per group. Never states cause.',
  input: obj({ experiment_id: code }, ['experiment_id']),
  handler: async (ctx, i) => {
    const e = await experiment(ctx, i.experiment_id)
    if (e['purpose'] === 'reuse') fail('PRECONDITION', '复用试验请查看试点结果。')
    const rows = await opportunityRows(ctx.tx, ctx.now, { experiment: i.experiment_id })
    const metric = e['purpose'] === 'propagation' ? await propagation(ctx, e, rows) : e['purpose'] === 'handoff' ? await handoff(ctx, e, rows) : e['purpose'] === 'inheritance' ? await inheritance(ctx, e) : await netBenefit(ctx, e, rows)
    return { experiment_id: i.experiment_id, synthetic: e['synthetic'], window: window(e, ctx.now), ...metric }
  },
})

export const pilotOps: Op[] = [registerExperiment, registerOpportunity, markContamination, recordResult, recordPilotCost, pilotSummary, learningMetrics]
