/**
 * How capabilities were read before they were read in batches: one after the other, each with its own queries.
 * Kept word for word as the answer that the batched code is compared with. Only tests use it. Never improve it; when a rule changes on purpose, change it here too.
 */
import type { Ctx } from '#core/types.ts'
import type { Reads, Row, Tx } from '#core/db.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, authorHidden, isKeeper, type Node } from '#domain/access.ts'
import { readCursor, writeCursor } from '#domain/assets/common.ts'
import { termsOf } from '#domain/assets/find.ts'
import { nodeRef } from '#domain/capabilities/graph.ts'
import { requireEnv, type ReviewCase } from '#domain/capabilities/reviews.ts'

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

export type Status = 'recommended' | 'ready' | 'verified' | 'unverified' | 'suspended' | 'retired' | 'quarantined' | 'disputed' | 'failed' | 'unavailable'
export const LABEL: Record<Status, string> = {
  recommended: '推荐', ready: '已复验，等待维护人确认', verified: '已验证，不是当前推荐', unverified: '待验证', suspended: '已暂停推荐', retired: '已停用',
  quarantined: '已隔离', disputed: '评审有分歧，待复核', failed: '复验未通过', unavailable: '当前不可用',
}
/** `status` is the state this blocker puts the version in; the most serious one wins. */
export interface Reason { code: string; text: string }
interface Blocker extends Reason { status: Status }
const SEVERITY: Status[] = ['unavailable', 'quarantined', 'failed', 'disputed', 'unverified']

export interface Applicability { task_kinds: string[]; languages: string[]; markets: string[] }
const DIMENSIONS = ['task_kinds', 'languages', 'markets'] as const

export interface Opinion { review_id: string; reviewer_id: string; sample_digest: string; verdict: string; holdout: boolean; env_id: string | null; cases: { id: string; result: string; must_pass?: boolean }[]; created_at: Date }
export interface Group { target: Node; sample: string; opinions: Opinion[]; ruling: 'pass' | 'fail' | null; open: boolean; outcome: 'pass' | 'fail' }

/** SQL condition on reviews r: its sample is still a secret. */
export const UNLEAKED = 'NOT EXISTS (SELECT 1 FROM leaked_samples k WHERE k.org_id=r.org_id AND k.sample_digest=r.sample_digest)'
const TARGET = ['target_type', 'target_id', 'target_rev', 'rubric_ref'] as const
/** SQL on reviews r: what decides whether one counts, without what it says. */
export const OPINION = `${TARGET.map((c) => `r.${c}`).join(',')}, r.review_id, r.reviewer_id, r.sample_digest, r.verdict, r.holdout, r.env_id, r.cases, r.created_at, NOT ${UNLEAKED} AS leaked`
/** Rows by what `key` says of them, in the order they came. */
const grouped = <T extends object>(xs: T[], key: (x: T) => string): Map<string, T[]> => { const out = new Map<string, T[]>(); for (const x of xs) { const k = key(x); if (!out.get(k)?.push(x)) out.set(k, [x]) } return out }
/** What is wrong with the judgment each of these reviews was measured by, or null. Migration 036 says what can be; it is asked once for all of them. An objection counts whatever it was measured by. */
export async function rubricFaults(tx: Reads, reviews: Row[]): Promise<(r: Row) => string | null> {
  const key = (r: Row): string => TARGET.map((c) => r[c]).join(' '), asked = [...new Map(reviews.map((r) => [key(r), r])).values()]
  const found = new Map((asked.length ? await tx.rows('SELECT * FROM rubric_faults($1,$2,$3,$4)', TARGET.map((c) => asked.map((r) => r[c]))) : []).map((f) => [key(f), f['fault'] as string]))
  return (r) => found.get(key(r)) ?? null
}
/** Why each of these passes, read with OPINION, no longer speaks for its version, or null. */
export async function passFaults(tx: Reads, passes: Row[]): Promise<(r: Row) => string | null> {
  const fault = await rubricFaults(tx, passes.filter((r) => !r['leaked']))
  return (r) => (r['leaked'] ? 'sample_leaked' : fault(r))
}

/** `gone`: passes that no longer count. That one of them had a case that must pass is not forgotten with it. Every such case needs two people who ran it on that very sample and passed it, each with their own reasons. */
export function needsSecond(passes: Opinion[], gone: Opinion[] = []): boolean {
  const vital = (o: Opinion): string[] => o.cases.filter((c) => c.must_pass).map((c) => JSON.stringify([o.sample_digest, c.id])), by = new Map(passes.flatMap(vital).map((k) => [k, new Set<string>()]))
  for (const o of passes) for (const c of o.cases) if (c.result === 'pass') by.get(JSON.stringify([o.sample_digest, c.id]))?.add(o.reviewer_id)
  return by.size ? [...by.values()].some((who) => who.size < 2) : gone.some((o) => vital(o).length)
}
const lostTo = (gone: Opinion[], passes: Opinion[]): boolean => gone.length > 0 && (!passes.length || needsSecond(passes, gone))

/**
 * Independent human opinions per target and sample. A ruling replaces only the opinions it names;
 * an opinion written later counts again and can reopen the disagreement. Opinions that name no
 * environment speak to all of them. Without envId every environment is grouped on its own, because
 * different results in different environments are not a disagreement.
 * `gone`: the passes that stopped counting, by nodeRef. `lost`: what they leave without enough to stand on.
 */
async function weigh(tx: Reads, nodes: Node[], envId: string | null): Promise<{ groups: Group[]; gone: Map<string, Opinion[]>; lost: Set<string> }> {
  const said = await tx.rows(
    `SELECT ${OPINION} FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r
     WHERE r.independent AND r.reviewer_kind='human' AND r.verdict<>'not_run' AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4) ORDER BY r.created_at, r.review_id`, [...nodeParams(nodes), envId])
  const fault = await passFaults(tx, said.filter((r) => r['verdict'] === 'pass')), rulings = !said.some((r) => r['verdict'] === 'fail') ? [] : await tx.rows(`SELECT a.verdict, a.settles FROM ${NODES} JOIN adjudications a ON a.org_id=app_org() AND a.target_type=n.t AND a.target_id=n.i AND a.target_rev=n.r
     ORDER BY a.created_at DESC, a.adjudication_id`, nodeParams(nodes))
  const nodeOf = (r: Row): Node => ({ type: r['target_type'], id: r['target_id'], revision: r['target_rev'] }), of = (rows: Row[]) => grouped(rows, (r) => nodeRef(nodeOf(r))) as unknown as Map<string, Opinion[]>
  const passed = said.filter((r) => r['verdict'] === 'pass'), counts = said.filter((r) => (r['verdict'] === 'pass' ? !fault(r) : !r['leaked'])), gone = of(passed.filter(fault)), passes = of(passed.filter((r) => !fault(r)))
  const groups = [...grouped(counts, (r) => `${nodeRef(nodeOf(r))} ${r['sample_digest']} ${envId ?? r['env_id']}`).values()].map((rs): Group => ({ target: nodeOf(rs[0]!), sample: rs[0]!['sample_digest'], opinions: rs as unknown as Opinion[], ruling: null, open: false, outcome: 'pass' }))
  for (const g of groups) {
    // A ruling for a pass falls with it: the objection was never answered by anything that still counts.
    const mine = rulings.filter((a) => g.opinions.some((o) => a['settles'].includes(o.review_id) && (a['verdict'] === 'fail' || o.verdict === 'pass')))
    const settled = new Set(mine.flatMap((a) => a['settles'] as string[]))
    g.ruling = mine[0]?.['verdict'] ?? null
    const live = new Set([...g.opinions.filter((o) => !settled.has(o.review_id)).map((o) => o.verdict), ...(g.ruling ? [g.ruling] : [])])
    g.open = live.size > 1
    g.outcome = live.has('fail') ? 'fail' : 'pass'
  }
  return { groups, gone, lost: new Set([...gone].filter(([ref, xs]) => lostTo(xs, passes.get(ref) ?? [])).map(([ref]) => ref)) }
}
export const standing = async (tx: Reads, nodes: Node[], envId: string | null): Promise<Group[]> => (await weigh(tx, nodes, envId)).groups

