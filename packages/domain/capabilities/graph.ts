/** Fixed-version links: references, visibility of endpoints, cycle checks and impact. */
import type { Ctx } from '#core/types.ts'
import type { Reads, Row, Tx } from '#core/db.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { newId, parseRef } from '#core/util.ts'
import { accessParams, assetVersion, isKeeper, maintains, type Node, type NodeType } from '#domain/access.ts'
import type { Kind } from '#contracts/kinds.ts'
import type { Job } from '#domain/worker.ts'

export const nodeRef = (n: Node): string => `${n.type}:${n.id}@${n.revision}`
/** 'asset:skill@2' → node. With a default type, 'skill@2' is accepted too. Floating versions never are. */
export function parseNode(ref: string, fallback?: NodeType): Node {
  const m = /^(?:(asset|capability|delivery):)?(.+)$/.exec(ref), p = m && parseRef(m[2]!), type = (m?.[1] as NodeType | undefined) ?? fallback
  if (!p || !type) return fail('INVALID', '引用必须写明固定版本，例如 asset:skill@2。')
  return { type, ...p }
}
/** SQL source for a node list passed as parameters $1..$3 with nodeParams. */
export const NODES = 'unnest($1::text[],$2::text[],$3::int[]) AS n(t,i,r)'
export const nodeParams = (nodes: Node[]) => [nodes.map((n) => n.type), nodes.map((n) => n.id), nodes.map((n) => n.revision)]
const toNode = (r: Row): Node => ({ type: r['t'], id: r['i'], revision: r['r'] })

/** Everything reachable over required links, the start included. UNION visits each node once, so it always ends. */
export async function requiredNodes(tx: Reads, start: Node[]): Promise<Node[]> {
  return (await tx.rows(`WITH RECURSIVE walk(t,i,r) AS (SELECT * FROM ${NODES}
      UNION SELECT l.dst_type,l.dst_id,l.dst_rev FROM walk w JOIN links l ON l.org_id=app_org() AND l.src_type=w.t AND l.src_id=w.i AND l.src_rev=w.r AND l.requirement='required')
    SELECT * FROM walk`, nodeParams(start))).map(toNode)
}
/** Everything that needs one of these nodes, directly or not. The start is not included. */
export async function dependents(tx: Tx, start: Node[]): Promise<Node[]> {
  const from = new Set(start.map(nodeRef))
  return (await tx.rows(`WITH RECURSIVE walk(t,i,r) AS (SELECT * FROM ${NODES}
      UNION SELECT l.src_type,l.src_id,l.src_rev FROM walk w JOIN links l ON l.org_id=app_org() AND l.dst_type=w.t AND l.dst_id=w.i AND l.dst_rev=w.r AND l.requirement='required')
    SELECT * FROM walk ORDER BY t,i,r`, nodeParams(start))).map(toNode).filter((n) => !from.has(nodeRef(n)))
}

/** People who wrote, submitted or packaged any of these versions. None of them can review independently. */
export async function authorsOf(tx: Tx, nodes: Node[]): Promise<Set<string>> {
  const rows = await tx.rows(
    `WITH n AS (SELECT * FROM ${NODES}), a AS (SELECT v.author_id, v.submission_id FROM n JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r)
     SELECT author_id AS u FROM a UNION SELECT s.submitter_id FROM a JOIN submissions s ON s.org_id=app_org() AND s.submission_id=a.submission_id
     UNION SELECT c.author_id FROM n JOIN capability_versions c ON c.org_id=app_org() AND n.t='capability' AND c.capability_id=n.i AND c.revision=n.r
     UNION SELECT d.created_by FROM n JOIN delivery_versions d ON d.org_id=app_org() AND n.t='delivery' AND d.delivery_variant_id=n.i AND d.revision=n.r`, nodeParams(nodes))
  return new Set(rows.map((r) => r['u'] as string))
}

/** May this person judge the target? They must be able to read all of it, and be a keeper or hold a review grant. */
export async function mayReview(ctx: Ctx, nodes: Node[]): Promise<boolean> {
  const assets = nodes.filter((n) => n.type === 'asset')
  const r = await ctx.tx.one(`SELECT count(*) FILTER (WHERE a.can_read)::int AS readable, coalesce(bool_or(a.can_review),false) AS granted
    FROM asset_access($1,$2,$3) a JOIN unnest($4::text[],$5::int[]) AS n(i,r) ON a.asset_id=n.i AND a.revision=n.r`,
    [...accessParams(ctx), assets.map((n) => n.id), assets.map((n) => n.revision)])
  return r!['readable'] === assets.length && (isKeeper(ctx) || r!['granted'])
}

