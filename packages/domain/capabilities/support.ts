/** What approvals and recommendations stand on now: which have to be reviewed again, and which were reviewed by a standard that has moved on. Changes nothing. */
import type { Ctx } from '#core/types.ts'
import type { Reads, Row } from '#core/db.ts'
import { formatRef, parseRef } from '#core/util.ts'
import type { Node } from '#domain/access.ts'
import { suspect } from '#domain/assets/caution.ts'
import { reaches } from '#domain/assets/beside.ts'
import { NODES, nodeParams, nodeRef, parseNode, requiredNodes } from './graph.ts'
import { contested, OPINION, passFaults, rubricFaults, voidedWhole } from './state.ts'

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
 * Current approvals whose passes by one standard are all by versions of it that have been replaced, have passed their date or wait for a new review themselves. `rubrics` has one list for each such standard.
 * A newer version for a part of what the approval is for counts as well, one for something else altogether does not.
 * Every standard is looked at by itself: that another one was used, or the general one, answers nothing about this one, and only a pass by a current version of it does. Where a standard has no newer
 * version that could be used here nothing could be done about it alone, so that is told only when nothing else supports the approval.
 * They stand: a review keeps the meaning its standard had then. If a judgment only had to be reviewed again, stopping all that was ever measured by it would punish correcting a mistake.
 */
export async function movedOn(ctx: Ctx, { rows, fault }: Awaited<ReturnType<typeof rests>>): Promise<{ node: Node; rubrics: string[][] }[]> {
  const passes = rows.filter((r) => !fault(r)), rubrics = [...new Set(passes.map((r) => r['rubric_ref'] as string))].flatMap((ref) => parseRef(ref) ?? [])
  const moved = await ctx.tx.rows(`SELECT q.asset_id||'@'||q.revision AS ref, x.newest FROM unnest($1::text[],$2::int[]) AS n(i,r) JOIN asset_versions q ON q.org_id=app_org() AND q.asset_id=n.i AND q.revision=n.r
      JOIN licenses l ON l.org_id=q.org_id AND l.license_id=q.license_id LEFT JOIN asset_details d ON d.org_id=q.org_id AND d.asset_id=q.asset_id AND d.revision=q.revision
      CROSS JOIN LATERAL (SELECT max(n.revision) AS newest FROM asset_versions n WHERE n.org_id=q.org_id AND n.asset_id=q.asset_id AND n.revision>q.revision AND n.status='verified') x
    WHERE q.status='retired' OR q.revalidate_at<=$3 OR l.valid_until<=$3 OR as_deadline(d.details->>'valid_until')<=$3 OR x.newest IS NOT NULL`, [rubrics.map((r) => r.id), rubrics.map((r) => r.revision), ctx.now])
  const old = new Set([...(await suspect(ctx, rubrics)).map((r) => formatRef(r.id, r.revision)), ...moved.map((r) => r['ref'] as string)]), next = new Map(moved.flatMap((r) => (r['newest'] ? [[r['ref'] as string, formatRef(parseRef(r['ref'])!.id, r['newest'])] as const] : [])))
  if (!old.size) return []
  // Its own text, which measured a first judgment, is no standard that could move on.
  const by = new Map<string, { node: Node; standards: Map<string, string[]> }>()
  for (const r of passes) {
    const node = nodeOf(r), x = by.get(nodeRef(node)) ?? { node, standards: new Map<string, string[]>() }, ref = r['rubric_ref'] as string, id = ref.split('@')[0]!, refs = x.standards.get(id) ?? []
    if (ref !== formatRef(node.id, node.revision) && !refs.includes(ref)) x.standards.set(id, [...refs, ref])
    by.set(nodeRef(node), x)
  }
  const target = (n: Node, ref: string): Row => ({ target_type: n.type, target_id: n.id, target_rev: n.revision, rubric_ref: ref }), stale = (refs: string[]): boolean => refs.every((ref) => old.has(ref))
  const wide = await rubricFaults(ctx.tx, [...by.values()].flatMap((x) => [...x.standards.values()].flatMap((refs) => refs.flatMap((ref) => (stale(refs) && next.has(ref) ? [target(x.node, next.get(ref)!)] : [])))))
  const at = new Map((await ctx.tx.rows(`SELECT n.t||':'||n.i||'@'||n.r AS ref, coalesce(a.applicability,c.applicability) AS applicability FROM ${NODES} LEFT JOIN asset_versions a ON n.t='asset' AND a.org_id=app_org() AND a.asset_id=n.i AND a.revision=n.r
      LEFT JOIN delivery_versions d ON n.t='delivery' AND d.org_id=app_org() AND d.delivery_variant_id=n.i AND d.revision=n.r LEFT JOIN capability_versions c ON n.t<>'asset' AND c.org_id=app_org() AND c.capability_id=coalesce(d.capability_id,n.i) AND c.revision=coalesce(d.capability_revision,n.r)`,
  nodeParams([...[...by.values()].map((x) => x.node), ...[...new Set(next.values())].map((ref): Node => ({ type: 'asset', ...parseRef(ref)! }))]))).map((r) => [r['ref'] as string, r]))
  const speaks = (node: Node, ref: string): boolean => { const why = wide(target(node, ref)), v = at.get(nodeRef(node)), p = at.get(`asset:${ref}`); return !why || why === 'out_of_scope' && !!v?.['applicability'] && !!p?.['applicability'] && !!reaches(v, p) }
  const all = [...by.values()].map(({ node, standards }) => {
    const each = [...standards.values()], nothing = each.every(stale)
    return { node, rubrics: each.filter((refs) => stale(refs) && (nothing || refs.some((ref) => next.has(ref) && speaks(node, next.get(ref)!)))).map((refs) => refs.sort()).sort((a, b) => (a[0]! < b[0]! ? -1 : 1)) }
  }).filter((x) => x.rubrics.length)
  const replaced = new Set((await ctx.tx.rows(`SELECT n.t||':'||n.i||'@'||n.r AS ref FROM ${NODES} WHERE EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision>n.r AND v.status='verified')
    OR EXISTS (SELECT 1 FROM capability_versions v WHERE v.org_id=app_org() AND n.t='capability' AND v.capability_id=n.i AND v.revision>n.r AND v.status='verified')`, nodeParams(all.map((x) => x.node)))).map((r) => r['ref']))
  return all.filter((x) => !replaced.has(nodeRef(x.node)))
}