const VETOES = `FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r
     WHERE r.hard_failure AND r.reviewer_kind IN ('human','program') AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4)`
/** Parts that nobody reviewed by themselves and that were approved together with a capability, when no capability they are in has a review left that counts. */
export async function voidedWhole(tx: Reads, nodes: Node[], envId: string | null): Promise<string[]> {
  const rows = await tx.rows(`SELECT ${OPINION}, n.t||':'||n.i||'@'||n.r AS part, c.capability_id||'@'||c.revision AS whole, c.verified_at=v.verified_at AS together FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r AND v.status='verified'
      JOIN links l ON l.org_id=v.org_id AND l.dst_type='asset' AND l.dst_id=n.i AND l.dst_rev=n.r AND l.requirement='required' AND l.src_type='capability' JOIN capability_versions c ON c.org_id=l.org_id AND c.capability_id=l.src_id AND c.revision=l.src_rev
      JOIN reviews r ON r.org_id=c.org_id AND (r.target_type='capability' AND r.target_id=c.capability_id AND r.target_rev=c.revision OR r.target_type='delivery' AND EXISTS (SELECT 1 FROM delivery_versions d WHERE d.org_id=r.org_id AND d.delivery_variant_id=r.target_id AND d.revision=r.target_rev AND d.capability_id=c.capability_id AND d.capability_revision=c.revision))
    WHERE r.independent AND r.reviewer_kind='human' AND r.verdict='pass' AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4)
      AND NOT EXISTS (SELECT 1 FROM reviews o WHERE o.org_id=v.org_id AND o.target_type='asset' AND o.target_id=n.i AND o.target_rev=n.r AND o.independent AND o.reviewer_kind='human' AND o.verdict='pass')`, [...nodeParams(nodes), envId])
  const fault = await passFaults(tx, rows), parts = grouped(rows, (r) => r['part'])
  const holds = (of: Row[]): boolean => { const gone = of.filter(fault), passes = of.filter((r) => !fault(r)); return !lostTo(gone as unknown as Opinion[], passes as unknown as Opinion[]) }
  return [...parts].filter(([, of]) => of.some((r) => r['together']) && ![...grouped(of, (r) => r['whole']).values()].some(holds)).map(([part]) => part)
}
/** Which of these, as nodeRef, were vetoed, failed, are disputed or contradicted by a critical failure, or have lost the evidence they stood on, in any environment or in the one given. A pass no longer speaks for them without saying where. */
export async function contested(tx: Reads, nodes: Node[], envId: string | null = null): Promise<Set<string>> {
  const vetoed = await tx.rows(`SELECT n.t AS type, n.i AS id, n.r AS revision ${VETOES} AND r.qualified`, [...nodeParams(nodes), envId]), { groups, lost } = await weigh(tx, nodes, envId)
  const against = (await counterexamples(tx, nodes)).filter((c) => c.critical && c.late && !passedCase(groups, [c.of], c.ref))
  return new Set([...groups.filter((g) => g.open || g.outcome === 'fail').map((g) => nodeRef(g.target)), ...vetoed.map((v) => nodeRef(v as Node)), ...lost, ...await voidedWhole(tx, nodes, envId), ...against.map((c) => nodeRef(c.of))])
}

/** `late`: linked, or approved itself, after the version it speaks against was accepted. Earlier ones were there to be seen then. */
export interface Counterexample { of: Node; ref: string; critical: boolean; late: boolean }
/** Failures and other approved versions linked as contradicting these. A failure that never said how serious it is counts as not critical. */
export async function counterexamples(tx: Reads, nodes: Node[]): Promise<Counterexample[]> {
  return (await tx.rows(`SELECT n.t, n.i, n.r, l.dst_id||'@'||l.dst_rev AS ref, f.kind='failure' AND coalesce(d.details->>'severity','')='critical' AS critical,
      coalesce(greatest(l.created_at,f.verified_at) > coalesce(a.verified_at,c.verified_at), true) AS late
    FROM ${NODES} JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.relation='contradicted_by' AND l.dst_type='asset'
    JOIN asset_versions f ON f.org_id=l.org_id AND f.asset_id=l.dst_id AND f.revision=l.dst_rev AND f.status='verified' LEFT JOIN asset_details d ON d.org_id=f.org_id AND d.asset_id=f.asset_id AND d.revision=f.revision
    LEFT JOIN asset_versions a ON a.org_id=l.org_id AND n.t='asset' AND a.asset_id=n.i AND a.revision=n.r LEFT JOIN capability_versions c ON c.org_id=l.org_id AND n.t='capability' AND c.capability_id=n.i AND c.revision=n.r
    ORDER BY ref, n.t, n.i, n.r`, nodeParams(nodes))).map((x) => ({ of: { type: x['t'], id: x['i'], revision: x['r'] }, ref: x['ref'], critical: x['critical'], late: x['late'] }))
}
/** SQL on a failure `v` with its asset_details `d`: it is known to concern this asset at revision `to` or an earlier one. It names one, is linked to one or to a capability that contained one, or an accepted revision on the way was made to answer it. */
export const CONCERNS = (id: string, to: string): string => `(EXISTS (SELECT 1 FROM regexp_matches(v.payload::text||coalesce(d.details::text,''), '(?:^|[^a-z0-9._-])'||replace(${id},'.','\\.')||'@([0-9]{1,9})(?![0-9])', 'g') AS m WHERE m[1]::int<=${to})
  OR EXISTS (SELECT 1 FROM links l WHERE l.org_id=v.org_id AND l.dst_type='asset' AND l.dst_id=v.asset_id AND l.dst_rev=v.revision AND l.relation='contradicted_by' AND ((l.src_type='asset' AND l.src_id=${id} AND l.src_rev<=${to})
    OR EXISTS (SELECT 1 FROM links m WHERE m.org_id=l.org_id AND m.src_type=l.src_type AND m.src_id=l.src_id AND m.src_rev=l.src_rev AND m.dst_type='asset' AND m.dst_id=${id} AND m.dst_rev<=${to})))
  OR EXISTS (SELECT 1 FROM submissions s WHERE s.org_id=v.org_id AND s.asset_id=${id} AND s.status='accepted' AND s.result_revision<=${to} AND v.asset_id||'@'||v.revision=ANY(s.regression_refs)))`