/** Whether this person has given an opinion on exactly this version, or settled those of others. A review that ran nothing judged nothing. */
const judged = async (ctx: Ctx, target: Node): Promise<'ruling' | 'review' | undefined> => (await ctx.tx.one(`SELECT 'ruling' AS did FROM adjudications WHERE org_id=app_org() AND target_type=$1 AND target_id=$2 AND target_rev=$3 AND adjudicator_id=$4
    UNION ALL SELECT 'review' FROM reviews WHERE org_id=app_org() AND target_type=$1 AND target_id=$2 AND target_rev=$3 AND reviewer_id=$4 AND reviewer_kind='human' AND verdict<>'not_run' ORDER BY 1 DESC LIMIT 1`, [target.type, target.id, target.revision, ctx.user.id]))?.['did']
/**
 * Someone who may still give or settle an opinion on an unapproved version, and has not. They should judge the work before learning whose it is, or what others think of it.
 * null: nothing is left to judge. An empty list: they gave no opinion yet, and are told nothing of others. Otherwise the cases that somebody marked as having to pass and
 * that they have not run, so that an opinion on something else does not open the one that needs a second person who has not read the first. Who marked them, and with what result, is not said.
 */
export async function yetToJudge(ctx: Ctx, target: Node, nodes: Node[], envId: string | null = null): Promise<string[] | null> {
  if ((await authorsOf(ctx.tx, nodes)).has(ctx.user.id) || !await mayReview(ctx, nodes)) return null
  const did = await judged(ctx, target)
  if (!did) return []
  const open = did === 'review' ? await ctx.tx.rows('SELECT * FROM open_cases($1,$2,$3,$4,$5)', [ctx.user.id, target.type, target.id, target.revision, envId]) : []
  return open.length ? open.map((c) => `${c['sample']} / ${c['id']}`) : null
}

/** As nodeRef, with what yetToJudge says of each. */
export type Unjudged = ReadonlyMap<string, readonly string[]>
/** Of these versions the unapproved ones that this person has yet to judge, in any environment or in the one given. A delivery form has no approval of its own: it counts as approved while it is part of a recommendation. */
export async function unjudged(ctx: Ctx, nodes: Node[], envId: string | null = null): Promise<Unjudged> {
  const out = new Map<string, string[]>()
  for (const n of nodes) {
    const open = n.type === 'delivery' ? !await ctx.tx.one('SELECT 1 FROM defaults WHERE org_id=app_org() AND delivery_variant_id=$1 AND delivery_revision=$2 LIMIT 1', [n.id, n.revision])
      : !!await ctx.tx.one(`SELECT 1 FROM ${n.type}_versions WHERE org_id=app_org() AND ${n.type}_id=$1 AND revision=$2 AND status='candidate'`, [n.id, n.revision])
    const left = open && await yetToJudge(ctx, n, await requiredNodes(ctx.tx, n.type === 'delivery' ? [n, await capabilityOf(ctx, n)] : [n]), envId)
    if (left) out.set(nodeRef(n), left)
  }
  return out
}

/** Ordinary changes only. Emergency stops and independent reviews stay open to other maintainers. */
export async function requireMaintainer(ctx: Ctx, type: 'asset' | 'capability', id: string): Promise<void> {
  if (!await maintains(ctx, type, id)) fail('FORBIDDEN', '这项内容由指定的维护人负责。请联系维护人或组织所有者。')
}

