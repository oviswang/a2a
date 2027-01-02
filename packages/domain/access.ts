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
 * How many others here may take a proposal or approve: active maintainers and owners besides the caller. None means that the caller's own work waits
 * for somebody who does not exist yet. A number only, so it names nobody.
 */
export const otherKeepers = async (c: Ctx): Promise<number> => (await c.tx.one(`SELECT count(*)::int AS n FROM memberships WHERE org_id=$1 AND user_id<>$2 AND status='active' AND permissions && '{maintainer,owner}'`, [c.org.id, c.user.id]))!['n']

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
/**
 * SQL: `by` looks after this asset and still may, and no version of it was for fewer people than `scope`. What opens one is for an owner: another keeper
 * may not see what they would open.
 */
export const OTHERS_DECIDE = (asset: string, by: string, scope: string): string => `(${scope}<>'restricted' AND EXISTS (SELECT 1 FROM assets k JOIN memberships h ON h.org_id=k.org_id AND h.user_id=k.maintainer_id WHERE k.org_id=app_org() AND k.asset_id=${asset} AND k.maintainer_id=${by}
  AND h.status='active' AND h.permissions && '{maintainer,owner}') AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=app_org() AND n.asset_id=${asset} AND n.scope NOT IN ('org',${scope})))`
/** SQL: what revision $2 of asset $1 would open to $3: an earlier one was for fewer people, and none since then that was approved for as many. */
export const OPENED = `EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=app_org() AND n.asset_id=$1 AND n.revision<$2 AND $3::text<>'restricted' AND n.scope NOT IN ('org',$3)
  AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=n.org_id AND w.asset_id=n.asset_id AND w.revision>n.revision AND w.verified_at IS NOT NULL AND w.scope IN ('org',$3)))`
/** Told to whoever decides on that. Not which version it was, nor anything of it: they may not see it. */
export const OPENS = '以前有一个版本，完整内容只给一部分人看。这个版本会给更多人看。请先确认，里面没有原来不让大家看到的内容。'
/**
 * Who may take a proposal to an asset and approve the version it became: whoever maintains() it, and, when the change is by its maintainer and opens nothing,
 * every other keeper too. Else it would wait for nobody, or for an owner who is not told. Never for its author, and for nothing else that maintains() guards.
 */
export const mayDecide = async (ctx: Ctx, assetId: string, by: string, scope: string): Promise<boolean> => await maintains(ctx, 'asset', assetId)
  || isKeeper(ctx) && by !== ctx.user.id && !!await ctx.tx.one(`SELECT 1 WHERE ${OTHERS_DECIDE('$1', '$2', '$3::text')}`, [assetId, by, scope])

/** FROM-clause fragment: `asset_access($1,$2,$3)`; append its three params with accessParams(ctx). */
export const accessParams = (ctx: Ctx): [string, boolean, Date] => [ctx.user.id, ctx.org.trusted, ctx.now]

/** SQL on asset_access `a` and its asset_versions `v`, for the person in $n: they may still review this candidate, so they judge it, with every case that has to pass, before they learn who wrote it. */
export const authorHidden = (user: string): string => `(v.status='candidate' AND a.can_review AND v.author_id<>${user} AND NOT has_judged(${user},v.asset_id,v.revision))`

/** Whether the maintainer of `s` in assets may be named to this caller: not while that could tell who wrote what they still have to judge. */
export const KEEPER_SHOWN = `(EXISTS (SELECT 1 FROM asset_versions o WHERE o.org_id=s.org_id AND o.asset_id=s.asset_id AND o.verified_at IS NOT NULL)
    OR NOT EXISTS (SELECT 1 FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE a.asset_id=s.asset_id AND ${authorHidden('$1')}))`