/** The failures these versions have to be shown to handle: the ones their proposal named, and every approved one known of an earlier revision, however the new one was made. */
export async function regressionRefs(tx: Tx, nodes: Node[]): Promise<{ of: Node; ref: string }[]> {
  return (await tx.rows(`SELECT DISTINCT n.t, n.i, n.r, x.ref FROM ${NODES} JOIN submissions s ON s.org_id=app_org() AND n.t='asset' AND s.asset_id=n.i AND s.result_revision=n.r AND s.status='accepted' CROSS JOIN LATERAL (
      SELECT unnest(s.regression_refs) AS ref UNION SELECT v.asset_id||'@'||v.revision FROM asset_versions v LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
        WHERE v.org_id=s.org_id AND v.kind='failure' AND v.status='verified' AND ${CONCERNS('n.i', '(n.r-1)')}) x ORDER BY x.ref, n.i, n.r`, nodeParams(nodes))).map((x) => ({ of: { type: x['t'], id: x['i'], revision: x['r'] }, ref: x['ref'] }))
}
/** Whether an undisputed independent pass on one of these targets ran that very sample, by its reference, and it passed. */
const passedCase = (groups: Group[], on: Node[], ref: string, by: (o: Opinion) => boolean = () => true): boolean => groups.some((g) => !g.open && g.outcome === 'pass' && on.some((n) => nodeRef(n) === nodeRef(g.target))
  && g.opinions.some((o) => o.verdict === 'pass' && by(o) && o.cases.some((c) => c.id === ref && c.result === 'pass')))
/** Of these asset references, the ones this person may know about. */
export async function mayName(ctx: Ctx, refs: string[]): Promise<Set<string>> {
  return new Set(!refs.length ? [] : (await ctx.tx.rows(`SELECT asset_id||'@'||revision AS ref FROM asset_access($1,$2,$3) WHERE can_see AND asset_id||'@'||revision=ANY($4)`, [...accessParams(ctx), refs])).map((r) => r['ref']))
}

/** Where the version is actually supported: its own claim, cut down by required parts and success records. */
export async function coverage(tx: Tx, cap: Row, nodes: Node[]): Promise<{ covered: Applicability; needsReview: Applicability }> {
  const norm = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).toLowerCase()) : [])
  const required = await tx.rows(`SELECT v.applicability AS a FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r`, nodeParams(nodes))
  const successes = await tx.rows(`SELECT v.applicability AS a, v.provenance='recorded' AND v.status IN ('candidate','verified') AS counts FROM links l
      JOIN asset_versions v ON v.org_id=l.org_id AND v.asset_id=l.dst_id AND v.revision=l.dst_rev
      WHERE l.org_id=app_org() AND l.src_type='capability' AND l.src_id=$1 AND l.src_rev=$2 AND l.dst_type='asset' AND l.relation='validated_by'`, [cap['capability_id'], cap['revision']])
  const covered = { task_kinds: [], languages: [], markets: [] } as Applicability, needsReview = structuredClone(covered)
  for (const d of DIMENSIONS) for (const claim of norm(cap['applicability']?.[d])) {
    // Task kinds describe the whole capability; general-purpose parts are often filed under another kind.
    const parts = d === 'task_kinds' || required.every((r) => { const declared = norm(r['a']?.[d]); return !declared.length || declared.includes('*') || declared.includes(claim) })
    const proven = d === 'task_kinds' || !successes.length || successes.some((s) => s['counts'] && norm(s['a']?.[d]).includes(claim))
    ;(parts && proven ? covered : needsReview)[d].push(claim)
  }
  return { covered, needsReview }
}

/** Every part of the combination must be known; otherwise results from it cannot be carried over. */
export const envKnown = (e: Row | undefined): boolean => !!e && e['confidence'] !== 'unknown' && ['model_revision', 'client_version', 'tools_digest', 'config_digest'].every((k) => e[k])

const HARD_FAILURE = '有必须通过的用例没过，不能用其他分数抵消。请提交新版本。'
export interface Evaluation {
  blockers: Blocker[]; nodes: Node[]; closure: Awaited<ReturnType<typeof requiredClosure>>
  /** Required asset versions still awaiting approval; promotion approves them together with the capability. */
  candidates: Node[]; passes: Opinion[]; covered: Applicability; needsReview: Applicability
  /** Things the approver should read that do not decide anything by themselves. */
  notices: string[]
}
export interface Target {
  taskScope?: string | null | undefined; envId?: string | null | undefined; delivery?: Node | null | undefined; promoting?: boolean
  /** Somebody is about to accept it anew, so what only new acceptances need is asked for. A return to a version accepted before is not that. */
  accepting?: boolean
  /** When the recommendation in question has to be reviewed again. */
  revalidateAt?: Date | null | undefined
  /** The version gets a new date for its next review, so that the old one has passed does not stop it. */
  redating?: boolean
  /** Versions the caller still has to judge, as unjudged() gives them. They are looked at as if nobody had judged them. */
  unseen?: Unjudged
}

