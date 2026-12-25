import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { digestOf } from '#core/util.ts'
import { checkTrial } from '#domain/evaluation/plan.ts'
import { isKeeper } from '#domain/access.ts'
import { authorsOf, requiredNodes } from '../capabilities/graph.ts'
import { delivered, opportunityRows, proven, provenAt, reused, schedulePublication, selfUse } from '../business/reuse.ts'
import { clean, displayNames, memberByAlias, method, methodString, parseMethod } from '../business/refs.ts'
import { code, int, label, methodRef, obj, orNull, REVISION, str, when } from '../business/schema.ts'

const KEEPERS = ['maintainer', 'owner'] as const
const COSTS = ['production', 'maintenance', 'confirmation', 'review', 'model', 'infrastructure'] as const
const experiment = async (ctx: Ctx, id: string): Promise<Row> => await ctx.tx.one('SELECT * FROM experiments WHERE org_id=app_org() AND experiment_id=$1', [id]) ?? notFound()
const opportunity = async (ctx: Ctx, e: string, id: string): Promise<Row> => await ctx.tx.one('SELECT * FROM opportunities WHERE org_id=app_org() AND experiment_id=$1 AND opportunity_id=$2 FOR UPDATE', [e, id]) ?? notFound()
/** Same content again is a replay; other content under a used id is refused. */
const replay = (prior: Row | undefined, digest: string): boolean => prior ? prior['digest'] === digest || fail('CONFLICT', '这个编号已登记了不同内容，原记录未改动。') : false

const AFTER_NEW_ARM = 'worked_in_new_arm_first'

