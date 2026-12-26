/** One place where failures and corrections become issues. give_feedback, evaluation and record_learning_event all use it. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { digestOf, newId, parseRef, type Json } from '#core/util.ts'
import { accessParams, isKeeper, type Node } from '#domain/access.ts'
import { dependents, mayReview, nodeRef, parseNode, requiredNodes } from '#domain/capabilities/graph.ts'
import { scan } from '#contracts/content-checks.mjs'
import { ANY_ENV, environment, quarantine, suspendDefaults } from './state.ts'

export interface Evidence {
  expected?: string; observed?: string; reproducer_ref?: string; regression_ref?: string
  /** References or digests of failing inputs, never the inputs themselves. */
  failing_inputs?: string[]; baseline_ref?: string; rollback_ref?: string
  review_id?: string; run_id?: string
}
export interface LearningEvent {
  /** Where the event came from. (org, source, eventId) counts once. */
  source: string; eventId: string; target: Node; envId?: string | null | undefined
  issueType: string; severity: 'normal' | 'critical'; attemptAlias: string; trait?: string | undefined
  evidence?: Evidence | undefined
  /** Set only by service code that has itself checked the failure. Never pass a caller's claim. */
  confirmed?: boolean
  /** One of the reporter's own issues that they say is still there. Opened again even if this report is about another environment. */
  again?: string | undefined
}
export interface LearningReceipt { issue_id: string; status: string; duplicate: boolean; occurrences: number; reopened: string[]; quarantined: boolean; awaiting_confirmation: boolean }

/** "capability:subtitle-check@2"; without a prefix it means a capability. */
export const parseTarget = (s: string): Node => parseNode(s, 'capability')

export async function canSee(ctx: Ctx, n: Node): Promise<boolean> {
  return !!await ctx.tx.one('SELECT 1 FROM visible_targets($1,$2,$3) WHERE node_type=$4 AND node_id=$5 AND revision=$6', [...accessParams(ctx), n.type, n.id, n.revision])
}

/** The newest approved version after this one that the caller may see, or null. That it came later does not say that it mends anything. */
export async function newerApproved(ctx: Ctx, n: Node): Promise<string | null> {
  if (n.type === 'delivery') return null
  const v = await ctx.tx.one(`SELECT v.revision FROM visible_targets($1,$2,$3) t JOIN ${n.type}_versions v ON v.org_id=app_org() AND v.${n.type}_id=t.node_id AND v.revision=t.revision WHERE t.node_type=$4 AND t.node_id=$5 AND t.revision>$6 AND v.status='verified' ORDER BY 1 DESC LIMIT 1`, [...accessParams(ctx), n.type, n.id, n.revision])
  return v ? nodeRef({ ...n, revision: v['revision'] }) : null
}

/** Also people asked to review a version, and people who used it before it was taken away. */
async function mayReport(ctx: Ctx, n: Node): Promise<boolean> {
  return await canSee(ctx, n)
    || !!await ctx.tx.one('SELECT 1 FROM uses WHERE org_id=$1 AND user_id=$2 AND ref_type=$3 AND ref_id=$4 AND ref_rev=$5', [ctx.org.id, ctx.user.id, n.type, n.id, n.revision])
    || !isKeeper(ctx) && n.type === 'capability' && await mayReview(ctx, await requiredNodes(ctx.tx, [n]))
}