/** What stops any version, whatever it is: rights and freshness of everything required, open or failed reviews, vetoes and critical issues. */
export async function inspect(ctx: Ctx, self: Node, { envId = null, delivery = null, promoting = false, accepting = false, redating = false, unseen = new Map() }: Target) {
  const { tx, now } = ctx, nodes = await requiredNodes(tx, delivery ? [self, delivery] : [self])
  const blockers: Blocker[] = [], block = (status: Status, code: string, text: string) => { if (!blockers.some((b) => b.code === code && b.text === text)) blockers.push({ status, code, text }) }

  // Rights and freshness of everything required, for this person, right now.
  const closure = await requiredClosure(ctx, self)
  if (delivery) { const d = await requiredClosure(ctx, delivery); closure.blocked.push(...d.blocked); closure.assets.push(...d.assets); closure.available &&= d.available }
  const candidates: Node[] = [], hidden = new Set(closure.blocked.filter((b) => b.reason === 'hidden').map((b) => nodeRef(b.node)))
  if (hidden.size) block('unavailable', 'part_hidden', '有必要资料你无权查看。')      // never which, never how many, never what else is wrong with it
  for (const b of closure.blocked) {
    if (hidden.has(nodeRef(b.node))) continue
    if (redating && b.reason === 'revalidation_due' && nodeRef(b.node) === nodeRef(self)) continue
    if (b.reason === 'status_candidate') { if (!candidates.some((n) => nodeRef(n) === nodeRef(b.node))) candidates.push(b.node) }
    else block('unavailable', b.reason, `必要资料 ${formatRef(b.node.id, b.node.revision)} 不可用。`)
  }
  if (candidates.length && !promoting) block('unavailable', 'part_not_approved', '必要资料还没有通过复验。')
  // Loaded with this form but not a part of the method: promotion never approves these, so they must be usable already.
  const loaded = (delivery ? await tx.rows(`SELECT c.ref, a.usable FROM delivery_versions d CROSS JOIN LATERAL unnest(d.context_refs) AS c(ref) LEFT JOIN asset_access($1,$2,$3) a ON a.asset_id||'@'||a.revision=c.ref
     WHERE d.org_id=app_org() AND d.delivery_variant_id=$4 AND d.revision=$5`, [...accessParams(ctx), delivery.id, delivery.revision]) : []).filter((l) => !nodes.some((n) => nodeRef(n) === `asset:${l['ref']}`))
  if (loaded.some((l) => !l['usable']) || (await lacking(ctx, loaded.map((l) => parseRef(l['ref'])!))).size) block('unavailable', 'context_unavailable', '一并加载的资料当前不可用。')
  const stale = await tx.rows(`SELECT v.asset_id, v.revision, v.provenance FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
     WHERE (v.revalidate_at<=$4 AND NOT ($5 AND n.t=$6 AND n.i=$7 AND n.r=$8)) OR v.provenance='unverified'`, [...nodeParams(nodes), now, redating, self.type, self.id, self.revision])
  for (const s of stale) if (!hidden.has(`asset:${formatRef(s['asset_id'], s['revision'])}`)) block('unavailable', s['provenance'] === 'unverified' ? 'provenance_unverified' : 'revalidation_due', `必要资料 ${formatRef(s['asset_id'], s['revision'])} 待核实或需要复验。`)
  for (const n of nodes) if (n.type === 'capability' && nodeRef(n) !== nodeRef(self)) {
    const c = await tx.one('SELECT status FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 AND revision=$2', [n.id, n.revision])
    if (c?.['status'] !== 'verified') block('unavailable', 'part_not_approved', '必要的能力版本还没有通过复验。')
  }

  // No veto or open question anywhere in it. A hard failure from someone who could not judge it, such as its author, stops nobody.
  const told = nodes.filter((n) => !unseen.has(nodeRef(n))), { groups, gone, lost } = await weigh(tx, told, envId), authors = await authorsOf(tx, nodes)
  // Voiding a sample that also held an objection must not clear the way by itself: a review after that has to speak for the version.
  const changed = (await tx.one(`SELECT greatest((SELECT max(l.created_at) FROM ${NODES} JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required'),
      (SELECT max(k.created_at) FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r AND r.independent AND r.reviewer_kind='human' AND r.verdict='fail'
        JOIN leaked_samples k ON k.org_id=r.org_id AND k.sample_digest=r.sample_digest)) AS at`, nodeParams(nodes)))?.['at'] as Date | null
  if (groups.some((g) => g.open)) block('disputed', 'dispute', '独立评审有分歧，需要第三位复核人裁定。')
  if (groups.some((g) => !g.open && g.outcome === 'fail')) block('failed', 'sample_failed', '有样本未通过独立复验。')
  const veto = await tx.one(`SELECT r.qualified ${VETOES} ORDER BY r.qualified DESC LIMIT 1`, [...nodeParams(told), envId])
  if (veto?.['qualified']) block('failed', 'hard_failure', HARD_FAILURE)
  // Whoever accepts it anew is told below that a review is missing; for anything else this is why it no longer holds.
  if ([...lost].some((ref) => !accepting || ref !== nodeRef(delivery ?? self))) block('unverified', 'review_void', '原有的独立复验不再算数：所用的样本已泄露，或所用的判断标准不合格、已不能使用。需要重新独立复验。')
  // An unconfirmed report stops a promotion, but one member's word does not stop everyone's current method.
  const critical = await tx.one(`SELECT 1 FROM ${NODES} JOIN issues i ON i.org_id=app_org() AND i.target_type=n.t AND i.target_id=n.i AND i.target_rev=n.r
     WHERE i.severity='critical' AND i.status<>'closed' AND ($5 OR i.confirmed_at IS NOT NULL) AND ($4::text IS NULL OR i.env_id IN ('*',$4))`, [...nodeParams(nodes), envId, promoting])
  if (critical) block('quarantined', 'critical_issue', '有关键问题尚未解决。')

  // What is known to go wrong must be shown to work again: critical counterexamples wherever the version is used, the samples of a change before it is accepted.
  const against = await counterexamples(tx, nodes), redone = (x: { of: Node; ref: string }): boolean => passedCase(groups, [delivery ?? self, x.of], x.ref, (o) => !authors.has(o.reviewer_id))
  const unanswered = against.filter((c) => c.critical && (accepting || c.late) && !redone(c)), missed = accepting ? (await regressionRefs(tx, candidates)).filter((r) => !redone(r)) : []
  const known = await mayName(ctx, [...against, ...missed].map((x) => x.ref)), names = (xs: { ref: string }[]): string[] => [...new Set(xs.map((x) => x.ref))].filter((r) => known.has(r))
  // One the person may not see is not named. That is only said when there is nothing else to say.
  const stop = (xs: { ref: string }[], status: Status, code: string, one: (ref: string) => string, hidden: string): void => { if (xs.length) for (const text of names(xs).length ? names(xs).map(one) : [hidden]) block(status, code, text) }
  // Worded so that whoever still has to judge it cannot tell whether somebody ran it.
  stop(unanswered, promoting || accepting ? 'unverified' : 'quarantined', 'critical_counterexample', (r) => `严重反例 ${r} 需要重新测试通过。`, '有严重反例需要重新测试通过。')
  stop(missed, 'unverified', 'regression_not_run', (r) => `回归样本 ${r} 需要测试通过。`, '有回归样本需要测试通过。')
  const notices = [...(veto && !veto['qualified'] ? ['作者本人报告过，有必须通过的用例没过。这不会自动阻止使用，请先核对。'] : []), ...names(against).map((r) => `关联了反例 ${r}。`)]

  /** Opinions on exactly this target that count now: a pass, from nobody who wrote a part, given after the parts last changed. */
  const own = nodeRef(delivery ?? self), all = groups.filter((g) => g.outcome === 'pass' && !g.open && nodeRef(g.target) === own).flatMap((g) => g.opinions.filter((o) => o.verdict === 'pass')), since = (o: Opinion): boolean => !changed || o.created_at > changed
  const passes = (counts: (o: Opinion) => boolean): Opinion[] => all.filter((o) => !authors.has(o.reviewer_id) && since(o) && counts(o))
  return { blockers, block, nodes, closure, candidates, passes, gone: [...gone.get(own) ?? [], ...all.filter((o) => !since(o))], notices }
}

export const SECOND = ['unverified', 'needs_second_reviewer', '评审里有必须通过的用例，需要两位独立评审人在同一个样本上分别通过。'] as const

/** Said to everyone who still has to judge it, whether or not others already did. `open`: what is left for someone who gave an opinion that did not cover it. */
export const blind = (open: readonly string[]) => (open.length ? ['unverified', 'case_open', `你还没有独立评审这些必须通过的用例：${open.join('、')}。提交之前，这里不说明他人的意见。`]
  : ['unverified', 'no_independent_pass', '独立复验还没有完成。你还没有提交自己的独立意见，所以这里不说明他人是否评审过。']) as readonly [Status, string, string]
/**
 * Runs `look` and, when it found something in the way of an unapproved version that the caller still has to judge, once more
 * as if nobody had judged it: what is missing would tell what the first reviewer said. Two opinions that disagree, or all
 * that are needed, were given without knowing of each other, so there is nothing left to protect.
 */
