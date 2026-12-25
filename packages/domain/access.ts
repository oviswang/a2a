/** Shared access checks. Every read, recommendation, link, use, export and download goes through these. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { notFound } from '#core/errors.ts'
import { parseRef } from '#core/util.ts'

export interface AssetAccess { can_see: boolean; can_read: boolean; can_download: boolean; can_export: boolean; can_review: boolean; usable: boolean; reason: string | null
  /** A newer version of it was approved and then stopped. This one keeps working where it is in use, and is not offered in its place. */
  newer_stopped: boolean }
export type NodeType = 'asset' | 'capability' | 'delivery'
export interface Node { type: NodeType; id: string; revision: number }
export const isKeeper = (ctx: Ctx): boolean => ctx.org.permissions.has('maintainer') || ctx.org.permissions.has('owner')

/**
 * Ordinary changes to one asset or capability belong to its assigned maintainer or an owner.
 * Any keeper may still stop something in an emergency; undoing that is an ordinary change.
 */
export async function maintains(ctx: Ctx, type: 'asset' | 'capability', id: string): Promise<boolean> {
  if (ctx.org.permissions.has('owner')) return true
  if (!ctx.org.permissions.has('maintainer')) return false
  const [table, key] = type === 'asset' ? ['assets', 'asset_id'] : ['capabilities', 'capability_id']
  return !!await ctx.tx.one(`SELECT 1 FROM ${table} WHERE org_id=app_org() AND ${key}=$1 AND maintainer_id=$2`, [id, ctx.user.id])
}

/** FROM-clause fragment: `asset_access($1,$2,$3)`; append its three params with accessParams(ctx). */
export const accessParams = (ctx: Ctx): [string, boolean, Date] => [ctx.user.id, ctx.org.trusted, ctx.now]

/** SQL on asset_access `a` and its asset_versions `v`, for the person in $n: they may still review this candidate, so they judge it, by itself or as a part of a capability, before they learn who wrote it. */
export const authorHidden = (user: string): string => `(v.status='candidate' AND a.can_review AND v.author_id<>${user}
  AND NOT EXISTS (SELECT 1 FROM reviews mine WHERE mine.org_id=v.org_id AND mine.reviewer_id=${user} AND mine.reviewer_kind='human' AND ((mine.target_type='asset' AND mine.target_id=v.asset_id AND mine.target_rev=v.revision)
    OR (mine.target_type='capability' AND EXISTS (SELECT 1 FROM links k WHERE k.org_id=v.org_id AND k.src_type='capability' AND k.src_id=mine.target_id AND k.src_rev=mine.target_rev AND k.dst_type='asset' AND k.dst_id=v.asset_id AND k.dst_rev=v.revision AND k.requirement='required'))))
  AND NOT EXISTS (SELECT 1 FROM adjudications mine WHERE mine.org_id=v.org_id AND mine.target_type='asset' AND mine.target_id=v.asset_id AND mine.target_rev=v.revision AND mine.adjudicator_id=${user}))`

/** Who looks after an asset now, by name. Null when that person has left. Also null while nothing of it was ever approved and this person still has to judge a version: a new asset is looked after by whoever wrote it, more often than not, so authorHidden would be for nothing. */
export const maintainerOf = async (ctx: Ctx, assetId: string): Promise<string | null> => (await ctx.tx.one(`SELECT m.alias FROM assets s JOIN memberships m ON m.org_id=s.org_id AND m.user_id=s.maintainer_id AND m.status='active' WHERE s.org_id=app_org() AND s.asset_id=$4
  AND (EXISTS (SELECT 1 FROM asset_versions o WHERE o.org_id=s.org_id AND o.asset_id=s.asset_id AND o.verified_at IS NOT NULL)
    OR NOT EXISTS (SELECT 1 FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE a.asset_id=$4 AND ${authorHidden('$1')}))`, [...accessParams(ctx), assetId]))?.['alias'] ?? null

/** Loads one version the caller may see, or throws NOT_FOUND whether it is missing or hidden. */
export async function assetVersion(ctx: Ctx, id: string, revision: number, need: 'can_see' | 'can_read' | 'can_download' | 'can_review' | 'usable' = 'can_read'): Promise<Row & { access: AssetAccess }> {
  const r = await ctx.tx.one(
    `SELECT v.*, d.details, to_jsonb(a) - 'asset_id' - 'revision' AS access FROM asset_access($1,$2,$3) a
     JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
     LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
     WHERE a.asset_id=$4 AND a.revision=$5`, [...accessParams(ctx), id, revision])
  if (!r || !r['access'].can_see || !r['access'][need]) return notFound()
  return r as Row & { access: AssetAccess }
}

/**
 * Follows `required` links from one fixed version. Hidden or unusable requirements make it
 * unavailable; the caller learns only that, never which one or how many. `blocked` is for the
 * service's own use (impact lists, keeper views) and must not be returned to ordinary members.
 */
