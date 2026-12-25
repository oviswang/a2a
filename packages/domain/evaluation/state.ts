/** Per-environment adaptation state. Nothing here ever changes which version a default points to. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { newId, parseRef, type Json } from '#core/util.ts'
import { lockDefault } from '#domain/capabilities/graph.ts'

export interface VersionRef { id: string; revision: number }
export const ANY_ENV = '*'
export const refOf = (s: string): VersionRef => parseRef(s) ?? fail('INVALID', '需要写明固定版本，例如 subtitle-check@2。')
export const text = (v: VersionRef): string => `${v.id}@${v.revision}`

/** The row behind env_id '*': "no environment recorded". Its confidence is always unknown. */
export async function ensureAnyEnvironment(ctx: Ctx): Promise<void> {
  await ctx.tx.run(`INSERT INTO environments(org_id,env_id,provider,model,client,confidence,fingerprint,reported_by) VALUES ($1,'*','unknown','unknown','unknown','unknown','*',$2) ON CONFLICT DO NOTHING`, [ctx.org.id, ctx.user.id])
}
export async function environment(ctx: Ctx, envId: string) {
  if (envId === ANY_ENV) await ensureAnyEnvironment(ctx)
  return (await ctx.tx.one('SELECT * FROM environments WHERE org_id=$1 AND env_id=$2', [ctx.org.id, envId])) ?? notFound()
}
type State = 'verified' | 'quarantined' | 'retest' | 'retired'
export async function setState(ctx: Ctx, cap: VersionRef, taskScope: string, envId: string, state: State): Promise<void> {
  await ctx.tx.run(`INSERT INTO adaptation_state(org_id,capability_id,capability_revision,task_scope,env_id,state) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (org_id,capability_id,capability_revision,task_scope,env_id) DO UPDATE SET state=excluded.state, updated_at=clock_timestamp()`, [ctx.org.id, cap.id, cap.revision, taskScope, envId, state])
}

/** The row for this scope; the '*' row only while the scope has none of its own. */
export const currentState = (ctx: Ctx, cap: VersionRef, taskScope: string, envId: string): Promise<Row | undefined> =>
  ctx.tx.one(`SELECT state, updated_at FROM adaptation_state WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND env_id=$4 AND task_scope IN ($5,'*') ORDER BY task_scope='*' LIMIT 1`, [ctx.org.id, cap.id, cap.revision, envId, taskScope])

/** Stops recommending through matching defaults in exactly this environment. The pointer keeps its target. */
export async function suspendDefaults(ctx: Ctx, match: { capability: VersionRef; taskScope?: string } | { delivery: VersionRef }, envId: string, reason: string, evidence: Record<string, Json>): Promise<number> {
  const byDelivery = 'delivery' in match, ref = byDelivery ? match.delivery : match.capability, scope = byDelivery ? null : match.taskScope ?? null
  const rows = await ctx.tx.rows(`UPDATE defaults SET status='suspended', generation=generation+1, updated_by=$4, updated_at=$5
    WHERE org_id=$1 AND env_id=$2 AND status='active' AND ${byDelivery ? 'delivery_variant_id=$3 AND delivery_revision=$6' : 'capability_id=$3 AND capability_revision=$6'} AND ($7::text IS NULL OR task_scope=$7)
    RETURNING capability_id, task_scope, capability_revision, generation`, [ctx.org.id, envId, ref.id, ctx.user.id, ctx.now, ref.revision, scope])
  for (const d of rows) await ctx.tx.run(`INSERT INTO default_events(org_id,capability_id,task_scope,env_id,action,from_revision,to_revision,generation,reason,actor,evidence) VALUES ($1,$2,$3,$4,'suspend',$5,$5,$6,$7,$8,$9)`,
    [ctx.org.id, d['capability_id'], d['task_scope'], envId, d['capability_revision'], d['generation'], reason, ctx.user.id, evidence])
  return rows.length
}

/**
 * Takes effect in this transaction. Without a task scope it covers every scope known for the
 * version, plus '*' so that scopes added later start out blocked too.
 */
export async function quarantine(ctx: Ctx, cap: VersionRef, envId: string, taskScope: string | null, reason: string, evidence: Record<string, Json>): Promise<{ decisionId: string; suspended: number }> {
  await lockDefault(ctx, cap.id)                             // a review being saved right now must not lift this
  if (envId === ANY_ENV) await ensureAnyEnvironment(ctx)
  const scopes = taskScope ? [taskScope] : (await ctx.tx.rows(`
    SELECT task_scope FROM defaults WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND env_id=$4
    UNION SELECT task_scope FROM adaptation_state WHERE org_id=$1 AND capability_id=$2 AND capability_revision=$3 AND env_id=$4
    UNION SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(applicability->'task_kinds')='array' THEN applicability->'task_kinds' ELSE '[]' END) FROM capability_versions WHERE org_id=$1 AND capability_id=$2 AND revision=$3
    UNION SELECT '*'`, [ctx.org.id, cap.id, cap.revision, envId])).map((r) => r['task_scope'] as string)
  for (const s of scopes) await setState(ctx, cap, s, envId, 'quarantined')
  const suspended = await suspendDefaults(ctx, { capability: cap, ...(taskScope && taskScope !== '*' ? { taskScope } : {}) }, envId, reason, evidence)
  const decisionId = await recordDecision(ctx, { cap, taskScope: taskScope ?? '*', envId, disposition: 'quarantine', requested: 'quarantine', planId: null, evidence, reason })
  await ctx.audit('capability.quarantined', `capability:${text(cap)}`, { env_id: envId, suspended_defaults: suspended })
  return { decisionId, suspended }
}

export async function recordDecision(ctx: Ctx, d: { cap: VersionRef; taskScope: string; envId: string; disposition: string; requested: string; planId: string | null; evidence: Record<string, Json>; reason: string }): Promise<string> {
  const id = newId('adapt')
  await ctx.tx.run(`INSERT INTO adaptation_decisions(org_id,decision_id,capability_id,capability_revision,task_scope,env_id,disposition,requested,plan_id,evidence,reason,owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [ctx.org.id, id, d.cap.id, d.cap.revision, d.taskScope, d.envId, d.disposition, d.requested, d.planId, d.evidence, d.reason, ctx.user.id])
  return id
}