/** Who looks after an asset now, by name. Null when that person has left. Also null while nothing of it was ever approved and this person still has to judge a version: a new asset is looked after by whoever wrote it, more often than not, so authorHidden would be for nothing. */
export const maintainerOf = async (ctx: Ctx, assetId: string): Promise<string | null> => (await ctx.tx.one(`SELECT m.alias FROM assets s JOIN memberships m ON m.org_id=s.org_id AND m.user_id=s.maintainer_id AND m.status='active' WHERE s.org_id=app_org() AND s.asset_id=$4 AND ${KEEPER_SHOWN}`, [...accessParams(ctx), assetId]))?.['alias'] ?? null

/** SQL on asset_versions `v` and its asset_details `d`: somebody else has changed this table or long text since it was kept, so it is not its author's alone to end. */
const OTHERS_CHANGED = `(d.details ? 'document' AND EXISTS (SELECT 1 FROM asset_text_changes h WHERE h.org_id=v.org_id AND h.asset_id=v.asset_id AND h.by_id<>v.author_id AND h.count>0))`
/** Loads one version the caller may see, or throws NOT_FOUND whether it is missing or hidden. */
export async function assetVersion(ctx: Ctx, id: string, revision: number, need: 'can_see' | 'can_read' | 'can_download' | 'can_review' | 'usable' = 'can_read'): Promise<Row & { access: AssetAccess }> {
  const r = await ctx.tx.one(
    `SELECT v.*, d.details, ${OTHERS_CHANGED} AS others_changed, to_jsonb(a) - 'asset_id' - 'revision' AS access FROM asset_access($1,$2,$3) a
     JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
     LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
     WHERE a.asset_id=$4 AND a.revision=$5`, [...accessParams(ctx), id, revision])
  if (!r || !r['access'].can_see || !r['access'][need]) return notFound()
  return r as Row & { access: AssetAccess }
}

const keyOf = (n: Node): string => `${n.type}:${n.id}@${n.revision}`
export interface RequiredLink { to: Node; at: Date; lapsed: boolean }
/** The `required` links of these versions and of everything they need. Read once for all of them; `reach` then follows them for each without asking again. */
export async function requiredLinks(ctx: Pick<Ctx, 'tx' | 'now'>, start: Node[]) {
  const from = new Map<string, RequiredLink[]>()
  for (const l of !start.length ? [] : await ctx.tx.rows(`WITH RECURSIVE walk(t,i,r) AS (SELECT * FROM unnest($1::text[],$2::text[],$3::int[])
      UNION SELECT l.dst_type,l.dst_id,l.dst_rev FROM walk w JOIN links l ON l.org_id=app_org() AND l.src_type=w.t AND l.src_id=w.i AND l.src_rev=w.r AND l.requirement='required')
    SELECT w.*, l.dst_type, l.dst_id, l.dst_rev, l.created_at, coalesce(l.valid_until<=$4,false) AS lapsed FROM walk w JOIN links l ON l.org_id=app_org() AND l.src_type=w.t AND l.src_id=w.i AND l.src_rev=w.r AND l.requirement='required'
    ORDER BY w.t, w.i, w.r, l.dst_type, l.dst_id, l.dst_rev`, [start.map((n) => n.type), start.map((n) => n.id), start.map((n) => n.revision), ctx.now])) {
    const key = keyOf({ type: l['t'], id: l['i'], revision: l['r'] }), link = { to: { type: l['dst_type'], id: l['dst_id'], revision: l['dst_rev'] }, at: l['created_at'], lapsed: l['lapsed'] } as RequiredLink
    if (!from.get(key)?.push(link)) from.set(key, [link])
  }
  const of = (n: Node): RequiredLink[] => from.get(keyOf(n)) ?? []
  /** These and everything they need, each once, nearest first. */
  const reach = (start: Node[]): Node[] => { const out = new Map(start.map((n) => [keyOf(n), n])); for (const n of out.values()) for (const { to } of of(n)) if (!out.has(keyOf(to))) out.set(keyOf(to), to); return [...out.values()] }
  return { of, reach }
}
export type RequiredLinks = Awaited<ReturnType<typeof requiredLinks>>

