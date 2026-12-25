/** What approvals and recommendations stand on now: which have to be reviewed again, and which were reviewed by a standard that has moved on. Changes nothing. */
import type { Ctx } from '#core/types.ts'
import type { Reads, Row } from '#core/db.ts'
import { formatRef, parseRef } from '#core/util.ts'
import type { Node } from '#domain/access.ts'
import { suspect } from '#domain/assets/caution.ts'
import { NODES, nodeParams, nodeRef, parseNode, requiredNodes } from './graph.ts'
import { contested, OPINION, passFaults, voidedWhole } from './state.ts'

const nodeOf = (r: Row): Node => ({ type: r['target_type'], id: r['target_id'], revision: r['target_rev'] })
const distinct = (nodes: Node[]): Node[] => [...new Map(nodes.map((n) => [nodeRef(n), n])).values()]
/** Every independent pass on something approved or recommended, and what is wrong with it. */
export async function rests(tx: Reads): Promise<{ rows: Row[]; fault: (r: Row) => string | null }> {
  const rows = await tx.rows(`SELECT ${OPINION} FROM reviews r WHERE r.org_id=app_org() AND r.independent AND r.reviewer_kind='human' AND r.verdict='pass' AND CASE r.target_type WHEN 'asset' THEN EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=r.org_id AND v.asset_id=r.target_id AND v.revision=r.target_rev AND v.status='verified')
    WHEN 'capability' THEN EXISTS (SELECT 1 FROM capability_versions v WHERE v.org_id=r.org_id AND v.capability_id=r.target_id AND v.revision=r.target_rev AND v.status='verified')
    ELSE EXISTS (SELECT 1 FROM defaults d WHERE d.org_id=r.org_id AND d.delivery_variant_id=r.target_id AND d.delivery_revision=r.target_rev AND d.status='active') END ORDER BY r.target_type, r.target_id, r.target_rev, r.review_id`)
  return { rows, fault: await passFaults(tx, rows) }
}

export interface Unsupported { node: Node; reviews: { review_id: string; rubric_ref: string; env_id: string | null; fault: string }[]; needs: string[] }
/**
 * Approvals that are not recommended until something is reviewed again. `reviews`: its own passes that no longer count.
 * Empty when it is only stopped by something it needs: then `needs` names that, so that whoever asks why a recommendation stopped finds it under its own name.
 */
export async function unsupported(tx: Reads, { rows, fault }: Awaited<ReturnType<typeof rests>>): Promise<Unsupported[]> {
  const bad = rows.filter(fault), out = new Map<string, Unsupported>(), from: { node: Node; env: string | null }[] = []
  const entry = (node: Node): Unsupported => { const key = nodeRef(node), x = out.get(key) ?? { node, reviews: [], needs: [] }; out.set(key, x); return x }
  for (const env of new Set(bad.map((r) => r['env_id'] as string | null))) {
    const mine = bad.filter((r) => r['env_id'] === env), nodes = distinct(mine.map(nodeOf)), stopped = await contested(tx, nodes, env), lost = nodes.filter((n) => stopped.has(nodeRef(n)))
    for (const r of mine) if (stopped.has(nodeRef(nodeOf(r)))) entry(nodeOf(r)).reviews.push({ review_id: r['review_id'], rubric_ref: r['rubric_ref'], env_id: env, fault: fault(r)! })
    // Parts approved together with one of them follow it, and stop whatever else they are in.
    if (lost.length) from.push(...[...lost, ...(await voidedWhole(tx, await requiredNodes(tx, lost), env)).map((ref) => parseNode(ref))].map((node) => ({ node, env })))
  }
  for (const r of !from.length ? [] : await tx.rows(`WITH RECURSIVE walk(cause,env,t,i,r) AS (SELECT n.t||':'||n.i||'@'||n.r, n.env, n.t, n.i, n.r FROM unnest($1::text[],$2::text[],$3::int[],$4::text[]) AS n(t,i,r,env)
      UNION SELECT w.cause,w.env,x.* FROM walk w CROSS JOIN LATERAL (SELECT l.src_type,l.src_id,l.src_rev FROM links l WHERE l.org_id=app_org() AND l.dst_type=w.t AND l.dst_id=w.i AND l.dst_rev=w.r AND l.requirement='required'
        UNION ALL SELECT 'capability',d.capability_id,d.capability_revision FROM defaults d WHERE w.t='delivery' AND d.org_id=app_org() AND d.delivery_variant_id=w.i AND d.delivery_revision=w.r) x)
    SELECT DISTINCT w.cause, w.t AS target_type, w.i AS target_id, w.r AS target_rev FROM walk w WHERE CASE w.t WHEN 'asset' THEN EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND v.asset_id=w.i AND v.revision=w.r AND v.status='verified')
      WHEN 'capability' THEN EXISTS (SELECT 1 FROM defaults d WHERE d.org_id=app_org() AND d.capability_id=w.i AND d.capability_revision=w.r AND d.status='active' AND (w.env IS NULL OR d.env_id=w.env)) END ORDER BY 2,3,4,1`, [...nodeParams(from.map((x) => x.node)), from.map((x) => x.env)])) {
    if (r['cause'] !== nodeRef(nodeOf(r)) && !out.get(nodeRef(nodeOf(r)))?.reviews.length) entry(nodeOf(r)).needs.push(r['cause'])
  }
  return [...out.values()]
}