export async function recordLearning(ctx: Ctx, e: LearningEvent): Promise<LearningReceipt> {
  if (!await mayReport(ctx, e.target)) return notFound()
  const envId = e.envId ?? ANY_ENV, trait = e.trait ?? '', evidence = e.evidence ?? {}
  if (envId !== ANY_ENV) await environment(ctx, envId)
  const found = scan({ issue: e.issueType, trait, attempt: e.attemptAlias, evidence })
  if (found.length) fail('SENSITIVE_CONTENT', '反馈里含有不应上传的内容，请删除后再提交。', { findings: found.map((f) => `${f.path} ${f.rule}`) })
  if (evidence.rollback_ref) await requireRollback(ctx, e.target, evidence.rollback_ref)

  const { tx, org } = ctx, target = [e.target.type, e.target.id, e.target.revision]
  const digest = digestOf({ target, envId, type: e.issueType, severity: e.severity, attempt: e.attemptAlias, trait, evidence })
  await tx.lock(`learning:${org.id}:${e.source}:${e.eventId}`)
  const prior = await tx.one('SELECT digest, issue_id FROM learning_events_now WHERE org_id=$1 AND source=$2 AND event_id=$3', [org.id, e.source, e.eventId])
  if (prior) {
    if (prior['digest'] !== digest) return fail('CONFLICT', '同一个事件编号已有不同内容，原记录保留不变。')
    const i = (await tx.one('SELECT * FROM issues WHERE org_id=$1 AND issue_id=$2', [org.id, prior['issue_id']]))!
    return receipt(i, { duplicate: true, reopened: [], quarantined: i['severity'] === 'critical' && !!i['confirmed_at'] })
  }

  const same = [org.id, ...target, envId, e.issueType, trait]
  await tx.run(`INSERT INTO issues(org_id,target_type,target_id,target_rev,env_id,issue_type,trait,issue_id,severity,occurrences,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$10) ON CONFLICT DO NOTHING`,
    [...same, newId('issue'), e.severity, ctx.now])
  const before = (await tx.one(`SELECT * FROM issues WHERE org_id=$1 AND target_type=$2 AND target_id=$3 AND target_rev=$4 AND env_id=$5 AND issue_type=$6 AND trait=$7 FOR UPDATE`, same))!
  await tx.run('INSERT INTO learning_events(org_id,source,event_id,digest,issue_id,attempt_alias,detail,reported_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [org.id, e.source, e.eventId, digest, before['issue_id'], e.attemptAlias, { severity: e.severity, ...evidence }, ctx.user.id, ctx.now])
  // Two events about the same attempt of the same person are one failure, reported twice.
  const count = (await tx.one('SELECT count(DISTINCT (reported_by, attempt_alias)) AS n FROM learning_events_now WHERE org_id=$1 AND issue_id=$2', [org.id, before['issue_id']]))!['n'] as number
  // Somebody who writes after the closing that it is still not right means the conclusion, also about the same attempt. A tool that sends the same attempt twice does not.
  const recurred = before['status'] === 'closed' && (count > before['occurrences'] || e.source === 'feedback' && ctx.now >= before['closed_at'])
  const confirmed = e.severity === 'critical' && (e.confirmed === true || isKeeper(ctx) && ctx.org.trusted || await provenHardFailure(ctx, e.target, envId, evidence))
  // Closing answered the earlier confirmation. A new report brings the issue back, but stops everyone only once it is confirmed itself.
  const issue = (await tx.one(`UPDATE issues SET occurrences=$3, status=CASE WHEN $4 THEN 'reopened' ELSE status END, severity=CASE WHEN $5='critical' THEN 'critical' ELSE severity END,
      confirmed_at=CASE WHEN $6 THEN coalesce(confirmed_at,$7) WHEN NOT $4 THEN confirmed_at END, updated_at=$7 WHERE org_id=$1 AND issue_id=$2 RETURNING *`,
    [org.id, before['issue_id'], count, recurred, e.severity, confirmed, ctx.now]))!
  // The same problem on a later revision means an earlier closing did not hold.
  const reopened = (await tx.rows(`UPDATE issues SET status='reopened', confirmed_at=CASE WHEN $9 THEN confirmed_at END, updated_at=$8 WHERE org_id=$1 AND (target_type=$2 AND target_id=$3 AND target_rev<$4 AND env_id=$5 AND issue_type=$6 AND trait=$7 OR issue_id=$10) AND status='closed' RETURNING issue_id`,
    [...same, ctx.now, confirmed, e.again ?? null])).map((r) => r['issue_id'] as string)
  if (confirmed) await stopRecommending(ctx, e.target, envId, issue['issue_id'])
  await ctx.audit('learning.recorded', `issue:${issue['issue_id']}`, { target: nodeRef(e.target), severity: e.severity, confirmed, reopened: reopened.length + +recurred })
  // Of the earlier ones, only those whose version the reporter may see, and the one they named themselves.
  const told = reopened.length ? (await tx.rows('SELECT i.issue_id FROM issues i WHERE i.org_id=$4 AND i.issue_id=ANY($5) AND (i.issue_id=$6 OR EXISTS (SELECT 1 FROM visible_targets($1,$2,$3) v WHERE v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev)) ORDER BY i.target_rev, i.issue_id', [...accessParams(ctx), org.id, reopened, e.again ?? null])).map((r) => r['issue_id'] as string) : []
  return receipt(issue, { duplicate: false, reopened: [...(recurred ? [issue['issue_id'] as string] : []), ...told], quarantined: confirmed })
}

const receipt = (i: Row, x: { duplicate: boolean; reopened: string[]; quarantined: boolean }): LearningReceipt =>
  ({ issue_id: i['issue_id'], status: i['status'], occurrences: i['occurrences'], awaiting_confirmation: i['severity'] === 'critical' && !i['confirmed_at'], ...x })

/** A member's word alone does not stop everyone, nor does a maintainer's from a session that is not known to belong to this org alone. A failed review or a clean evaluation run already on file does. */
async function provenHardFailure(ctx: Ctx, t: Node, envId: string, ev: Evidence): Promise<boolean> {
  if (ev.review_id && await ctx.tx.one(`SELECT 1 FROM reviews WHERE org_id=$1 AND review_id=$2 AND target_type=$3 AND target_id=$4 AND target_rev=$5 AND verdict='fail' AND hard_failure AND qualified AND reviewer_kind<>'model' AND coalesce(env_id,'*')=$6`,
    [ctx.org.id, ev.review_id, t.type, t.id, t.revision, envId])) return true
  return !!ev.run_id && t.type !== 'asset' && !!await ctx.tx.one(`SELECT 1 FROM eval_runs r JOIN eval_plans p USING (org_id, plan_id)
    WHERE r.org_id=$1 AND r.run_id=$2 AND r.env_id=$3 AND r.hard_failure AND r.contaminated IS NULL
      AND (p.doc->'deliveries'->>r.arm = $4 OR ($5 = 'capability' AND r.arm = 'M2' AND p.doc->>'capability_ref' = $4))`, [ctx.org.id, ev.run_id, envId, `${t.id}@${t.revision}`, t.type])
}

/** Blocks exactly the affected capability versions in exactly this environment. */
async function stopRecommending(ctx: Ctx, t: Node, envId: string, issueId: string): Promise<void> {
  const reason = '出现已确认的关键失败', evidence = { issue_id: issueId }
  if (t.type === 'delivery') return void await suspendDefaults(ctx, { delivery: t }, envId, reason, evidence)
  const caps = (t.type === 'capability' ? [t] : await dependents(ctx.tx, [t])).filter((n) => n.type === 'capability').sort((a, b) => (a.id < b.id ? -1 : 1))   // locks are taken in this order everywhere
  for (const c of caps) {
    const already = await ctx.tx.one(`SELECT 1 FROM adaptation_state s WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND env_id=$4 AND task_scope='*' AND state='quarantined'
      AND NOT EXISTS (SELECT 1 FROM adaptation_state o WHERE (o.org_id,o.capability_id,o.capability_revision,o.env_id)=(s.org_id,s.capability_id,s.capability_revision,s.env_id) AND o.state<>'quarantined')
      AND NOT EXISTS (SELECT 1 FROM defaults d WHERE d.org_id=$1 AND d.capability_id=$2 AND d.capability_revision=$3 AND d.env_id=$4 AND d.status='active')`, [ctx.org.id, c.id, c.revision, envId])
    if (!already) await quarantine(ctx, c, envId, null, reason, evidence)
  }
}

/** A rollback target must be another, already verified version of the same thing. */
async function requireRollback(ctx: Ctx, target: Node, raw: string): Promise<void> {
  const r = parseNode(raw, target.type)
  if (nodeRef(r) === nodeRef(target)) fail('PRECONDITION', '回退目标不能是出问题的版本本身。')
  if (r.type === 'delivery' || !await canSee(ctx, r)) return notFound()
  const v = await ctx.tx.one(`SELECT status FROM ${r.type === 'asset' ? 'asset_versions' : 'capability_versions'} WHERE org_id=$1 AND ${r.type}_id=$2 AND revision=$3`, [ctx.org.id, r.id, r.revision])
  if (v?.['status'] !== 'verified') fail('PRECONDITION', '回退目标必须是已验证的版本。')
}

export const evidenceJson = (d: Record<string, Json>): Record<string, Json> => { const { severity: _, ...rest } = d; return rest }
