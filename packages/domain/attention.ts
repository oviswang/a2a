/** What a person should hear once when they open an organization: a few counts and references, never content. Nothing here is sent to anyone. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { accessParams, isKeeper, requiredLinks, type Node } from './access.ts'
import { NODES, capabilitiesOf, nodeParams, nodeRef } from './capabilities/graph.ts'
import { SAID, stoppedAll } from './capabilities/state.ts'
import { WAITING, who } from './assets/submissions.ts'

const RECENT_DAYS = 180, MOST_USES = 50, FEW = 3

/**
 * Of these versions, by nodeRef, those with restricted material that this person has no hold on now, or cannot be shown in this session. Whether
 * the version is still in use does not matter: a reporter or user is told about a suspended one as well.
 */
async function allOutOfReach(ctx: Ctx, asked: Node[]): Promise<Set<string>> {
  if (!asked.length) return new Set()
  const whole = await capabilitiesOf(ctx, asked.filter((t) => t.type === 'delivery')), start = (t: Node): Node[] => (t.type === 'delivery' ? [t, whole.get(nodeRef(t))!] : [t]), links = await requiredLinks(ctx, asked.flatMap(start))
  const closed = new Set((await ctx.tx.rows(`SELECT n.t AS type, n.i AS id, n.r AS revision FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
    WHERE v.scope='restricted' AND NOT ($4 AND (v.author_id=$5 OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.user_id=$5 AND g.asset_id=v.asset_id AND (g.revision IS NULL OR g.revision=v.revision)
      AND g.status='active' AND (g.valid_until IS NULL OR g.valid_until>$6) AND g.actions && ARRAY['read','review'])))`, [...nodeParams(links.reach(asked.flatMap(start))), ctx.org.trusted, ctx.user.id, ctx.now])).map((n) => nodeRef(n as Node)))
  return new Set(asked.filter((t) => links.reach(start(t)).some((n) => closed.has(nodeRef(n)))).map(nodeRef))
}
export const outOfReach = async (ctx: Ctx, t: Node): Promise<boolean> => (await allOutOfReach(ctx, [t])).size > 0

/**
 * Of these versions, the ones that stoppedAll() could find a reason against: they or something they require are not usable, or carry
 * a critical issue, a failed review or run, a critical failure or a quarantine. One question for all of them, because opening
 * an organization waits for it. Whatever stoppedAll() learns to look at belongs here too.
 */
async function maybeStopped(ctx: Ctx, nodes: Node[]): Promise<Set<string>> {
  if (!nodes.length) return new Set()
  return new Set((await ctx.tx.rows(`WITH RECURSIVE need(ref,t,i,r) AS (SELECT u.t||':'||u.i||'@'||u.r, u.t, u.i, u.r FROM unnest($4::text[],$5::text[],$6::int[]) AS u(t,i,r)
      UNION SELECT n.ref, l.dst_type, l.dst_id, l.dst_rev FROM need n JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required'),
    good AS MATERIALIZED (SELECT asset_id, revision FROM asset_access($1,$2,$3) WHERE usable)
    SELECT DISTINCT n.ref FROM need n LEFT JOIN good g ON n.t='asset' AND g.asset_id=n.i AND g.revision=n.r WHERE (n.t='asset' AND g.asset_id IS NULL)
      OR EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r AND v.provenance='unverified')
      OR EXISTS (SELECT 1 FROM capability_versions c WHERE c.org_id=app_org() AND n.t='capability' AND c.capability_id=n.i AND c.revision=n.r AND c.status<>'verified')
      OR EXISTS (SELECT 1 FROM links l WHERE l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required' AND l.valid_until<=$3)
      OR EXISTS (SELECT 1 FROM issues i WHERE i.org_id=app_org() AND i.target_type=n.t AND i.target_id=n.i AND i.target_rev=n.r AND i.severity='critical' AND i.status<>'closed')
      OR EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r AND (r.hard_failure OR r.verdict='fail'))
      OR EXISTS (SELECT 1 FROM links l JOIN asset_details d ON d.org_id=l.org_id AND d.asset_id=l.dst_id AND d.revision=l.dst_rev AND d.details->>'severity'='critical' WHERE l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.dst_type='asset' AND l.relation='contradicted_by')
      OR EXISTS (SELECT 1 FROM adaptation_state s WHERE s.org_id=app_org() AND n.t='capability' AND s.capability_id=n.i AND s.capability_revision=n.r AND s.state='quarantined')
      OR EXISTS (SELECT 1 FROM eval_runs e JOIN eval_plans p USING (org_id,plan_id) WHERE e.org_id=app_org() AND n.t='capability' AND e.hard_failure AND e.contaminated IS NULL AND p.doc->>'capability_ref'=n.i||'@'||n.r)`,
  [...accessParams(ctx), nodes.map((n) => n.type), nodes.map((n) => n.id), nodes.map((n) => n.revision)])).map((r) => r['ref']))
}