/** What this person may do with each of these asset versions, by `asset:id@revision`. Other kinds of versions are passed over. */
export async function accessTo(ctx: Ctx, nodes: Node[]): Promise<Map<string, AssetAccess>> {
  const assets = [...new Map(nodes.filter((n) => n.type === 'asset').map((n) => [keyOf(n), n])).values()]
  // Named twice, so that only these are looked at and not everything the organization has.
  return new Map((assets.length ? await ctx.tx.rows('SELECT a.* FROM asset_access($1,$2,$3) a JOIN unnest($4::text[],$5::int[]) AS n(i,r) ON a.asset_id=n.i AND a.revision=n.r WHERE a.asset_id=ANY($4)', [...accessParams(ctx), assets.map((n) => n.id), assets.map((n) => n.revision)]) : [])
    .map((a) => [keyOf({ type: 'asset', id: a['asset_id'], revision: a['revision'] }), a as unknown as AssetAccess]))
}

/** The same for several people at once, each as they are on a trusted page, by person. For the service's own use: it says what others may do. */
export async function accessOfAll(ctx: Ctx, people: string[], nodes: Node[]): Promise<Map<string, Map<string, AssetAccess>>> {
  const assets = [...new Map(nodes.filter((n) => n.type === 'asset').map((n) => [keyOf(n), n])).values()], out = new Map(people.map((id) => [id, new Map<string, AssetAccess>()]))
  for (const a of !assets.length || !people.length ? [] : await ctx.tx.rows('SELECT p.u, a.* FROM unnest($1::text[]) AS p(u) CROSS JOIN LATERAL asset_access(p.u,true,$2) a JOIN unnest($3::text[],$4::int[]) AS n(i,r) ON a.asset_id=n.i AND a.revision=n.r WHERE a.asset_id=ANY($3)', [people, ctx.now, assets.map((n) => n.id), assets.map((n) => n.revision)]))
    out.get(a['u'])!.set(keyOf({ type: 'asset', id: a['asset_id'], revision: a['revision'] }), a as unknown as AssetAccess)
  return out
}

export interface Closure { available: boolean; assets: { id: string; revision: number }[]; blocked: { node: Node; reason: string }[] }
const DEEPEST = 32
/**
 * Follows `required` links from fixed versions, for each by itself. Hidden or unusable requirements make it
 * unavailable; the caller learns only that, never which one or how many. `blocked` is for the
 * service's own use (impact lists, keeper views) and must not be returned to ordinary members.
 * `links` and `access` hold what was read about the starts and everything they need.
 */