export async function unspoiled<T extends { blockers: Blocker[]; candidates: Node[] }>(ctx: Ctx, judges: Node[], envId: string | null, look: (unseen?: Unjudged) => Promise<T>): Promise<T> {
  const found = await look()
  if (!found.blockers.length || found.blockers.some((b) => b.code === 'dispute')) return found
  const unseen = await unjudged(ctx, [...judges, ...found.candidates.filter((c) => !judges.some((n) => nodeRef(n) === nodeRef(c)))], envId)
  if (!unseen.size) return found
  const again = await look(unseen)
  // Something was found, and only against parts they have yet to judge. Leaving that unsaid must not let it through.
  if (!again.blockers.length) for (const [ref, open] of unseen) { const [status, code, text] = blind(open); again.blockers.push({ status, code, text: `${ref}：${text}` }) }
  return again
}

export async function evaluate(ctx: Ctx, cap: Row, at: Target): Promise<Evaluation> {
  const self: Node = { type: 'capability', id: cap['capability_id'], revision: cap['revision'] }
  return unspoiled(ctx, at.delivery ? [self, at.delivery] : [self], at.envId ?? null, (unseen) => weighed(ctx, cap, unseen ? { ...at, unseen } : at))
}
async function weighed(ctx: Ctx, cap: Row, { taskScope = null, envId = null, delivery = null, promoting = false, accepting = cap['status'] === 'candidate', revalidateAt, unseen }: Target): Promise<Evaluation> {
  const { tx, now } = ctx, self: Node = { type: 'capability', id: cap['capability_id'], revision: cap['revision'] }
  // 1. Everything that would stop any version.
  const { block, passes: passing, gone, ...found } = await inspect(ctx, self, { envId, delivery, promoting, accepting, ...(unseen ? { unseen } : {}) }), { nodes } = found
  // Approved now, these still could not be used: the current recommendation must not give way to them yet.
  for (const v of await tx.rows(`SELECT v.asset_id, v.revision FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
     WHERE v.scope='callable' OR (v.kind='knowledge' AND as_start(v.payload->>'valid_from')>$4)`, [...nodeParams(found.candidates), now])) block('unavailable', 'not_usable_yet', `必要资料 ${formatRef(v['asset_id'], v['revision'])} 不可用。`)
  if (['suspended', 'retired', 'draft'].includes(cap['status'])) block('unavailable', `status_${cap['status']}`, '这个版本已停用、已退役，或尚未提交。')
  if ([cap['revalidate_at'], revalidateAt].some((d) => d && d <= now)) block('unverified', 'revalidation_due', '已到复验日期。')

  // 2. Known environment, and nothing in it quarantined.
  const env = envId ? await tx.one('SELECT * FROM environments WHERE org_id=app_org() AND env_id=$1', [envId]) : undefined
  if (!envKnown(env)) block('unverified', 'env_unknown', '环境信息不完整，不能沿用其他环境的结论。')
  // '*' covers every task. The latest entry wins, so approving one task again overrides an older general quarantine.
  const held = envId ? await tx.rows(`SELECT DISTINCT ON (n.i, n.r) n.i=$5 AND n.r=$6 AS own, s.state, s.updated_at FROM ${NODES} JOIN adaptation_state s
     ON s.org_id=app_org() AND n.t='capability' AND s.capability_id=n.i AND s.capability_revision=n.r
     WHERE s.env_id=$4 AND s.state<>'untested' AND ($7::text IS NULL OR s.task_scope IN ($7,'*')) ORDER BY n.i, n.r, s.updated_at DESC, s.state='quarantined' DESC`,
    [...nodeParams(nodes), envId, self.id, self.revision, taskScope]) : []

  // 3. Independent human evidence for this exact combination, and nothing failed or quarantined in it.
  const failedRun = envId && await tx.one(`SELECT 1 FROM eval_runs r JOIN eval_plans p USING (org_id, plan_id) WHERE r.org_id=app_org() AND r.env_id=$1 AND r.hard_failure AND r.contaminated IS NULL
     AND ((r.arm='M2' AND p.doc->>'capability_ref'=$2) OR p.doc->'deliveries'->>r.arm=$3)`, [envId, formatRef(self.id, self.revision), delivery && formatRef(delivery.id, delivery.revision)])
  if (failedRun) block('failed', 'hard_failure', HARD_FAILURE)
  const passes = passing((o) => !!envId && o.env_id === envId)
  const open = unseen?.get(nodeRef(delivery ?? self))
  if (open) block(...blind(open))
  else if (!passes.length) block('unverified', 'no_independent_pass', '这个环境里还没有独立真人复验通过。')
  else if (!passes.some((o) => o.holdout)) block('unverified', 'no_holdout', '独立复验还没有覆盖保留样本。')
  if (accepting && needsSecond(passes, gone)) block(...SECOND)
  for (const h of held) {
    if (h['state'] === 'verified') continue
    const lifted = promoting && h['own'] && passes.some((o) => o.holdout && o.created_at > h['updated_at'])
    if (lifted || (!promoting && h['state'] !== 'quarantined')) continue       // retest and retire advice does not move a pointer
    block(h['state'] === 'quarantined' ? 'quarantined' : 'unverified', `adaptation_${h['state']}`, h['state'] === 'quarantined' ? '该组合已隔离，重新独立复验通过后才能恢复。' : '该组合需要先重新复验。')
  }

  const { covered, needsReview } = await coverage(tx, cap, nodes)
  if (taskScope && !covered.task_kinds.includes(taskScope.toLowerCase())) block('unverified', 'task_not_covered', '这个版本没有登记适用于该任务。')
  return { ...found, passes, covered, needsReview }
}

export type Stopped = 'suspended' | 'retired' | 'quarantined' | 'failed' | 'unavailable'
/** What a person is told about a version that nobody should go on working with, wherever they meet it. */
export const SAID: Record<Stopped, string> = { suspended: '这个版本已停用，请先不要继续使用。', retired: '这个版本已退役，请先查看有没有新版本。', quarantined: '这个版本已隔离，请先不要继续使用。', failed: '这个版本没有通过复验，请先不要继续使用。', unavailable: '这个版本现在不能使用，请先联系维护人。' }
/** Why this version cannot be used now, or null. A disagreement between reviewers is no reason: work under way goes on, and only new work is not sent there. */
export async function stopped(ctx: Ctx, n: Node, envId: string | null): Promise<Stopped | null> {
  const v = (await ctx.tx.one(`SELECT * FROM ${n.type}_versions WHERE org_id=app_org() AND ${n.type}_id=$1 AND revision=$2`, [n.id, n.revision]))!
  if (v['status'] === 'suspended' || v['status'] === 'retired') return v['status']
  const { blockers } = n.type === 'asset' ? await inspect(ctx, n, { envId }) : await evaluate(ctx, v, { envId })
  return (['quarantined', 'failed', 'unavailable'] as const).find((s) => blockers.some((b) => b.status === s)) ?? null
}

export interface CapabilityState { recommendable: boolean; status: Status; reasons: Reason[] }
export interface DetailedState extends CapabilityState { evaluation: Evaluation; delivery: Node | null; revalidateAt: Date | null }