/* ---------- registration ---------- */
interface Plan { permission_ref?: string; stop_rule?: string; primary_comparison?: string; planned_units?: number; minimum_benefit?: number; quality_margin?: number; budget?: Record<string, unknown>; baseline_arm?: string; new_arm?: string; reviewers?: string[] }
interface NewExperiment { experiment_id: string; plan_id?: string; purpose: string; arms: string[]; rule_version: string; observe_from: string; observe_until: string; synthetic?: boolean; plan?: Plan }
/** A real run may not start with an open blank or a zero limit. */
function gaps(i: NewExperiment): string[] {
  const p = i.plan ?? {}, missing: string[] = i.purpose === 'work_mode' && !i.plan_id ? ['plan_id'] : []
  missing.push(...(['permission_ref', 'stop_rule', 'primary_comparison', 'planned_units', 'minimum_benefit', 'quality_margin'] as const).filter((k) => p[k] === undefined))
  return [...missing, ...['max_calls', 'max_cost_minor', 'max_minutes', 'currency'].filter((k) => !p.budget?.[k]).map((k) => `budget.${k}`)]
}
const registerExperiment = defineOp<NewExperiment, unknown>({
  name: 'register_experiment', title: '登记试验', scope: 'org', allow: [...KEEPERS], write: true,
  description: "Fix a trial's purpose, groups, rule version and observation window before anything happens. Unless synthetic is true, the plan must state permission, stop rule, planned units, minimum benefit, quality margin and non-zero budgets. purpose: reuse, work_mode (W0/W1/W2), handoff, or propagation. A real work_mode trial also needs plan_id: register the complete W plan with request_adaptation_eval first; groups, comparison, limits, thresholds and window here must match it. It cannot be edited afterwards.",
  input: obj({
    experiment_id: code, purpose: { type: 'string', enum: ['reuse', 'work_mode', 'handoff', 'propagation'] }, arms: { type: 'array', items: code, uniqueItems: true, minItems: 1, maxItems: 8 },
    plan_id: { ...code, description: 'work_mode only: the plan returned by request_adaptation_eval for experiment W.' },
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
    const missing = i.synthetic ? [] : gaps(i)
    if (missing.length) fail('NOT_READY', '试验方案还没有填完整，不能开始真实运行。', { missing })
    if (i.purpose === 'work_mode' && !(plan.baseline_arm && plan.new_arm && plan.baseline_arm !== plan.new_arm && i.arms.includes(plan.baseline_arm) && i.arms.includes(plan.new_arm))) fail('INVALID', '请写明对照组和新做法所在的组。')
    if (i.plan_id) {
      if (i.purpose !== 'work_mode') fail('INVALID', '只有工作方式试验需要引用评测计划。')
      await checkTrial(ctx, i.plan_id, { arms: i.arms, from: i.observe_from, until: i.observe_until, plan })
    }
    const reviewers: string[] = []
    for (const a of plan.reviewers ?? []) reviewers.push(await memberByAlias(ctx, a))
    await ctx.tx.run('INSERT INTO experiments(org_id,experiment_id,purpose,arms,rule_version,observe_from,observe_until,synthetic,doc,digest,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [ctx.org.id, i.experiment_id, i.purpose, i.arms, i.rule_version, new Date(i.observe_from), new Date(i.observe_until), i.synthetic ?? false, { ...plan, reviewers, ...(i.plan_id ? { plan_id: i.plan_id } : {}) }, digest, ctx.user.id, ctx.now])
    return { experiment_id: i.experiment_id, status: 'registered', digest }
  },
})

interface NewOpportunity { experiment_id: string; opportunity_id: string; arm: string; user: string; method?: string; sample_alias: string; task_class: string; deadline: string }
const registerOpportunity = defineOp<NewOpportunity, unknown>({
  name: 'register_opportunity', title: '登记任务机会', scope: 'org', allow: [...KEEPERS], write: true,
  description: "Register one task a named member will do, before any result of the trial exists. Fixes group, sample, deadline and, where the group uses one, the exact version. The method's author is looked up, not taken from input. Everything registered stays in the denominator, except an author using their own method, which is listed apart.",
  input: obj({ experiment_id: code, opportunity_id: code, arm: code, user: { ...label, description: 'Alias of the member who will do the task.' }, method: methodRef, sample_alias: label, task_class: code, deadline: when },
    ['experiment_id', 'opportunity_id', 'arm', 'user', 'sample_alias', 'task_class', 'deadline']),
  handler: async (ctx, i) => {
    clean({ sample: i.sample_alias })
    await ctx.tx.lock(`experiment:${ctx.org.id}:${i.experiment_id}`)
    const e = await experiment(ctx, i.experiment_id), digest = digestOf(i), deadline = new Date(i.deadline)
    if (replay(await ctx.tx.one('SELECT digest FROM opportunities WHERE org_id=app_org() AND experiment_id=$1 AND opportunity_id=$2', [i.experiment_id, i.opportunity_id]), digest)) return { opportunity_id: i.opportunity_id, status: 'already_registered' }
    if (await ctx.tx.one('SELECT 1 FROM opportunity_results WHERE org_id=app_org() AND experiment_id=$1 LIMIT 1', [i.experiment_id])) fail('PRECONDITION', '已经有结果，不能再增加任务。')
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
    if (newArm) await ctx.tx.run(`UPDATE opportunities SET contaminated=$5 WHERE org_id=app_org() AND experiment_id=$1 AND user_id=$2 AND task_class=$3 AND deadline>=$4 AND arm<>$6 AND contaminated IS NULL`,
      [i.experiment_id, user, i.task_class, deadline, AFTER_NEW_ARM, i.arm])
    await ctx.tx.run(`INSERT INTO opportunities(org_id,experiment_id,opportunity_id,arm,author_id,user_id,method_ref,sample_alias,task_class,deadline,digest,contaminated,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [ctx.org.id, i.experiment_id, i.opportunity_id, i.arm, m?.authorId ?? null, user, m?.ref ?? null, i.sample_alias, i.task_class, deadline, digest, contaminated, ctx.user.id, ctx.now])
    return { opportunity_id: i.opportunity_id, status: 'registered', counts_in_denominator: m?.authorId !== user, contaminated }
  },
})

const markContamination = defineOp<{ experiment_id: string; opportunity_id: string; reason: string }, unknown>({
  name: 'mark_contamination', title: '标记样本污染', scope: 'org', allow: [...KEEPERS], write: true,
  description: 'Flag a registered task whose comparison is no longer clean, for example a member trained in W2 returning to W1 for similar work. The original group is kept and the main result still includes it; the summary adds a separate sensitivity analysis without it. Cannot be undone.',
  input: obj({ experiment_id: code, opportunity_id: code, reason: str(300) }, ['experiment_id', 'opportunity_id', 'reason']),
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
  minutes?: number; review_minutes?: number; maintenance_minutes?: number; cost_minor?: number; currency?: string; hard_failure?: boolean; reason?: string }
const minutes = orNull({ type: 'number', minimum: 0, maximum: 1_000_000 })
const recordResult = defineOp<NewResult, unknown>({
  name: 'record_result', title: '登记任务结果', scope: 'org', write: true,
  description: "Record the single final result of a registered task. 'passed' can only be recorded by the reviewer personally, signed in as themselves, and the reviewer may be neither the method's author nor the person who did the task. The person who did it may record timeout, abandoned, not_found or failed. Say honestly if the author helped. A task without a result still counts as not completed.",
  input: obj({
    experiment_id: code, opportunity_id: code, outcome: { type: 'string', enum: ['passed', 'failed', 'timeout', 'abandoned', 'not_found'] }, author_help: { type: 'boolean' },
    completed_at: { ...when, description: 'When the work was finished. Required for passed. Lateness is decided by the server.' }, blind: { type: 'boolean', description: 'True if the reviewer judged without knowing the group.' },
    use_id: { ...code, description: 'From report_use, if the member reported the use. It fixes which version was used.' }, method_used: methodRef,
    minutes, review_minutes: minutes, maintenance_minutes: minutes, cost_minor: orNull(int(0, 1e12)), currency: str(3, { pattern: '^[A-Z]{3}$' }), hard_failure: { type: 'boolean' }, reason: str(500),
  }, ['experiment_id', 'opportunity_id', 'outcome', 'author_help']),
  handler: async (ctx, i) => {
    const { tx } = ctx, me = ctx.user.id
    await tx.lock(`experiment:${ctx.org.id}:${i.experiment_id}`)
    const e = await experiment(ctx, i.experiment_id), o = await opportunity(ctx, i.experiment_id, i.opportunity_id), digest = digestOf({ ...i, by: me })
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
      if (await tx.one('SELECT 1 FROM opportunity_results WHERE org_id=app_org() AND use_id=$1', [i.use_id])) fail('CONFLICT', '这次采用已用于另一个任务。')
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
    if (i.cost_minor != null && !i.currency) fail('INVALID', '填写费用时请写明币种。')
    await tx.run(`INSERT INTO opportunity_results(org_id,experiment_id,opportunity_id,outcome,author_help,on_time,blind,reviewer_id,method_used,use_id,minutes,review_minutes,maintenance_minutes,cost_minor,currency,hard_failure,reason,digest,recorded_by,recorded_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [ctx.org.id, i.experiment_id, i.opportunity_id, i.outcome, i.author_help, done !== null && done <= o['deadline'], i.blind ?? false, independent ? me : null, used, i.use_id ?? null,
        i.minutes ?? null, i.review_minutes ?? null, i.maintenance_minutes ?? null, i.cost_minor ?? null, i.currency ?? null, i.hard_failure ?? false, i.reason ?? null, digest, me, ctx.now])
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
/** One reason per registered task that did not succeed, so the parts add up to the denominator. */
const shortfall = (r: Row): string => r['outcome'] === null ? 'no_result' : r['outcome'] !== 'passed' ? r['outcome'] : r['author_help'] ? 'author_helped' : !r['on_time'] ? 'late'
  : r['linked'] && r['receipt'] !== 'accepted' ? 'receipt_not_accepted' : !delivered(r) ? 'not_independently_reviewed' : r['trial'] ? 'trial_use' : 'other_version'
const effort = (rows: Row[]) => {
  const cost: Record<string, number> = {}
  for (const r of rows) if (r['cost_minor'] !== null) cost[r['currency']] = (cost[r['currency']] ?? 0) + r['cost_minor']
  return { ...Object.fromEntries((['minutes', 'review_minutes', 'maintenance_minutes'] as const).map((k) =>
    [k, { known: rows.reduce((a, r) => a + (r[k] ?? 0), 0), unknown_tasks: count(rows, (r) => r[k] === null) }])),
    cost_minor: { known_by_currency: cost, unknown_tasks: count(rows, (r) => r['cost_minor'] === null) } }
}
const window = (e: Row, now: Date) => ({ from: e['observe_from'].toISOString(), until: e['observe_until'].toISOString(), closed: e['observe_until'] <= now })

const pilotSummary = defineOp<{ experiment_id: string; arm?: string }, unknown>({
  name: 'pilot_summary', title: '查看试点结果', scope: 'org', allow: [...KEEPERS], write: false,
  description: "Per group: registered tasks by members other than the author, how many were delivered independently, and how many used exactly the fixed version. Those two are internal review results. proven_reuse also requires a reported use whose delivery the business system accepted; its rate is null until there is one. Failures, timeouts and missing results stay in the denominator; an empty group gives null. Lists reasons, unknown effort and, if tasks were flagged as contaminated, a separate analysis without them. It does not show cause, commercial value or whether to expand the trial; a person decides that.",
  input: obj({ experiment_id: code, arm: code }, ['experiment_id']),
  handler: async (ctx, i) => {
    const e = await experiment(ctx, i.experiment_id)
    if (i.arm && !e['arms'].includes(i.arm)) fail('INVALID', '试验中没有这个组。')
    const all = await opportunityRows(ctx.tx, ctx.now, { experiment: i.experiment_id })
    const arms = (i.arm ? [i.arm] : e['arms'] as string[]).map((arm) => {
      const mine = all.filter((r) => r['arm'] === arm), rows = mine.filter((r) => !selfUse(r)), dirty = rows.filter((r) => r['contaminated'] !== null)
      const reasons: Record<string, number> = {}
      for (const r of rows) if (r['method_ref'] === null ? !delivered(r) : !reused(r)) reasons[shortfall(r)] = (reasons[shortfall(r)] ?? 0) + 1
      const withReceipt = rows.filter((r) => r['linked']), fixed = rows.filter((r) => r['method_ref'] !== null), confirmed = ratio(count(fixed, proven), fixed.length)
      return {
        arm, basis: 'internal_review', ...rates(rows), proven_reuse: { ...confirmed, rate: withReceipt.some((r) => r['receipt'] === 'accepted') ? confirmed.rate : null }, not_counted: reasons, author_self_use_excluded: mine.length - rows.length, people: new Set(rows.map((r) => r['user_id'])).size, effort: effort(rows),
        contamination: { flagged: dirty.length, reasons: [...new Set(dirty.map((r) => r['contaminated']))] },
        ...(dirty.length ? { sensitivity_without_flagged: rates(rows.filter((r) => r['contaminated'] === null)) } : {}),
        business_receipts: { accepted: count(withReceipt, (r) => r['receipt'] === 'accepted'), linked: withReceipt.length, unknown: rows.length - withReceipt.length, rate: withReceipt.length ? count(withReceipt, (r) => r['receipt'] === 'accepted') / withReceipt.length : null },
      }
    })
    const receipts = arms.some((a) => a.business_receipts.linked > 0)
    return {
      experiment_id: i.experiment_id, purpose: e['purpose'], synthetic: e['synthetic'], rule_version: e['rule_version'], window: window(e, ctx.now), arms,
      commercial_conclusion: null, expand_automatically: false,
      limits: [...(receipts ? [] : ['只有内部评审，没有业务验收回执，不能推断商业收益。']), '样本少时只用于决定下一轮验证。是否扩大试点由人决定。', '差异可能来自人员、样本或模型变化，不能据此断定原因。'],
    }
  },
})

const HOUR = 3_600_000
async function propagation(ctx: Ctx, e: Row, rows: Row[]) {
  const cut = e['observe_until'] < ctx.now ? e['observe_until'] as Date : ctx.now, refs = [...new Set(rows.map((r) => r['method_ref'] as string))]
  // A version row is written when its proposal is accepted, so that is where the clock starts.
  const started = new Map((await ctx.tx.rows(`SELECT 'asset:'||asset_id||'@'||revision AS ref, created_at FROM asset_versions WHERE org_id=app_org()
    UNION ALL SELECT 'capability:'||capability_id||'@'||revision, created_at FROM capability_versions WHERE org_id=app_org()`)).map((r): [string, Date] => [r['ref'], r['created_at']]))
  const names = await displayNames(ctx, refs), hours = (ref: string, end: Date) => Math.max(0, end.getTime() - started.get(ref)!.getTime()) / HOUR
  const items = refs.map((ref) => {
    const first = rows.filter((r) => r['method_ref'] === ref && proven(r)).map(provenAt).filter((d) => d <= cut).sort((a, b) => a.getTime() - b.getTime())[0]
    return { method: names.get(ref), hours: first ? hours(ref, first) : null, observed_hours: hours(ref, cut) }
  })
  const done = items.filter((x) => x.hours !== null).map((x) => x.hours!).sort((a, b) => a - b), n = items.length, mid = (n - 1) / 2
  // Unfinished items rank after every finished one, so the middle is known once more than half are done.
  const median = done.length * 2 > n ? (done[Math.floor(mid)]! + done[Math.ceil(mid)]!) / 2 : null
  return { kind: 'propagation_time', total: n, completed: done.length, incomplete: n - done.length, cut_off: cut.toISOString(), median_hours: median, median_text: median === null ? '未达到' : `${Math.round(median * 10) / 10} 小时`, items,
    note: '未完成的经验保留到截止时间，不只看已成功的部分。' }
}

/** Every preregistered capability is in the denominator, including those never tried. Mixed results do not pass. */
async function handoff(ctx: Ctx, rows: Row[]) {
  const by: Record<'passed' | 'failed' | 'untested', string[]> = { passed: [], failed: [], untested: [] }
  for (const ref of new Set(rows.map((r) => r['method_ref'] as string))) {
    const tried = rows.filter((r) => r['method_ref'] === ref && !selfUse(r) && r['outcome'] !== null)
    by[!tried.length ? 'untested' : tried.every(reused) ? 'passed' : 'failed'].push(ref)
  }
  const names = await displayNames(ctx, Object.values(by).flat()), show = (refs: string[]) => refs.map((r) => names.get(r))
  const n = by.passed.length + by.failed.length + by.untested.length
  return { kind: 'handoff_rate', ...ratio(by.passed.length, n), failed: show(by.failed), untested: show(by.untested), contaminated: count(rows, (r) => r['contaminated'] !== null),
    note: `其余 ${n - by.passed.length} 项风险未消除，其中 ${by.failed.length} 项已观察到未通过，${by.untested.length} 项未测。未测不等于依赖原作者。` }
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
    return { arm, delivered: count(mine, delivered), assigned: mine.length, hard_failures: count(mine, (r) => r['hard_failure']), total_cost_minor: total }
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
    not_shown_because: blocked, missing_costs: missing, baseline: base, new: next, contaminated: count(rows, (r) => r['contaminated'] !== null),
    note: blocked.length ? '条件不齐，不显示净收益。缺少的账源不按零处理。' : '观察到的降幅达到了预先登记的门槛，但成本只按组登记，不能按独立作品估计误差，结论仍不确定。也不能证明由新做法导致。' }
}

const learningMetrics = defineOp<{ experiment_id: string }, unknown>({
  name: 'learning_metrics', title: '查看学习指标', scope: 'org', allow: [...KEEPERS], write: false,
  description: 'For a propagation trial: time from acceptance to first proven reuse by someone else, keeping unfinished items; the median is given only when more than half finished. For handoff: passed over all preregistered capabilities, with failed and untested listed apart. For work_mode: the observed cost reduction per delivered piece against the preregistered minimum, and what is missing. It is at best uncertain, never verified, because costs are recorded per group. Never states cause.',
  input: obj({ experiment_id: code }, ['experiment_id']),
  handler: async (ctx, i) => {
    const e = await experiment(ctx, i.experiment_id)
    if (e['purpose'] === 'reuse') fail('PRECONDITION', '复用试验请查看试点结果。')
    const rows = await opportunityRows(ctx.tx, ctx.now, { experiment: i.experiment_id })
    const metric = e['purpose'] === 'propagation' ? await propagation(ctx, e, rows) : e['purpose'] === 'handoff' ? await handoff(ctx, rows) : await netBenefit(ctx, e, rows)
    return { experiment_id: i.experiment_id, synthetic: e['synthetic'], window: window(e, ctx.now), ...metric }
  },
})

export const pilotOps: Op[] = [registerExperiment, registerOpportunity, markContamination, recordResult, recordPilotCost, pilotSummary, learningMetrics]
