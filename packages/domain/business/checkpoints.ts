/** Which human checks of a workflow were confirmed during one use of it, by whom and on what basis. */
import type { Ctx } from '#core/types.ts'
import type { Row, Tx } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, newId, parseRef } from '#core/util.ts'
import { assetVersion, lacking, type AssetAccess } from '#domain/access.ts'
import { requiredNodes } from '../capabilities/graph.ts'
import { caution } from '../assets/caution.ts'
import { clean } from './refs.ts'

export interface Gate { check: string; confirm: string; by: string | null }
type Workflow = Row & { access: AssetAccess }
/** The checks a person has to confirm. Older versions have one, for the whole workflow. */
export const gatesOf = (v: Row): Gate[] => v['details']
  ? v['details'].ordered_steps.filter((s: Row) => v['details'].required_checks.includes(s['id'])).map((s: Row) => ({ check: s['id'], confirm: s['confirm'], by: s['by'] }))
  : [{ check: 'human_gate', confirm: v['payload'].human_gate, by: null }]

/** Everything still to be recorded when a use of this version begins. Follows from the fixed version, so it is worked out and not stored. */
export async function checksOf(tx: Tx, used: { type: 'asset' | 'capability'; id: string; revision: number }): Promise<(Gate & { workflow: string })[]> {
  const parts = (await requiredNodes(tx, [used])).filter((n) => n.type === 'asset')
  const flows = await tx.rows(`SELECT v.asset_id, v.revision, v.payload, d.details FROM unnest($1::text[],$2::int[]) AS n(i,r) JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r AND v.kind='workflow'
    LEFT JOIN asset_details d USING (org_id,asset_id,revision) ORDER BY v.asset_id, v.revision`, [parts.map((n) => n.id), parts.map((n) => n.revision)])
  return flows.flatMap((v) => gatesOf(v).map((g) => ({ workflow: formatRef(v['asset_id'], v['revision']), ...g })))
}

/** Checks recorded so far. A use_id that does not belong to this workflow, and one that does not exist, get the same answer. */
export async function workflowUse(ctx: Ctx, useId: string, v: Workflow): Promise<{ trial: boolean; env_id: string | null; recorded: { check: string; by: string; at: string; basis: string }[] }> {
  const u = await ctx.tx.one('SELECT ref_type, ref_id, ref_rev, trial, env_id FROM uses WHERE org_id=app_org() AND use_id=$1', [useId])
  if (!u || !(await requiredNodes(ctx.tx, [{ type: u['ref_type'], id: u['ref_id'], revision: u['ref_rev'] }])).some((n) => n.type === 'asset' && n.id === v['asset_id'] && n.revision === v['revision'])) return notFound()
  const rows = await ctx.tx.rows(`SELECT c.step_id, c.basis, c.confirmed_at, m.alias FROM workflow_checkpoints c JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.confirmed_by
    WHERE c.org_id=app_org() AND c.use_id=$1 AND c.asset_id=$2 AND c.revision=$3 ORDER BY c.confirmed_at, c.checkpoint_id`, [useId, v['asset_id'], v['revision']])
  return { trial: u['trial'] && v.access.can_review, env_id: u['env_id'], recorded: rows.map((r) => ({ check: r['step_id'], by: r['alias'], at: r['confirmed_at'].toISOString(), basis: r['basis'] })) }
}

export interface NewCheckpoint { use_id: string; ref: string; step_id: string; basis: string }
export async function recordCheckpoint(ctx: Ctx, i: NewCheckpoint) {
  clean({ basis: i.basis })
  const at = parseRef(i.ref) ?? fail('INVALID', '请使用固定版本，例如 workflow@2。'), v = await assetVersion(ctx, at.id, at.revision, 'can_see')
  if (v['kind'] !== 'workflow') fail('INVALID', '这不是一条流程。')
  await ctx.tx.lock(`checkpoint:${ctx.org.id}:${i.use_id}`)
  const { trial, env_id, recorded } = await workflowUse(ctx, i.use_id, v)
  if (!trial && (!v.access.usable || (await lacking(ctx, [at])).size)) return notFound()
  const against = trial ? null : await caution(ctx, { type: 'asset', ...at }, env_id)
  if (against?.stop) fail('PRECONDITION', against.notice)
  const gates = gatesOf(v), steps: string[] = v['details'] ? v['details'].ordered_steps.map((s: Row) => s['id']) : ['human_gate']
  if (!steps.includes(i.step_id)) fail('INVALID', '流程里没有这个步骤。')
  // A resend is the same person repeating the last record of this step word for word.
  const last = await ctx.tx.one('SELECT checkpoint_id, basis, confirmed_by, confirmed_at FROM workflow_checkpoints WHERE org_id=app_org() AND use_id=$1 AND asset_id=$2 AND revision=$3 AND step_id=$4 ORDER BY confirmed_at DESC, checkpoint_id DESC LIMIT 1', [i.use_id, at.id, at.revision, i.step_id])
  const same = last?.['confirmed_by'] === ctx.user.id && last['basis'] === i.basis, id: string = same ? last['checkpoint_id'] : newId('ckpt')
  if (!same) await ctx.tx.run('INSERT INTO workflow_checkpoints(org_id,checkpoint_id,use_id,asset_id,revision,step_id,basis,confirmed_by,connection_id,confirmed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [ctx.org.id, id, i.use_id, at.id, at.revision, i.step_id, i.basis, ctx.user.id, ctx.connection.id, ctx.now])
  const done = new Set([...recorded.map((r) => r.check), i.step_id])
  return { checkpoint_id: id, status: same ? 'already_recorded' : 'recorded', ref: i.ref, step_id: i.step_id, confirmed_at: (same ? last['confirmed_at'] as Date : ctx.now).toISOString(), still_open: gates.filter((g) => !done.has(g.check)),
    note: '已记下由你确认。这是你本人的说明，服务没有核对检查是否真的做过。' }
}