/** For a version already loaded through capabilityVersion(). */
export async function stateOf(ctx: Ctx, cap: Row, { taskScope = null, envId = null }: { taskScope?: string | null | undefined; envId?: string | null | undefined }): Promise<DetailedState> {
  const d = envId ? await ctx.tx.one(`SELECT * FROM defaults WHERE org_id=app_org() AND capability_id=$1 AND capability_revision=$2 AND env_id=$3 AND ($4::text IS NULL OR task_scope=$4)
     ORDER BY status, task_scope LIMIT 1`, [cap['capability_id'], cap['revision'], envId, taskScope]) : undefined
  const delivery: Node | null = d?.['delivery_variant_id'] ? { type: 'delivery', id: d['delivery_variant_id'], revision: d['delivery_revision'] } : null
  const evaluation = await evaluate(ctx, cap, { taskScope: taskScope ?? d?.['task_scope'], envId, delivery, revalidateAt: d?.['revalidate_at'] })
  const { blockers } = evaluation, worst = SEVERITY.find((s) => blockers.some((b) => b.status === s))
  const reasons: Reason[] = blockers.map(({ code, text }) => ({ code, text }))
  let status: Status
  if (d?.['status'] === 'suspended') {
    const a = await ctx.tx.one('SELECT state FROM adaptation_state WHERE org_id=app_org() AND capability_id=$1 AND capability_revision=$2 AND env_id=$3 AND task_scope=$4', [cap['capability_id'], cap['revision'], envId, d['task_scope']])
    status = worst === 'unavailable' ? worst : a?.['state'] === 'retired' || a?.['state'] === 'quarantined' ? a['state'] : 'suspended'
    reasons.unshift({ code: 'default_suspended', text: '这项推荐已暂停或停用。' })
  } else if (worst) status = worst
  else if (d) status = 'recommended'
  else { status = cap['status'] === 'verified' ? 'verified' : 'ready'; reasons.push({ code: 'not_default', text: '维护人没有把这个版本设为推荐。' }) }
  return { recommendable: status === 'recommended', status, reasons: isKeeper(ctx) ? reasons : [], evaluation, delivery, revalidateAt: d?.['revalidate_at'] ?? cap['revalidate_at'] ?? null }
}

/**
 * For other modules. Missing and hidden versions are simply not recommendable. Omit envId when it
 * is not known: the answer is then 'unverified', because results never carry over between environments.
 */
export async function capabilityState(ctx: Ctx, id: string, rev: number, at: { taskScope?: string | null | undefined; envId?: string | null | undefined } = {}): Promise<CapabilityState> {
  const v = await visibleVersion(ctx, id, rev)
  if (!v) return { recommendable: false, status: 'unavailable', reasons: [] }
  const { recommendable, status, reasons } = await stateOf(ctx, v, at)
  return { recommendable, status, reasons }
}

export interface Aside { reason?: string; notice: string; stop?: true }
const DISPUTED: Aside = { reason: 'review_contested', notice: '它或它依赖的资料，独立复验存在分歧或已经失效，待维护人处理。新任务请先不要采用。' }

/** Of these versions, as `id@revision`, the ones that something was found against, in them or in what they require. Given an environment, only what was found there or for every environment. */
export async function suspect(ctx: Ctx, assets: { id: string; revision: number }[], envId: string | null = null): Promise<{ id: string; revision: number }[]> {
  const needs = await ctx.tx.rows(`WITH RECURSIVE need(ref,type,id,revision) AS (SELECT i||'@'||r,'asset',i,r FROM unnest($1::text[],$2::int[]) AS n(i,r)
      UNION SELECT n.ref,l.dst_type,l.dst_id,l.dst_rev FROM need n JOIN links l ON l.org_id=app_org() AND l.src_type=n.type AND l.src_id=n.id AND l.src_rev=n.revision AND l.requirement='required')
    SELECT n.*, EXISTS (SELECT 1 FROM issues i WHERE i.org_id=app_org() AND i.target_type=n.type AND i.target_id=n.id AND i.target_rev=n.revision AND i.severity='critical' AND i.status<>'closed' AND i.confirmed_at IS NOT NULL AND ($3::text IS NULL OR i.env_id IN ('*',$3))) AS critical FROM need n`, [assets.map((a) => a.id), assets.map((a) => a.revision), envId])
  const bad = await contested(ctx.tx, [...new Map(needs.map((n) => [nodeRef(n as Node), n as Node])).values()], envId)
  return assets.filter(({ id, revision }) => needs.some((n) => n['ref'] === formatRef(id, revision) && (n['critical'] || bad.has(nodeRef(n as Node)))))
}
/** What to say of each of those. */
export async function doubtful(ctx: Ctx, assets: { id: string; revision: number }[], envId: string | null = null): Promise<Map<string, Aside>> {
  const out = new Map<string, Aside>()
  for (const { id, revision } of await suspect(ctx, assets, envId)) {
    const why = await stopped(ctx, { type: 'asset', id, revision }, envId)
    out.set(formatRef(id, revision), why ? { reason: why === 'failed' ? 'review_contested' : why, notice: SAID[why], stop: true } : DISPUTED)
  }
  return out
}


/**
 * Opinions as a keeper may read them. Someone who could still give a first independent opinion on
 * an unapproved version sees none until they have, except the two sides of a dispute that they could settle.
 */
export async function opinionsFor(ctx: Ctx, target: Node, nodes: Node[], undecided: boolean) {
  const rows = await ctx.tx.rows(`SELECT r.*, m.alias FROM reviews r LEFT JOIN memberships m ON m.org_id=r.org_id AND m.user_id=r.reviewer_id
    WHERE r.org_id=app_org() AND r.target_type=$1 AND r.target_id=$2 AND r.target_rev=$3 ORDER BY r.created_at, r.review_id`, [target.type, target.id, target.revision])
  const author = (await authorsOf(ctx.tx, nodes)).has(ctx.user.id), open = undecided ? await yetToJudge(ctx, target, nodes) : null
  const dispute = new Set(open ? (await standing(ctx.tx, [target], null)).filter((g) => g.open).flatMap((g) => g.opinions.map((o) => o.review_id)) : []), may = rows.filter((r) => !open || dispute.has(r['review_id']) || (open.length && r['reviewer_id'] === ctx.user.id))
  // Said whether or not there are any: that a first opinion exists would already tell what the version still waits for.
  const note = !open || dispute.size && !open.length ? {} : { opinions_note: open.length ? `${blind(open)[2]}${dispute.size ? '有分歧的意见可以查看。' : ''}` : '这里不显示他人的意见，也不说明有没有。请先独立评审，提交后再查看。' }
  const rulings = await ctx.tx.rows(`SELECT a.*, m.alias FROM adjudications a LEFT JOIN memberships m ON m.org_id=a.org_id AND m.user_id=a.adjudicator_id
    WHERE a.org_id=app_org() AND a.target_type=$1 AND a.target_id=$2 AND a.target_rev=$3 AND NOT $4 ORDER BY a.created_at`, [target.type, target.id, target.revision, !!open]), keeper = isKeeper(ctx)
  const gone = new Set((await ctx.tx.rows('SELECT sample_digest FROM leaked_samples WHERE org_id=app_org() AND sample_digest=ANY($1)', [rows.map((r) => r['sample_digest'])])).map((r) => r['sample_digest']))
  // Whoever wrote part of it reads what was said, never who said it, keeper or not. Their own opinions stay theirs.
  const name = (id: string, alias: string | null, as: [string, string]) => (author && id !== ctx.user.id ? { [as[0]]: null, [as[1]]: null } : { [as[0]]: id, [as[1]]: alias })
  // The words of an earlier reviewer, who was told that only keepers read them.
  const words = (r: Row) => (keeper || r['shown_to_author'] || r['reviewer_id'] === ctx.user.id ? { cases: r['cases'], reasons: r['reasons'] } : { cases: r['cases'].map(({ note, ...c }: ReviewCase) => c), reasons: null })
  return {
    ...note, opinions: may.map((r) => ({ review_id: r['review_id'], ...name(r['reviewer_id'], r['alias'], ['reviewer_id', 'reviewer']), reviewer_kind: r['reviewer_kind'], independent: r['independent'], can_veto: r['qualified'], verdict: r['verdict'], hard_failure: r['hard_failure'],
      blind: r['blind'], holdout: r['holdout'], env_id: r['env_id'], sample_digest: r['sample_digest'], sample_leaked: gone.has(r['sample_digest']), rubric_ref: r['rubric_ref'], ...words(r), at: r['created_at'] })),
    rulings: rulings.map((a) => ({ adjudication_id: a['adjudication_id'], ...name(a['adjudicator_id'], a['alias'], ['adjudicator_id', 'adjudicator']), verdict: a['verdict'], reasons: a['reasons'], settles: a['settles'], sample_digest: a['sample_digest'], at: a['created_at'] })),
  }
}


