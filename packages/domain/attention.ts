/** What a person should hear once when they open an organization: a few counts and references, never content. Nothing here is sent to anyone. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { accessParams, isKeeper, type Node } from './access.ts'
import { NODES, nodeParams, nodeRef, requiredNodes } from './capabilities/graph.ts'
import { evaluate, inspect } from './capabilities/state.ts'
import { WAITING, who } from './assets/submissions.ts'

const RECENT_DAYS = 180, MOST_USES = 50, FEW = 3
export type Stopped = 'suspended' | 'retired' | 'quarantined' | 'failed' | 'unavailable'
const SAID: Record<Stopped, string> = { suspended: '这个版本已停用，请先不要继续使用。', retired: '这个版本已退役，请先查看有没有新版本。', quarantined: '这个版本已隔离，请先不要继续使用。', failed: '这个版本没有通过复验，请先不要继续使用。', unavailable: '这个版本现在不能使用，请先联系维护人。' }

export const capabilityOf = async (ctx: Ctx, d: Node): Promise<Node> => {
  const r = (await ctx.tx.one('SELECT capability_id, capability_revision FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [d.id, d.revision]))!
  return { type: 'capability', id: r['capability_id'], revision: r['capability_revision'] }
}
/**
 * Restricted material this person has no hold on now, or cannot be shown in this session. Whether
 * the version is still in use does not matter: a reporter or user is told about a suspended one as well.
 */
export async function outOfReach(ctx: Ctx, t: Node): Promise<boolean> {
  const nodes = await requiredNodes(ctx.tx, t.type === 'delivery' ? [t, await capabilityOf(ctx, t)] : [t])
  return !!await ctx.tx.one(`SELECT 1 FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
    WHERE v.scope='restricted' AND NOT ($4 AND (v.author_id=$5 OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.user_id=$5 AND g.asset_id=v.asset_id AND (g.revision IS NULL OR g.revision=v.revision)
      AND g.status='active' AND (g.valid_until IS NULL OR g.valid_until>$6) AND g.actions && ARRAY['read','review']))) LIMIT 1`, [...nodeParams(nodes), ctx.org.trusted, ctx.user.id, ctx.now])
}

/** Why this version cannot be used now, by the same checks that report_use and the recommendations apply, or null. */
async function stopped(ctx: Ctx, n: Node, envId: string | null): Promise<Stopped | null> {
  const v = (await ctx.tx.one(`SELECT * FROM ${n.type}_versions WHERE org_id=app_org() AND ${n.type}_id=$1 AND revision=$2`, [n.id, n.revision]))!
  if (v['status'] === 'suspended' || v['status'] === 'retired') return v['status']
  const { blockers } = n.type === 'asset' ? await inspect(ctx, n, { envId }) : await evaluate(ctx, v, { envId })
  return (['quarantined', 'failed', 'unavailable'] as const).find((s) => blockers.some((b) => b.status === s)) ?? null
}

/** Versions this person recorded a use of lately and that cannot be used now. One they have lost all access to is not named or counted. */
export async function stoppedUses(ctx: Ctx) {
  const uses = await ctx.tx.rows(`SELECT ref_type, ref_id, ref_rev, env_id, max(created_at) AS last_used_at FROM uses WHERE org_id=app_org() AND user_id=$1 AND NOT trial AND created_at>$2
    GROUP BY 1,2,3,4 ORDER BY 5 DESC, 1, 2, 3, 4 LIMIT ${MOST_USES}`, [ctx.user.id, new Date(ctx.now.getTime() - RECENT_DAYS * 86_400_000)])
  const out = []
  for (const u of uses) {
    const n: Node = { type: u['ref_type'], id: u['ref_id'], revision: u['ref_rev'] }
    if (await outOfReach(ctx, n)) continue
    const state = await stopped(ctx, n, u['env_id'])
    if (state) out.push({ ref: nodeRef(n), env_id: u['env_id'] as string | null, last_used_at: u['last_used_at'] as Date, state, message: SAID[state] })
  }
  return out
}

/** Closed issues whose watch has ended without anybody saying how it went. For keepers, and for the person who agreed to look. */
export async function dueFollowUps(ctx: Ctx) {
  const rows: Row[] = await ctx.tx.rows(`SELECT i.*, m.status='active' AS here FROM issues i JOIN visible_targets($1,$2,$3) v ON v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev
    LEFT JOIN memberships m ON m.org_id=i.org_id AND m.alias=i.follow_up_by
    WHERE i.org_id=app_org() AND i.status='closed' AND i.watch_until<=$3 AND i.follow_up_result IS NULL AND ($4 OR i.follow_up_by=$5) ORDER BY i.watch_until, i.issue_id LIMIT 100`, [...accessParams(ctx), isKeeper(ctx), ctx.org.alias])
  return rows.map((i) => ({ issue_id: i['issue_id'] as string, target: nodeRef({ type: i['target_type'], id: i['target_id'], revision: i['target_rev'] }), issue_type: i['issue_type'] as string, changed: i['resolution'] as string | null, watch_until: i['watch_until'] as Date,
    follow_up_by: i['follow_up_by'] as string, still_member: i['here'] === true, mine: i['follow_up_by'] === ctx.org.alias }))
}

/** Undefined when there is nothing to say. */
export async function attention(ctx: Ctx) {
  const uses = [...new Set((await stoppedUses(ctx)).map((u) => u.ref))], follow = (await dueFollowUps(ctx)).filter((f) => f.mine)
  const proposals = await ctx.tx.rows(`SELECT s.submission_id, count(*) OVER () AS n FROM submissions s WHERE ${WAITING} ORDER BY s.submitted_at, s.submission_id LIMIT ${FEW}`, who(ctx))
  const n = { stopped_uses: uses.length, proposals: (proposals[0]?.['n'] ?? 0) as number, follow_ups: follow.length }
  if (!n.stopped_uses && !n.proposals && !n.follow_ups) return undefined
  const say = [...(n.stopped_uses ? [`你用过的 ${n.stopped_uses} 个版本现在不能继续使用`] : []), ...(n.proposals ? [`${n.proposals} 条提案等你处理`] : []), ...(n.follow_ups ? [`${n.follow_ups} 个已关闭的问题等你回访`] : [])]
  return { ...n, refs: [...uses.slice(0, FEW), ...proposals.map((p) => p['submission_id'] as string), ...follow.slice(0, FEW).map((f) => f.issue_id)], message: `${say.join('；')}。` }
}