/** Versions this person recorded a use of lately and that cannot be used now. One they have lost all access to is not named or counted. `quick`: look closer only where something could be wrong. */
export async function stoppedUses(ctx: Ctx, quick = false) {
  const uses = await ctx.tx.rows(`SELECT ref_type, ref_id, ref_rev, env_id, max(created_at) AS last_used_at FROM uses WHERE org_id=app_org() AND user_id=$1 AND NOT trial AND created_at>$2
    GROUP BY 1,2,3,4 ORDER BY 5 DESC, 1, 2, 3, 4 LIMIT ${MOST_USES}`, [ctx.user.id, new Date(ctx.now.getTime() - RECENT_DAYS * 86_400_000)])
  const nodeOf = (u: Row): Node => ({ type: u['ref_type'], id: u['ref_id'], revision: u['ref_rev'] }), maybe = quick ? await maybeStopped(ctx, uses.map(nodeOf)) : null
  const doubtful = maybe ? uses.filter((u) => maybe.has(nodeRef(nodeOf(u)))) : uses, lost = await allOutOfReach(ctx, doubtful.map(nodeOf)), known = doubtful.filter((u) => !lost.has(nodeRef(nodeOf(u)))), found = new Map<string | null, Awaited<ReturnType<typeof stoppedAll>>>()
  for (const env of new Set(known.map((u) => u['env_id'] as string | null))) found.set(env, await stoppedAll(ctx, known.filter((u) => u['env_id'] === env).map(nodeOf), env))
  return known.flatMap((u) => { const ref = nodeRef(nodeOf(u)), state = found.get(u['env_id'])!.get(ref); return state ? [{ ref, env_id: u['env_id'] as string | null, last_used_at: u['last_used_at'] as Date, state, message: SAID[state] }] : [] })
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
  const uses = [...new Set((await stoppedUses(ctx, true)).map((u) => u.ref))], follow = (await dueFollowUps(ctx)).filter((f) => f.mine)
  const proposals = await ctx.tx.rows(`SELECT s.submission_id, count(*) OVER () AS n FROM submissions s WHERE ${WAITING} ORDER BY s.submitted_at, s.submission_id LIMIT ${FEW}`, who(ctx))
  const n = { stopped_uses: uses.length, proposals: (proposals[0]?.['n'] ?? 0) as number, follow_ups: follow.length }
  if (!n.stopped_uses && !n.proposals && !n.follow_ups) return undefined
  const say = [...(n.stopped_uses ? [`你用过的 ${n.stopped_uses} 个版本现在不能继续使用`] : []), ...(n.proposals ? [`${n.proposals} 条提案等你处理`] : []), ...(n.follow_ups ? [`${n.follow_ups} 个已关闭的问题等你回访`] : [])]
  return { ...n, refs: [...uses.slice(0, FEW), ...proposals.map((p) => p['submission_id'] as string), ...follow.slice(0, FEW).map((f) => f.issue_id)], message: `${say.join('；')}。` }
}