export interface CapabilityQuery { capability_id?: string; revision?: number; task_kind?: string; language?: string; market?: string; env_id?: string; query?: string; cursor?: string; limit?: number }

/** Recommended in this environment, then fewest conditions outside what was proven, then newest approval, then id. Every page is worked out again, so a cursor carries a place and never a permission. */
export async function findCapabilities(ctx: Ctx, { cursor, limit = 20, ...q }: CapabilityQuery) {
  const after = readCursor(ctx, ['get_capability', q], cursor, 4) as Rank | null
  if (q.revision && !q.capability_id) return fail('INVALID', '指定版本时要同时写明能力编号。')
  await requireEnv(ctx, q.env_id)
  if (q.capability_id) {
    const v = q.revision ? await capabilityVersion(ctx, q.capability_id, q.revision) : await currentVersion(ctx, q.capability_id, q)
    if (!v) return notFound()
    return { items: [await view(ctx, v, q, true)] }
  }
  const terms = termsOf(q.query ?? '')
  if (q.query !== undefined && !terms.length) return { items: [] }
  const ids = await ctx.tx.rows('SELECT capability_id FROM capabilities WHERE org_id=app_org() ORDER BY capability_id'), found: { rank: Rank; item: Awaited<ReturnType<typeof view>> }[] = []
  for (const { capability_id: id } of ids) {
    const v = await currentVersion(ctx, id, q)
    if (!v || (q.task_kind && !(v['applicability']?.task_kinds ?? []).map((t: string) => t.toLowerCase()).includes(q.task_kind.toLowerCase()))) continue
    const words = [id, v['title'], v['scope'], ...(v['applicability']?.task_kinds ?? [])].join(' ').toLowerCase()
    if (terms.length && !terms.some((t) => words.includes(t))) continue
    const item = await view(ctx, v, q, false)
    found.push({ item, rank: [item.recommendation.recommended ? 0 : 1, item.recommendation.outside.length, -(v['verified_at']?.getTime() ?? 0), id] })
  }
  const rest = found.sort((a, b) => order(a.rank, b.rank)).filter((x) => !after || order(x.rank, after) > 0), page = rest.slice(0, limit)
  return { items: page.map((x) => x.item), ...(rest.length > limit ? { next_cursor: writeCursor(ctx, ['get_capability', q], page.at(-1)!.rank) } : {}) }
}
type Rank = [recommended: number, outside: number, verified: number, id: string]
const order = (a: Rank, b: Rank): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0)

/** The version the default points at, suspended or not; otherwise the newest one this person may see. */
async function currentVersion(ctx: Ctx, id: string, q: CapabilityQuery): Promise<Row | undefined> {
  const d = await ctx.tx.one(`SELECT capability_revision AS r FROM defaults WHERE org_id=app_org() AND capability_id=$1 AND ($2::text IS NULL OR env_id=$2) AND ($3::text IS NULL OR task_scope=lower($3))
    ORDER BY status, updated_at DESC, env_id LIMIT 1`, [id, q.env_id ?? null, q.task_kind ?? null])
  const revisions = d ? [d] : await ctx.tx.rows('SELECT revision AS r FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 ORDER BY revision DESC', [id])
  for (const { r } of revisions) { const v = await visibleVersion(ctx, id, r); if (v) return v }
  return undefined
}

async function view(ctx: Ctx, v: Row, q: CapabilityQuery, full: boolean) {
  const id = v['capability_id'] as string, rev = v['revision'] as number, self: Node = { type: 'capability', id, revision: rev }
  const s = await stateOf(ctx, v, { taskScope: q.task_kind?.toLowerCase(), envId: q.env_id }), { closure, covered, needsReview, nodes } = s.evaluation
  const outside = ([['task_kinds', q.task_kind], ['languages', q.language], ['markets', q.market]] as [keyof Applicability, string | undefined][])
    .filter(([d, want]) => want && !covered[d].includes(want.toLowerCase())).map(([d]) => d)
  // Approval may still be pending for those allowed to look; anything else missing hides every detail.
  const usable = closure.blocked.every((b) => b.reason === 'status_candidate')
  const recommended = s.recommendable && !outside.length, newer = usable ? await outdated(ctx, closure.assets) : []
  const status: Status = !usable ? 'unavailable' : s.status
  const base = {
    ref: formatRef(id, rev), capability_id: id, revision: rev, title: v['title'], scope: v['scope'], version_status: v['status'], available: usable,
    conditions: { applies_to: covered, needs_review: needsReview },
    recommendation: { recommended, status, label: outside.length && s.recommendable ? '不在已验证范围内' : LABEL[status], outside, why: explain(status, covered, outside, !!q.env_id), ...(isKeeper(ctx) ? { reasons: s.reasons } : {}) }, revalidate_at: s.revalidateAt,
    ...(recommended && s.delivery ? { delivery: formatRef(s.delivery.id, s.delivery.revision) } : {}),
    ...(newer.length ? { newer_basis: { versions: newer, notice: '依据已有新版本，待复核。' } } : {}),
  }
  if (!full) return base
  const blind = v['status'] === 'candidate' && !!await yetToJudge(ctx, self, nodes)
  return {
    ...base,
    ...(usable || isKeeper(ctx) ? await parts(ctx, self, closure.assets, blind, q.env_id) : {}),
    environments: await environments(ctx, v, q, blind),
    versions: await visibleVersions(ctx, id),
    ...(isKeeper(ctx) ? { ...await opinionsFor(ctx, self, nodes, v['status'] === 'candidate'), history: (await history(ctx, id)).filter((h) => !blind || h['to_revision'] !== rev) } : {}),
  }
}

function explain(status: Status, covered: Applicability, outside: string[], envGiven: boolean): string {
  if (status === 'unavailable') return '当前不可用。'
  if (outside.length) return `只在这些条件下验证过：任务 ${covered.task_kinds.join('、') || '未登记'}；语言 ${covered.languages.join('、') || '未登记'}；市场 ${covered.markets.join('、') || '未登记'}。其他条件仍需复验。`
  if (status === 'recommended') return '在这个环境中经独立复验，并由维护人确认。请先核对适用条件。'
  if (status === 'unverified' && !envGiven) return '没有提供当前环境，暂不能判断是否已验证。'
  return ({ unverified: '在这个环境里还没有通过独立复验。', ready: '已复验，等待维护人确认。', verified: '可以按固定版本查看，但不是当前推荐。', suspended: '维护人已暂停推荐。', retired: '在这个环境里已停用。' } as Partial<Record<Status, string>>)[status] ?? '目前不推荐使用。'
}