/** Unapproved capability versions are visible to keepers, their author and people asked to review them. */
export async function capabilityVersion(ctx: Ctx, id: string, revision: number): Promise<Row> {
  const v = await ctx.tx.one('SELECT * FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 AND revision=$2', [id, revision])
  if (!v) return notFound()
  const open = ['verified', 'retired'].includes(v['status']) || isKeeper(ctx) || v['author_id'] === ctx.user.id
  if (!open && !await mayReview(ctx, await requiredNodes(ctx.tx, [{ type: 'capability', id, revision }]))) return notFound()
  return v
}
/** undefined instead of NOT_FOUND; every other error still surfaces. */
export const ifVisible = <T>(found: Promise<T>): Promise<T | undefined> => found.catch((e: unknown) => { if (e instanceof AppError && e.code === 'NOT_FOUND') return undefined; throw e })
export const visibleVersion = (ctx: Ctx, id: string, revision: number): Promise<Row | undefined> => ifVisible(capabilityVersion(ctx, id, revision))
export async function deliveryVersion(ctx: Ctx, id: string, revision: number): Promise<Row> {
  const d = await ctx.tx.one('SELECT * FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [id, revision])
  if (!d) return notFound()
  await capabilityVersion(ctx, d['capability_id'], d['capability_revision'])
  return d
}
/** The capability version a delivery form hands over. */
export const capabilityOf = async (ctx: Ctx, d: Node): Promise<Node> => {
  const r = (await ctx.tx.one('SELECT capability_id, capability_revision FROM delivery_versions WHERE org_id=app_org() AND delivery_variant_id=$1 AND revision=$2', [d.id, d.revision]))!
  return { type: 'capability', id: r['capability_id'], revision: r['capability_revision'] }
}
/** For approval pages: what each version is called, next to its exact reference. Every version must be visible to the caller. A delivery form goes by the name of its capability. */
export async function named(ctx: Ctx, nodes: Node[], write: (n: Node) => string = nodeRef): Promise<{ title: string; ref: string }[]> {
  const out = []
  for (const n of nodes) {
    const v = await visibleNode(ctx, n)
    out.push({ title: (n.type === 'delivery' ? await capabilityVersion(ctx, v['capability_id'], v['capability_revision']) : v)['title'] as string, ref: write(n) })
  }
  return out.sort((a, b) => (a.ref < b.ref ? -1 : 1))
}
/** Missing, hidden and another org's versions all give the same NOT_FOUND. */
export async function visibleNode(ctx: Ctx, n: Node): Promise<Row> {
  return n.type === 'asset' ? assetVersion(ctx, n.id, n.revision, 'can_see') : n.type === 'capability' ? capabilityVersion(ctx, n.id, n.revision) : deliveryVersion(ctx, n.id, n.revision)
}

export const RELATIONS = ['depends_on', 'governed_by', 'uses_resource', 'validated_by', 'contradicted_by', 'derived_from', 'produced_outcome', 'supersedes'] as const
export type Relation = (typeof RELATIONS)[number]
export type Requirement = 'required' | 'optional' | 'evidence'
export interface NewLink { src: Node; dst: Node; relation: Relation; requirement: Requirement; basis: string; scope?: string | undefined; position?: number; validUntil?: string | undefined }

/** Every graph change, and every review of a graph, takes this lock, so checks and writes cannot interleave. */
export const lockGraph = (ctx: Ctx): Promise<void> => ctx.tx.lock(`links:${ctx.org.id}`)
/** Taken by everything that moves or stops a recommendation, always after lockGraph. */
export const lockDefault = (ctx: Ctx, capability: string): Promise<void> => ctx.tx.lock(`default:${ctx.org.id}:${capability}`)

/** What a relation may point at. The others may name any version. Applies to new links only: what is stored stays as it is. */
const TARGETS: Partial<Record<Relation, Kind[]>> = {
  validated_by: ['success'], contradicted_by: ['failure', 'knowledge', 'outcome'], uses_resource: ['resource'], produced_outcome: ['outcome'], governed_by: ['judgment', 'knowledge', 'decision'],
}

/** Caller holds lockGraph and has checked that both ends are visible. */
export async function addLink(ctx: Ctx, l: NewLink): Promise<string> {
  if (nodeRef(l.src) === nodeRef(l.dst)) fail('INVALID', '一个版本不能关联自己。')
  if (l.relation === 'supersedes' && (l.requirement !== 'evidence' || l.src.type !== l.dst.type)) fail('INVALID', '替代关系只连接同类版本，不能设为必要或可选依赖。')
  const blocking = l.requirement === 'required' || l.relation === 'depends_on'
  if (blocking && await reaches(ctx.tx, l.dst, l.src, `(l.requirement='required' OR l.relation='depends_on')`)) fail('CONFLICT', '这条依赖会形成循环，未写入。')
  if (l.relation === 'supersedes' && await reaches(ctx.tx, l.dst, l.src, `l.relation='supersedes'`)) fail('CONFLICT', '这条替代关系会形成循环，未写入。')
  if (l.relation === 'supersedes' && l.src.id === l.dst.id && l.src.revision < l.dst.revision) fail('INVALID', '旧版本不能替代新版本。')
  const kinds = TARGETS[l.relation], kind = kinds && l.dst.type === 'asset' ? (await ctx.tx.one('SELECT kind FROM assets WHERE org_id=app_org() AND asset_id=$1', [l.dst.id]))?.['kind'] : undefined
  if (kinds && !kinds.includes(kind)) fail('INVALID', '这种关系不能指向这一类内容，请换一种关系或目标。', { allowed_kinds: kinds })
  const id = newId('link')
  await ctx.tx.run(`INSERT INTO links(org_id,link_id,src_type,src_id,src_rev,dst_type,dst_id,dst_rev,relation,requirement,scope,basis,position,valid_until,created_by)
    VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [id, l.src.type, l.src.id, l.src.revision, l.dst.type, l.dst.id, l.dst.revision, l.relation, l.requirement, l.scope ?? '', l.basis, l.position ?? 0, l.validUntil ?? null, ctx.user.id])
  return id
}
async function reaches(tx: Tx, from: Node, to: Node, edge: string): Promise<boolean> {
  return !!await tx.one(`WITH RECURSIVE walk(t,i,r) AS (SELECT $1::text,$2::text,$3::int
      UNION SELECT l.dst_type,l.dst_id,l.dst_rev FROM walk w JOIN links l ON l.org_id=app_org() AND l.src_type=w.t AND l.src_id=w.i AND l.src_rev=w.r AND ${edge})
    SELECT 1 FROM walk WHERE t=$4 AND i=$5 AND r=$6`, [from.type, from.id, from.revision, to.type, to.id, to.revision])
}

/** Reasons the access check itself can give for a version that used to be usable. */
const LAPSED = ['license_revoked', 'license_not_started', 'license_expired', 'expired', 'conflict', 'status_suspended', 'status_retired', 'revalidation_due']
/**
 * Rebuilds the impact list from scratch rather than from the event alone, so a lost, late or
 * merged event cannot leave it incomplete. Reading and recommending never consult this table.
 */
export async function rebuildImpact({ tx, now, payload }: Pick<Job, 'tx' | 'now' | 'payload'>): Promise<void> {
  // `reason` does not depend on who asks; any active member serves as the subject.
  const lapsed = await tx.rows(`SELECT a.asset_id AS i, a.revision AS r, a.reason FROM
      (SELECT user_id FROM memberships WHERE org_id=app_org() AND status='active' ORDER BY user_id LIMIT 1) m
      CROSS JOIN LATERAL asset_access(m.user_id,true,$1) a WHERE a.reason = ANY($2)`, [now, LAPSED])
  const links = await tx.rows(`SELECT src_type,src_id,src_rev,dst_type,dst_id,dst_rev FROM links WHERE org_id=app_org() AND requirement='required' AND valid_until<=$1`, [now])
  const found: { node: Node; ref: string; cause: string }[] = []
  for (const a of lapsed) {
    const root: Node = { type: 'asset', id: a['i'], revision: a['r'] }
    for (const node of [root, ...await dependents(tx, [root])]) found.push({ node, ref: nodeRef(root), cause: a['reason'] })
  }
  for (const l of links) {
    const src: Node = { type: l['src_type'], id: l['src_id'], revision: l['src_rev'] }
    for (const node of [src, ...await dependents(tx, [src])]) found.push({ node, ref: `${l['dst_type']}:${l['dst_id']}@${l['dst_rev']}`, cause: 'link_expired' })
  }
  // An event about one named version may have a cause the access check cannot see, e.g. a changed source.
  const named = /^(?:(asset|capability|delivery):)?([a-z0-9][a-z0-9._-]{0,79}@[1-9]\d{0,8})$/.exec(String(payload?.ref ?? ''))
  if (named && !LAPSED.includes(payload.cause)) {
    const root: Node = { type: (named[1] as NodeType | undefined) ?? 'asset', ...parseRef(named[2]!)! }
    const needing = await dependents(tx, [root])
    for (const node of payload.cause === 'source_changed' ? [root, ...needing] : needing) found.push({ node, ref: nodeRef(root), cause: String(payload.cause) })
    // Whatever merely cites a replaced fact or standard, or one whose source has changed, deserves the same second look.
    if (['superseded', 'source_changed'].includes(payload.cause)) for (const l of await tx.rows(`SELECT DISTINCT l.src_type AS t, l.src_id AS i, l.src_rev AS r FROM ${NODES} JOIN links l ON l.org_id=app_org() AND l.dst_type=n.t AND l.dst_id=n.i AND l.dst_rev=n.r
      WHERE l.requirement<>'required' AND l.relation<>'supersedes'`, nodeParams([root, ...needing]))) found.push({ node: { type: l['t'], id: l['i'], revision: l['r'] }, ref: nodeRef(root), cause: payload.cause })
  }
  await tx.run('DELETE FROM impact WHERE org_id=app_org() AND cause = ANY($1)', [[...LAPSED, 'link_expired']])
  for (const f of found) await tx.run('INSERT INTO impact(org_id,node_type,node_id,revision,cause_ref,cause) VALUES (app_org(),$1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    [f.node.type, f.node.id, f.node.revision, f.ref, f.cause])
  // Nothing replaces a version once the newer ones have been stopped, or before they hold.
  await tx.run(`DELETE FROM impact m WHERE m.org_id=app_org() AND m.cause='superseded' AND NOT EXISTS (SELECT 1 FROM asset_versions o JOIN asset_versions v ON v.org_id=o.org_id AND v.asset_id=o.asset_id AND v.revision>o.revision AND v.status='verified' AND (v.kind='knowledge' AND as_start(v.payload->>'valid_from')>$1) IS NOT TRUE
    WHERE o.org_id=app_org() AND 'asset:'||o.asset_id||'@'||o.revision=m.cause_ref)`, [now])
}