/**
 * Current approvals whose every counting pass was measured by a judgment that has a newer version, has passed its date, or waits for a new review itself.
 * They stand: a review keeps the meaning its standard had then. If a judgment only had to be reviewed again, stopping all that was ever measured by it would punish correcting a mistake.
 */
export async function movedOn(ctx: Ctx, { rows, fault }: Awaited<ReturnType<typeof rests>>): Promise<{ node: Node; rubrics: string[] }[]> {
  const passes = rows.filter((r) => !fault(r)), rubrics = [...new Set(passes.map((r) => r['rubric_ref'] as string))].flatMap((ref) => parseRef(ref) ?? [])
  const old = new Set([...(await suspect(ctx, rubrics)).map((r) => formatRef(r.id, r.revision)), ...(await ctx.tx.rows(`SELECT q.asset_id||'@'||q.revision AS ref FROM unnest($1::text[],$2::int[]) AS n(i,r) JOIN asset_versions q ON q.org_id=app_org() AND q.asset_id=n.i AND q.revision=n.r
      JOIN licenses l ON l.org_id=q.org_id AND l.license_id=q.license_id LEFT JOIN asset_details d ON d.org_id=q.org_id AND d.asset_id=q.asset_id AND d.revision=q.revision
    WHERE q.status='retired' OR q.revalidate_at<=$3 OR l.valid_until<=$3 OR as_deadline(d.details->>'valid_until')<=$3 OR EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=q.org_id AND n.asset_id=q.asset_id AND n.revision>q.revision AND n.status='verified')`, [rubrics.map((r) => r.id), rubrics.map((r) => r.revision), ctx.now])).map((r) => r['ref'])])
  if (!old.size) return []
  // Its own text, which measured a first judgment, is no standard that could move on.
  const by = new Map<string, { node: Node; rubrics: string[] }>()
  for (const r of passes) { const node = nodeOf(r), x = by.get(nodeRef(node)) ?? { node, rubrics: [] }; if (r['rubric_ref'] !== formatRef(node.id, node.revision) && !x.rubrics.includes(r['rubric_ref'])) x.rubrics.push(r['rubric_ref']); by.set(nodeRef(node), x) }
  const all = [...by.values()].filter((x) => x.rubrics.length && x.rubrics.every((ref) => old.has(ref)))
  const replaced = new Set((await ctx.tx.rows(`SELECT n.t||':'||n.i||'@'||n.r AS ref FROM ${NODES} WHERE EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision>n.r AND v.status='verified')
    OR EXISTS (SELECT 1 FROM capability_versions v WHERE v.org_id=app_org() AND n.t='capability' AND v.capability_id=n.i AND v.revision>n.r AND v.status='verified')`, nodeParams(all.map((x) => x.node)))).map((r) => r['ref']))
  return all.filter((x) => !replaced.has(nodeRef(x.node))).map((x) => ({ ...x, rubrics: x.rubrics.sort() }))
}