/** What was decided about any version of it, newest first: changes of the recommendation, and what was done when an environment changed. */
async function history(ctx: Ctx, id: string) {
  return ctx.tx.rows(`SELECT x.at, x.kind, x.action, x.from_revision, x.to_revision, x.task_scope, x.env_id, x.reason, m.alias AS by FROM (
      SELECT at, 'recommendation' AS kind, action, from_revision, to_revision, task_scope, env_id, reason, actor, id::text AS n FROM default_events WHERE org_id=app_org() AND capability_id=$1
      UNION ALL SELECT created_at, 'adaptation', disposition, capability_revision, capability_revision, task_scope, env_id, reason, owner_id, decision_id FROM adaptation_decisions WHERE org_id=app_org() AND capability_id=$1) x
    LEFT JOIN memberships m ON m.org_id=app_org() AND m.user_id=x.actor ORDER BY x.at DESC, x.kind, x.n DESC LIMIT 50`, [id])
}

/** Each reference is authorized on its own. What cannot be read is left out without a trace. `blind`: whoever still has to judge it is not told who wrote the parts under review. */
async function parts(ctx: Ctx, self: Node, required: { id: string; revision: number }[], blind: boolean, envId: string | undefined) {
  const card = `v.asset_id, v.revision, v.kind, v.title, v.author_alias, v.rights, v.status, v.verified_at, v.revalidate_at, v.provenance, ${authorHidden('$4')} AS author_hidden,
    least(l.valid_until, as_deadline(CASE v.kind WHEN 'resource' THEN v.payload->>'expires_at' END), as_deadline(d.details->>'valid_until')) AS valid_until`
  const from = `JOIN asset_access($4,$5,$6) a ON a.asset_id=v.asset_id AND a.revision=v.revision AND a.can_read
    JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision`
  const needed: Node[] = required.map((n) => ({ type: 'asset', ...n }))
  const method = await ctx.tx.rows(`SELECT ${card}, v.payload FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r ${from}
    LEFT JOIN links k ON k.org_id=app_org() AND k.src_type='capability' AND k.src_id=$7 AND k.src_rev=$8 AND k.dst_type='asset' AND k.dst_id=v.asset_id AND k.dst_rev=v.revision AND k.requirement='required'
    ORDER BY k.position NULLS LAST, v.asset_id, v.revision`, [...nodeParams(needed), ...accessParams(ctx), self.id, self.revision])
  const others = await ctx.tx.rows(`SELECT ${card}, k.requirement, k.relation, k.basis, d.details, v.payload FROM unnest($1::text[],$2::text[],$3::int[]) AS c(t,i,r) JOIN links k ON k.org_id=app_org() AND k.src_type=c.t AND k.src_id=c.i AND k.src_rev=c.r AND k.dst_type='asset' AND k.requirement<>'required'
    JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=k.dst_id AND v.revision=k.dst_rev ${from} ORDER BY k.position, v.asset_id, v.revision`, [...nodeParams([self]), ...accessParams(ctx)])
  const show = (r: Row) => ({ ref: formatRef(r['asset_id'], r['revision']), kind: r['kind'], title: r['title'], author: r['author_hidden'] || (blind && r['status'] !== 'verified') ? null : r['author_alias'], rights: r['rights'], valid_until: r['valid_until'], verified_at: r['verified_at'], revalidate_at: r['revalidate_at'],
    evidence_level: r['provenance'] === 'unverified' ? '待核实' : r['status'] === 'verified' ? '已复验' : '待复验' })
  // A success holds for the version and environment it was recorded with, and says nothing about others. Whether its method was stopped, hidden or never there is not told apart.
  const cases = others.filter((r) => r['kind'] === 'success'), free = new Set((await ctx.tx.rows(`SELECT asset_id||'@'||revision AS ref FROM asset_access($1,$2,$3) WHERE usable AND asset_id||'@'||revision=ANY($4)
    UNION ALL SELECT capability_id||'@'||revision FROM capability_versions WHERE org_id=app_org() AND status='verified' AND capability_id||'@'||revision=ANY($4)`, [...accessParams(ctx), cases.map((r) => String(r['payload'].method_ref))])).map((r) => r['ref']))
  const proof = (r: Row) => {
    const where = r['details']?.environment_ref ?? null
    return { environment_ref: where, limits: r['details']?.limits ?? [], notices: [...(envId && where !== envId ? [where ? '其他环境的证明' : '没有登记环境，不能当作这个环境的证明'] : []), ...(parseRef(String(r['payload'].method_ref)) && !free.has(r['payload'].method_ref) ? ['所用的方法版本现在不能使用'] : [])] }
  }
  const side = (requirement: string) => others.filter((r) => r['requirement'] === requirement).map((r) => ({ ...show(r), relation: r['relation'], basis: r['basis'], ...(r['kind'] === 'success' ? proof(r) : {}) }))
  return { method: method.map((r) => ({ ...show(r), content: r['payload'] })), evidence: side('evidence'), optional: side('optional') }
}

/** Verification is per environment. Older environments keep their own state when a new one appears. `blind`: that somebody reviewed it there is not told. */
async function environments(ctx: Ctx, v: Row, q: CapabilityQuery, blind: boolean) {
  const rows = await ctx.tx.rows(`SELECT e.* FROM environments e WHERE e.org_id=app_org() AND (e.env_id=$3
      OR EXISTS (SELECT 1 FROM defaults d WHERE d.org_id=e.org_id AND d.env_id=e.env_id AND d.capability_id=$1 AND d.capability_revision=$2)
      OR EXISTS (SELECT 1 FROM adaptation_state s WHERE s.org_id=e.org_id AND s.env_id=e.env_id AND s.capability_id=$1 AND s.capability_revision=$2)
      OR NOT $4 AND EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=e.org_id AND r.env_id=e.env_id AND r.target_type='capability' AND r.target_id=$1 AND r.target_rev=$2))
    ORDER BY e.env_id=$3 DESC NULLS LAST, e.created_at DESC, e.env_id LIMIT 10`, [v['capability_id'], v['revision'], q.env_id ?? null, blind])
  const out = []
  for (const e of rows) {
    const { status } = await stateOf(ctx, v, { taskScope: q.task_kind?.toLowerCase(), envId: e['env_id'] })
    out.push({ env_id: e['env_id'], provider: e['provider'], model: e['model'], model_revision: e['model_revision'], client: e['client'], confidence: e['confidence'], status, label: LABEL[status] })
  }
  return out
}

async function visibleVersions(ctx: Ctx, id: string) {
  const rows = await ctx.tx.rows('SELECT revision FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 ORDER BY revision DESC LIMIT 20', [id])
  const out = []
  for (const { revision } of rows) { const v = await visibleVersion(ctx, id, revision); if (v) out.push({ ref: formatRef(id, revision), status: v['status'] }) }
  return out
}