export async function closuresOf(ctx: Ctx, start: Node[], links: RequiredLinks, access: Map<string, AssetAccess>): Promise<Closure[]> {
  const found = start.map((n) => links.reach([n])), long = [...start.keys()].filter((n) => found[n]!.length > DEEPEST), walked = new Map<number, Map<string, boolean>>()
  // A way of 32 steps has 33 different versions on it, so only these can be too deep. Whether one is has to be walked.
  for (const n of !long.length ? [] : await ctx.tx.rows(
    `WITH RECURSIVE walk(s,t,i,r,depth,path) AS (
       SELECT s::int,t,i,r,0,ARRAY[t||':'||i||'@'||r] FROM unnest($1::text[],$2::text[],$3::int[]) WITH ORDINALITY AS n(t,i,r,s)
       UNION ALL
       SELECT w.s,l.dst_type,l.dst_id,l.dst_rev,w.depth+1,w.path||(l.dst_type||':'||l.dst_id||'@'||l.dst_rev) FROM walk w
       JOIN links l ON l.org_id=app_org() AND l.src_type=w.t AND l.src_id=w.i AND l.src_rev=w.r AND l.requirement='required'
       WHERE w.depth<${DEEPEST} AND NOT (l.dst_type||':'||l.dst_id||'@'||l.dst_rev)=ANY(w.path)
         )
     SELECT s,t,i,r,bool_or(depth>=${DEEPEST}) AS too_deep FROM walk GROUP BY s,t,i,r`, [long.map((n) => start[n]!.type), long.map((n) => start[n]!.id), long.map((n) => start[n]!.revision)])) {
    const at = long[n['s'] - 1]!, key = keyOf({ type: n['t'], id: n['i'], revision: n['r'] })
    if (!walked.get(at)?.set(key, n['too_deep'])) walked.set(at, new Map([[key, n['too_deep']]]))
  }
  return found.map((nodes, n): Closure => {
    const depth = walked.get(n), blocked: Closure['blocked'] = [], assets: Closure['assets'] = []
    for (const node of nodes.filter((x) => !depth || depth.has(keyOf(x))).sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : a.revision - b.revision))) {
      if (depth?.get(keyOf(node))) blocked.push({ node, reason: 'depth' })
      if (links.of(node).some((l) => l.lapsed)) blocked.push({ node, reason: 'link_expired' })
      if (node.type !== 'asset') continue
      assets.push({ id: node.id, revision: node.revision })
      const a = access.get(keyOf(node))
      if (!a?.usable) blocked.push({ node, reason: a?.can_see ? String(a.reason ?? 'not_permitted') : 'hidden' })
    }
    return { available: blocked.length === 0, assets, blocked }
  })
}
/** The same for versions of which nothing was read yet. */
export async function requiredClosures(ctx: Ctx, start: Node[]): Promise<Closure[]> {
  const links = await requiredLinks(ctx, start)
  return closuresOf(ctx, start, links, await accessTo(ctx, links.reach(start)))
}
export const requiredClosure = async (ctx: Ctx, start: Node): Promise<Closure> => (await requiredClosures(ctx, [start]))[0]!

/** Of these versions, as `id@revision`, the ones that need others at all. For the rest there is nothing to follow. */
export async function needing(ctx: Ctx, assets: { id: string; revision: number }[]): Promise<Set<string>> {
  const linked = assets.length ? await ctx.tx.rows(`SELECT i, r FROM unnest($1::text[],$2::int[]) AS n(i,r) WHERE EXISTS (SELECT 1 FROM links l WHERE l.org_id=app_org() AND l.src_type='asset' AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required')`, [assets.map((a) => a.id), assets.map((a) => a.revision)]) : []
  return new Set(linked.map((n) => `${n['i']}@${n['r']}`))
}
/** Of these versions, as `id@revision`, the ones that need something this person cannot use now. `usable` alone looks at one version by itself. */
export async function lacking(ctx: Ctx, assets: { id: string; revision: number }[]): Promise<Set<string>> {
  const out = await needing(ctx, assets), refs = [...out], closures = await requiredClosures(ctx, refs.map((ref) => ({ type: 'asset', ...parseRef(ref)! })))
  for (const [n, ref] of refs.entries()) if (closures[n]!.available) out.delete(ref)
  return out
}

/** Whether anything among these versions may not be used for this purpose: by its license or, for a resource, by its allowed uses or what it is itself used under. */
export const refusesPurpose = async (ctx: Ctx, assets: { id: string; revision: number }[], purpose: string): Promise<boolean> => (await refusing(ctx, assets, purpose)).size > 0
/** Which of them, as `id@revision`. */
export async function refusing(ctx: Ctx, assets: { id: string; revision: number }[], purpose: string): Promise<Set<string>> {
  return new Set((await ctx.tx.rows(
    `SELECT DISTINCT n.i||'@'||n.r AS ref FROM unnest($1::text[],$2::int[]) AS n(i,r) JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id
     LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision AND v.kind='resource' LEFT JOIN licenses u ON u.org_id=v.org_id AND u.license_id=d.details->>'rights_ref'
     WHERE NOT $3=ANY(l.purposes) OR NOT $3=ANY(u.purposes) OR (jsonb_typeof(d.details->'allowed_uses')='array' AND NOT d.details->'allowed_uses' ? $3)`, [assets.map((a) => a.id), assets.map((a) => a.revision), purpose])).map((n) => n['ref']))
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