export async function requiredClosure(ctx: Ctx, start: Node): Promise<{ available: boolean; assets: { id: string; revision: number }[]; blocked: { node: Node; reason: string }[] }> {
  const nodes = await ctx.tx.rows(
    `WITH RECURSIVE walk(t,i,r,depth,path) AS (
       SELECT $1::text,$2::text,$3::int,0,ARRAY[$1||':'||$2||'@'||$3::text]
       UNION ALL
       SELECT l.dst_type,l.dst_id,l.dst_rev,w.depth+1,w.path||(l.dst_type||':'||l.dst_id||'@'||l.dst_rev) FROM walk w
       JOIN links l ON l.org_id=app_org() AND l.src_type=w.t AND l.src_id=w.i AND l.src_rev=w.r AND l.requirement='required'
       WHERE w.depth<32 AND NOT (l.dst_type||':'||l.dst_id||'@'||l.dst_rev)=ANY(w.path)
         )
     SELECT DISTINCT t,i,r,bool_or(depth>=32) AS too_deep FROM walk GROUP BY t,i,r`, [start.type, start.id, start.revision])
  const expired = await ctx.tx.rows(`SELECT src_type,src_id,src_rev FROM links WHERE org_id=app_org() AND requirement='required' AND valid_until<=$1`, [ctx.now])
  const access = new Map((await ctx.tx.rows('SELECT * FROM asset_access($1,$2,$3) WHERE asset_id=ANY($4)', [...accessParams(ctx), nodes.filter((n) => n['t'] === 'asset').map((n) => n['i'])])).map((a) => [`${a['asset_id']}@${a['revision']}`, a]))
  const blocked: { node: Node; reason: string }[] = [], assets: { id: string; revision: number }[] = []
  for (const n of nodes) {
    const node: Node = { type: n['t'], id: n['i'], revision: n['r'] }
    if (n['too_deep']) blocked.push({ node, reason: 'depth' })
    if (expired.some((e) => e['src_type'] === node.type && e['src_id'] === node.id && e['src_rev'] === node.revision)) blocked.push({ node, reason: 'link_expired' })
    if (node.type !== 'asset') continue
    assets.push({ id: node.id, revision: node.revision })
    const a = access.get(`${node.id}@${node.revision}`)
    if (!a?.['usable']) blocked.push({ node, reason: a?.['can_see'] ? String(a['reason'] ?? 'not_permitted') : 'hidden' })
  }
  return { available: blocked.length === 0, assets, blocked }
}

/** Of these versions, as `id@revision`, the ones that need others at all. For the rest there is nothing to follow. */
export async function needing(ctx: Ctx, assets: { id: string; revision: number }[]): Promise<Set<string>> {
  const linked = assets.length ? await ctx.tx.rows(`SELECT i, r FROM unnest($1::text[],$2::int[]) AS n(i,r) WHERE EXISTS (SELECT 1 FROM links l WHERE l.org_id=app_org() AND l.src_type='asset' AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required')`, [assets.map((a) => a.id), assets.map((a) => a.revision)]) : []
  return new Set(linked.map((n) => `${n['i']}@${n['r']}`))
}
/** Of these versions, as `id@revision`, the ones that need something this person cannot use now. `usable` alone looks at one version by itself. */
export async function lacking(ctx: Ctx, assets: { id: string; revision: number }[]): Promise<Set<string>> {
  const out = await needing(ctx, assets)
  for (const ref of out) { const { id, revision } = parseRef(ref)!; if ((await requiredClosure(ctx, { type: 'asset', id, revision })).available) out.delete(ref) }
  return out
}

/** Whether anything among these versions may not be used for this purpose: by its license or, for a resource, by its allowed uses or what it is itself used under. */
export async function refusesPurpose(ctx: Ctx, assets: { id: string; revision: number }[], purpose: string): Promise<boolean> {
  return !!await ctx.tx.one(
    `SELECT 1 FROM unnest($1::text[],$2::int[]) AS n(i,r) JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id
     LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision AND v.kind='resource' LEFT JOIN licenses u ON u.org_id=v.org_id AND u.license_id=d.details->>'rights_ref'
     WHERE NOT $3=ANY(l.purposes) OR NOT $3=ANY(u.purposes) OR (jsonb_typeof(d.details->'allowed_uses')='array' AND NOT d.details->'allowed_uses' ? $3) LIMIT 1`, [assets.map((a) => a.id), assets.map((a) => a.revision), purpose])
}

/** The facts, standards and resources among these versions that have a newer one this person may use. What rests on them needs another look, and keeps working meanwhile. */
export async function outdated(ctx: Ctx, assets: { id: string; revision: number }[]): Promise<{ ref: string; newer: string }[]> {
  if (!assets.length) return []
  const rows = await ctx.tx.rows(
    `SELECT DISTINCT n.i, n.r, v.revision AS newer FROM unnest($4::text[],$5::int[]) AS n(i,r)
     JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=n.i AND v.revision>n.r AND v.kind IN ('knowledge','judgment','resource')
     JOIN asset_access($1,$2,$3) a ON a.asset_id=v.asset_id AND a.revision=v.revision AND a.usable ORDER BY 1,2,3 DESC`,
    [...accessParams(ctx), assets.map((a) => a.id), assets.map((a) => a.revision)])
  const short = await lacking(ctx, rows.map((r) => ({ id: r['i'], revision: r['newer'] }))), latest = new Map<string, string>()
  for (const r of rows) { const ref = `${r['i']}@${r['r']}`, newer = `${r['i']}@${r['newer']}`; if (!latest.has(ref) && !short.has(newer)) latest.set(ref, newer) }
  return [...latest].map(([ref, newer]) => ({ ref, newer }))
}

/** Any change that narrows rights must call this in the same transaction: pending and finished exports stop matching at once. */
export async function rightsNarrowed(ctx: Ctx, cause: string, ref: string): Promise<void> {
  const r = await ctx.tx.one('UPDATE orgs SET rights_epoch=rights_epoch+1 WHERE id=$1 RETURNING rights_epoch', [ctx.org.id])
  await ctx.enqueue('impact.rebuild', `${ref}:${r!['rights_epoch']}`, { cause, ref })
}
