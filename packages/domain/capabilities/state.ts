/**
 * The one place that decides whether a capability version may be recommended or made the default.
 * Computed live on every call: rights, reviews and issues take effect without waiting for a job.
 */
import type { Ctx } from '#core/types.ts'
import type { Reads, Row } from '#core/db.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, accessTo, closuresOf, isKeeper, requiredLinks, type Closure, type Node } from '#domain/access.ts'
import { HELD, heldBack } from './author.ts'
import { NODES, authorsBy, capabilityVersions, nodeParams, nodeRef, unjudged, type Unjudged } from './graph.ts'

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
/** One entry per version, in the order they came, for as many of them as somebody asks for. */
class PerNode<T> {
  readonly #by = new Map<string, { n: number; x: T }[]>()
  constructor(xs: T[], of: (x: T) => Node) { for (const [n, x] of xs.entries()) { const ref = nodeRef(of(x)); if (!this.#by.get(ref)?.push({ n, x })) this.#by.set(ref, [{ n, x }]) } }
  of(nodes: Node[]): T[] { return nodes.flatMap((n) => this.#by.get(nodeRef(n)) ?? []).sort((a, b) => a.n - b.n).map(({ x }) => x) }
}
const rowNode = (r: Row): Node => ({ type: r['t'], id: r['i'], revision: r['r'] })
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
 * Read once for all `nodes`, then weighed for any of them that belong together: a ruling is looked at only where one of those met an objection,
 * so what is found of one version must not hang on others that merely happen to be read with it.
 */
interface Weighed { groups: Group[]; gone: Map<string, Opinion[]>; lost: Set<string> }
async function weigh(tx: Reads, nodes: Node[], envId: string | null): Promise<(among: Node[]) => Weighed> {
  const all = await tx.rows(
    `SELECT ${OPINION} FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r
     WHERE r.independent AND r.reviewer_kind='human' AND r.verdict<>'not_run' AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4) ORDER BY r.created_at, r.review_id`, [...nodeParams(nodes), envId])
  const fault = await passFaults(tx, all.filter((r) => r['verdict'] === 'pass')), ruled = !all.some((r) => r['verdict'] === 'fail') ? [] : await tx.rows(`SELECT n.*, a.verdict, a.settles FROM ${NODES} JOIN adjudications a ON a.org_id=app_org() AND a.target_type=n.t AND a.target_id=n.i AND a.target_rev=n.r
     ORDER BY a.created_at DESC, a.adjudication_id`, nodeParams(nodes))
  const nodeOf = (r: Row): Node => ({ type: r['target_type'], id: r['target_id'], revision: r['target_rev'] }), of = (rows: Row[]) => grouped(rows, (r) => nodeRef(nodeOf(r))) as unknown as Map<string, Opinion[]>
  const said = new PerNode(all, nodeOf), rulings = new PerNode(ruled, rowNode)
  return (among) => {
    const heard = said.of(among), settling = heard.some((r) => r['verdict'] === 'fail') ? rulings.of(among) : []
    const passed = heard.filter((r) => r['verdict'] === 'pass'), counts = heard.filter((r) => (r['verdict'] === 'pass' ? !fault(r) : !r['leaked'])), gone = of(passed.filter(fault)), passes = of(passed.filter((r) => !fault(r)))
    const groups = [...grouped(counts, (r) => `${nodeRef(nodeOf(r))} ${r['sample_digest']} ${envId ?? r['env_id']}`).values()].map((rs): Group => ({ target: nodeOf(rs[0]!), sample: rs[0]!['sample_digest'], opinions: rs as unknown as Opinion[], ruling: null, open: false, outcome: 'pass' }))
    for (const g of groups) {
      // A ruling for a pass falls with it: the objection was never answered by anything that still counts.
      const mine = settling.filter((a) => g.opinions.some((o) => a['settles'].includes(o.review_id) && (a['verdict'] === 'fail' || o.verdict === 'pass')))
      const settled = new Set(mine.flatMap((a) => a['settles'] as string[]))
      g.ruling = mine[0]?.['verdict'] ?? null
      const live = new Set([...g.opinions.filter((o) => !settled.has(o.review_id)).map((o) => o.verdict), ...(g.ruling ? [g.ruling] : [])])
      g.open = live.size > 1
      g.outcome = live.has('fail') ? 'fail' : 'pass'
    }
    return { groups, gone, lost: new Set([...gone].filter(([ref, xs]) => lostTo(xs, passes.get(ref) ?? [])).map(([ref]) => ref)) }
  }
}
export const standing = async (tx: Reads, nodes: Node[], envId: string | null): Promise<Group[]> => (await weigh(tx, nodes, envId))(nodes).groups

/** SQL condition on reviews r, with the environment or null in $4. */
const VETO = `r.hard_failure AND r.reviewer_kind IN ('human','program') AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4)`
const VETOES = `FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r
     WHERE ${VETO}`
/** Parts that nobody reviewed by themselves and that were approved together with a capability, when no capability they are in has a review left that counts. */
export async function voidedWhole(tx: Reads, nodes: Node[], envId: string | null): Promise<string[]> {
  const rows = await tx.rows(`SELECT ${OPINION}, n.t||':'||n.i||'@'||n.r AS part, c.capability_id||'@'||c.revision AS whole, c.verified_at=v.verified_at AS together FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r AND v.status='verified'
      JOIN links l ON l.org_id=v.org_id AND l.dst_type='asset' AND l.dst_id=n.i AND l.dst_rev=n.r AND l.requirement='required' AND l.src_type='capability' JOIN capability_versions c ON c.org_id=l.org_id AND c.capability_id=l.src_id AND c.revision=l.src_rev
      CROSS JOIN LATERAL (SELECT 'capability' AS t, c.capability_id AS i, c.revision AS r UNION ALL SELECT 'delivery', d.delivery_variant_id, d.revision FROM delivery_versions d WHERE d.org_id=c.org_id AND d.capability_id=c.capability_id AND d.capability_revision=c.revision) of
      JOIN reviews r ON r.org_id=c.org_id AND r.target_type=of.t AND r.target_id=of.i AND r.target_rev=of.r
    WHERE r.independent AND r.reviewer_kind='human' AND r.verdict='pass' AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4)
      AND NOT EXISTS (SELECT 1 FROM reviews o WHERE o.org_id=v.org_id AND o.target_type='asset' AND o.target_id=n.i AND o.target_rev=n.r AND o.independent AND o.reviewer_kind='human' AND o.verdict='pass')`, [...nodeParams(nodes), envId])
  const fault = await passFaults(tx, rows), parts = grouped(rows, (r) => r['part'])
  const holds = (of: Row[]): boolean => { const gone = of.filter(fault), passes = of.filter((r) => !fault(r)); return !lostTo(gone as unknown as Opinion[], passes as unknown as Opinion[]) }
  return [...parts].filter(([, of]) => of.some((r) => r['together']) && ![...grouped(of, (r) => r['whole']).values()].some(holds)).map(([part]) => part)
}
/** Which of these, as nodeRef, were vetoed, failed, are disputed or contradicted by a critical failure, or have lost the evidence they stood on, in any environment or in the one given. A pass no longer speaks for them without saying where. */
export const contested = async (tx: Reads, nodes: Node[], envId: string | null = null): Promise<Set<string>> => (await contestedAmong(tx, nodes, envId))(nodes)
/** The same, read once for all `nodes`, for any of them that belong together. */
export async function contestedAmong(tx: Reads, nodes: Node[], envId: string | null): Promise<(among: Node[]) => Set<string>> {
  const vetoed = new Set((await tx.rows(`SELECT n.t, n.i, n.r ${VETOES} AND r.qualified`, [...nodeParams(nodes), envId])).map((v) => nodeRef(rowNode(v)))), weighed = await weigh(tx, nodes, envId)
  const against = new PerNode((await counterexamples(tx, nodes)).filter((c) => c.critical && c.late), (c) => c.of), voided = new Set(await voidedWhole(tx, nodes, envId))
  return (among) => {
    const { groups, lost } = weighed(among)
    return new Set([...groups.filter((g) => g.open || g.outcome === 'fail').map((g) => nodeRef(g.target)), ...among.map(nodeRef).filter((ref) => vetoed.has(ref) || voided.has(ref)), ...lost, ...against.of(among).filter((c) => !passedCase(groups, [c.of], c.ref)).map((c) => nodeRef(c.of))])
  }
}

/** What the independent checks of a version come to by themselves. `more`: they do not count, or a case that has to pass needs a second person. */
export type Verdict = 'none' | 'passed' | 'failed' | 'disputed' | 'more'
/** Each of these by itself, by nodeRef. For the author and for whoever decides on it: whether it can be approved is asked elsewhere, and not changed by this. */
export async function verdicts(tx: Reads, nodes: Node[]): Promise<Map<string, Verdict>> {
  if (!nodes.length) return new Map()
  const vetoed = new Set((await tx.rows(`SELECT n.t, n.i, n.r ${VETOES} AND r.qualified`, [...nodeParams(nodes), null])).map((v) => nodeRef(rowNode(v)))), weighed = await weigh(tx, nodes, null)
  return new Map(nodes.map((n): [string, Verdict] => {
    const ref = nodeRef(n), { groups, gone: all } = weighed([n]), gone = all.get(ref) ?? [], passes = groups.filter((g) => !g.open && g.outcome === 'pass').flatMap((g) => g.opinions.filter((o) => o.verdict === 'pass'))
    return [ref, vetoed.has(ref) || groups.some((g) => !g.open && g.outcome === 'fail') ? 'failed' : groups.some((g) => g.open) ? 'disputed' : !groups.length && !gone.length ? 'none' : !passes.length || needsSecond(passes, gone) ? 'more' : 'passed']
  }))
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
export const CONCERNS = (id: string, to: string): string => `(position(${id}||'@' IN v.payload::text||coalesce(d.details::text,''))>0 AND EXISTS (SELECT 1 FROM regexp_matches(v.payload::text||coalesce(d.details::text,''), '(?:^|[^a-z0-9._-])'||replace(${id},'.','\\.')||'@([0-9]{1,9})(?![0-9])', 'g') AS m WHERE m[1]::int<=${to})
  OR EXISTS (SELECT 1 FROM links l WHERE l.org_id=v.org_id AND l.dst_type='asset' AND l.dst_id=v.asset_id AND l.dst_rev=v.revision AND l.relation='contradicted_by' AND ((l.src_type='asset' AND l.src_id=${id} AND l.src_rev<=${to})
    OR EXISTS (SELECT 1 FROM links m WHERE m.org_id=l.org_id AND m.src_type=l.src_type AND m.src_id=l.src_id AND m.src_rev=l.src_rev AND m.dst_type='asset' AND m.dst_id=${id} AND m.dst_rev<=${to})))
  OR EXISTS (SELECT 1 FROM submissions s WHERE s.org_id=v.org_id AND s.asset_id=${id} AND s.status='accepted' AND s.result_revision<=${to} AND v.asset_id||'@'||v.revision=ANY(s.regression_refs)))`
/** The failures these versions have to be shown to handle: the ones their proposal named, and every approved one known of an earlier revision, however the new one was made. */
export async function regressionRefs(tx: Reads, nodes: Node[]): Promise<{ of: Node; ref: string }[]> {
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

const norm = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).toLowerCase()) : [])
/** Where the version is actually supported: its own claim, cut down by the conditions of its required parts and by success records. */
function coverage(claimed: any, required: any[], successes: { a: any; counts: boolean }[]): { covered: Applicability; needsReview: Applicability } {
  const covered = { task_kinds: [], languages: [], markets: [] } as Applicability, needsReview = structuredClone(covered)
  for (const d of DIMENSIONS) for (const claim of norm(claimed?.[d])) {
    // Task kinds describe the whole capability; general-purpose parts are often filed under another kind.
    const parts = d === 'task_kinds' || required.every((a) => { const declared = norm(a?.[d]); return !declared.length || declared.includes('*') || declared.includes(claim) })
    const proven = d === 'task_kinds' || !successes.length || successes.some((s) => s.counts && norm(s.a?.[d]).includes(claim))
    ;(parts && proven ? covered : needsReview)[d].push(claim)
  }
  return { covered, needsReview }
}

/** Every part of the combination must be known; otherwise results from it cannot be carried over. */
export const envKnown = (e: Row | undefined): boolean => !!e && e['confidence'] !== 'unknown' && ['model_revision', 'client_version', 'tools_digest', 'config_digest'].every((k) => e[k])

const HARD_FAILURE = '有必须通过的用例没过，不能用其他分数抵消。请提交新版本。'
export interface Evaluation {
  blockers: Blocker[]; nodes: Node[]; closure: Closure
  /** Required asset versions still awaiting approval; promotion approves them together with the capability. */
  candidates: Node[]; passes: Opinion[]; covered: Applicability; needsReview: Applicability
  /** Things the approver should read that do not decide anything by themselves. */
  notices: string[]
}
export interface Target {
  taskScope?: string | null | undefined; delivery?: Node | null | undefined; promoting?: boolean
  /** Somebody is about to accept it anew, so what only new acceptances need is asked for. A return to a version accepted before is not that. */
  accepting?: boolean
  /** When the recommendation in question has to be reviewed again. */
  revalidateAt?: Date | null | undefined
  /** The version gets a new date for its next review, so that the old one has passed does not stop it. */
  redating?: boolean
  /** Versions the caller still has to judge, as unjudged() gives them. They are looked at as if nobody had judged them. */
  unseen?: Unjudged
}
type At = Target & { envId?: string | null | undefined }

interface Asked { self: Node; delivery?: Node | null | undefined; accepting?: boolean }
/**
 * Everything inspect() has to know about any number of versions, asked once for all of them and everything they need.
 * It only reads. What follows for one of them is worked out from its own parts alone, in inspected().
 */
async function readAll(ctx: Ctx, asked: Asked[], envId: string | null) {
  const { tx, now } = ctx, start = distinct(asked.flatMap(({ self, delivery }) => (delivery ? [self, delivery] : [self]))), forms = start.filter((n) => n.type === 'delivery')
  // Loaded with a delivery form but not a part of the method.
  const loaded = new PerNode(forms.length ? await tx.rows(`SELECT n.*, c.ref FROM ${NODES} JOIN delivery_versions d ON d.org_id=app_org() AND d.delivery_variant_id=n.i AND d.revision=n.r CROSS JOIN LATERAL unnest(d.context_refs) AS c(ref)`, nodeParams(forms)) : [], rowNode)
  const extra: Node[] = loaded.of(forms).map((l) => ({ type: 'asset', ...parseRef(l['ref'])! })), roots = distinct([...start, ...extra])
  const links = await requiredLinks(ctx, roots), access = await accessTo(ctx, links.reach(roots)), closed = await closuresOf(ctx, roots, links, access), closures = new Map(roots.map((n, at) => [nodeRef(n), closed[at]!]))
  const nodes = links.reach(start), params = nodeParams(nodes), assets = nodes.filter((n) => n.type === 'asset'), inner = nodes.filter((n) => n.type === 'capability')
  const parts = new Map((assets.length ? await tx.rows(`SELECT n.*, v.applicability, v.provenance='unverified' AS doubtful, coalesce(v.revalidate_at<=$4,false) AS due, v.scope='callable' OR coalesce(v.kind='knowledge' AND as_start(v.payload->>'valid_from')>$4,false) AS not_yet
    FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r`, [...nodeParams(assets), now]) : []).map((r) => [nodeRef(rowNode(r)), r]))
  const approved = new Set((inner.length ? await tx.rows(`SELECT n.* FROM ${NODES} JOIN capability_versions c ON c.org_id=app_org() AND c.capability_id=n.i AND c.revision=n.r AND c.status='verified'`, nodeParams(inner)) : []).map((r) => nodeRef(rowNode(r))))
  const weighed = await weigh(tx, nodes, envId), authors = await authorsBy(tx, nodes)
  // Per version: a sample voided that also held an objection, whether somebody vetoed it, and whether a critical problem is known there.
  const marks = new Map((await tx.rows(`SELECT n.*, (SELECT max(k.created_at) FROM reviews r JOIN leaked_samples k ON k.org_id=r.org_id AND k.sample_digest=r.sample_digest WHERE r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r AND r.independent AND r.reviewer_kind='human' AND r.verdict='fail') AS voided_at,
      (SELECT bool_or(r.qualified) FROM reviews r WHERE r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r AND ${VETO}) AS veto,
      (SELECT bool_or(i.confirmed_at IS NOT NULL) FROM issues i WHERE i.org_id=app_org() AND i.target_type=n.t AND i.target_id=n.i AND i.target_rev=n.r AND i.severity='critical' AND i.status<>'closed' AND ($4::text IS NULL OR i.env_id IN ('*',$4))) AS critical
    FROM ${NODES}`, [...params, envId])).map((r) => [nodeRef(rowNode(r)), r]))
  const against = await counterexamples(tx, nodes), waiting = asked.some((a) => a.accepting) ? assets.filter((n) => access.get(nodeRef(n))?.reason === 'status_candidate') : []
  const regressions = waiting.length ? await regressionRefs(tx, waiting) : [], known = await mayName(ctx, [...against, ...regressions].map((x) => x.ref))
  return { links, closures, loaded, parts, approved, weighed, authors, marks, against: new PerNode(against, (c) => c.of), regressions: new PerNode(regressions, (r) => r.of), known }
}
type Known = Awaited<ReturnType<typeof readAll>>
const distinct = (nodes: Node[]): Node[] => [...new Map(nodes.map((n) => [nodeRef(n), n])).values()]

/** What stops any version, whatever it is: rights and freshness of everything required, open or failed reviews, vetoes and critical issues. */
export const inspect = async (ctx: Ctx, self: Node, at: At): Promise<Inspection> => inspected(await readAll(ctx, [{ ...at, self }], at.envId ?? null), self, at)
type Inspection = ReturnType<typeof inspected>
function inspected(all: Known, self: Node, { delivery = null, promoting = false, accepting = false, redating = false, unseen = new Map() }: Target) {
  const nodes = all.links.reach(delivery ? [self, delivery] : [self])
  const blockers: Blocker[] = [], block = (status: Status, code: string, text: string) => { if (!blockers.some((b) => b.code === code && b.text === text)) blockers.push({ status, code, text }) }

  // Rights and freshness of everything required, for this person, right now.
  const each = (delivery ? [self, delivery] : [self]).map((n) => all.closures.get(nodeRef(n))!), closure: Closure = { available: each.every((c) => c.available), assets: each.flatMap((c) => c.assets), blocked: each.flatMap((c) => c.blocked) }
  const candidates: Node[] = [], hidden = new Set(closure.blocked.filter((b) => b.reason === 'hidden').map((b) => nodeRef(b.node)))
  if (hidden.size) block('unavailable', 'part_hidden', '有必要资料你无权查看。')      // never which, never how many, never what else is wrong with it
  for (const b of closure.blocked) {
    if (hidden.has(nodeRef(b.node))) continue
    if (redating && b.reason === 'revalidation_due' && nodeRef(b.node) === nodeRef(self)) continue
    if (b.reason === 'status_candidate') { if (!candidates.some((n) => nodeRef(n) === nodeRef(b.node))) candidates.push(b.node) }
    else block('unavailable', b.reason, `必要资料 ${formatRef(b.node.id, b.node.revision)} 不可用。`)
  }
  if (candidates.length && !promoting) block('unavailable', 'part_not_approved', '必要资料还没有通过复验。')
  // Loaded with this form but not a part of the method: promotion never approves these, so they, and what they need, must be usable already.
  if (delivery && all.loaded.of([delivery]).map((l) => `asset:${l['ref']}`).some((ref) => !nodes.some((n) => nodeRef(n) === ref) && !all.closures.get(ref)!.available)) block('unavailable', 'context_unavailable', '一并加载的资料当前不可用。')
  for (const n of nodes) {
    const p = all.parts.get(nodeRef(n)), due = p?.['due'] && !(redating && nodeRef(n) === nodeRef(self))
    if ((p?.['doubtful'] || due) && !hidden.has(nodeRef(n))) block('unavailable', p!['doubtful'] ? 'provenance_unverified' : 'revalidation_due', `必要资料 ${formatRef(n.id, n.revision)} 待核实或需要复验。`)
  }
  if (nodes.some((n) => n.type === 'capability' && nodeRef(n) !== nodeRef(self) && !all.approved.has(nodeRef(n)))) block('unavailable', 'part_not_approved', '必要的能力版本还没有通过复验。')

  // No veto or open question anywhere in it. A hard failure from someone who could not judge it, such as its author, stops nobody.
  const told = nodes.filter((n) => !unseen.has(nodeRef(n))), { groups, gone, lost } = all.weighed(told), authors = new Set(nodes.flatMap((n) => [...all.authors.get(nodeRef(n)) ?? []])), marks = (ns: Node[]): Row[] => ns.map((n) => all.marks.get(nodeRef(n))!)
  // Voiding a sample that also held an objection must not clear the way by itself: a review after that has to speak for the version.
  const changed = Math.max(...nodes.flatMap((n) => all.links.of(n).map((l) => l.at.getTime())), ...marks(nodes).map((m) => m['voided_at']?.getTime() ?? -Infinity))
  if (groups.some((g) => g.open)) block('disputed', 'dispute', '独立评审有分歧，需要第三位复核人裁定。')
  if (groups.some((g) => !g.open && g.outcome === 'fail')) block('failed', 'sample_failed', '有样本未通过独立复验。')
  const vetoes = marks(told).map((m) => m['veto'] as boolean | null), veto = vetoes.includes(true)
  if (veto) block('failed', 'hard_failure', HARD_FAILURE)
  // Whoever accepts it anew is told below that a review is missing; for anything else this is why it no longer holds.
  if ([...lost].some((ref) => !accepting || ref !== nodeRef(delivery ?? self))) block('unverified', 'review_void', '原有的独立复验不再算数：所用的样本已泄露，或所用的判断标准不合格、已不能使用。需要重新独立复验。')
  // An unconfirmed report stops a promotion, but one member's word does not stop everyone's current method.
  if (marks(nodes).some((m) => m['critical'] || promoting && m['critical'] === false)) block('quarantined', 'critical_issue', '有关键问题尚未解决。')

  // What is known to go wrong must be shown to work again: critical counterexamples wherever the version is used, the samples of a change before it is accepted.
  const against = all.against.of(nodes), redone = (x: { of: Node; ref: string }): boolean => passedCase(groups, [delivery ?? self, x.of], x.ref, (o) => !authors.has(o.reviewer_id))
  const unanswered = against.filter((c) => c.critical && (accepting || c.late) && !redone(c)), missed = accepting ? all.regressions.of(candidates).filter((r) => !redone(r)) : []
  const names = (xs: { ref: string }[]): string[] => [...new Set(xs.map((x) => x.ref))].filter((r) => all.known.has(r))
  // One the person may not see is not named. That is only said when there is nothing else to say.
  const stop = (xs: { ref: string }[], status: Status, code: string, one: (ref: string) => string, hidden: string): void => { if (xs.length) for (const text of names(xs).length ? names(xs).map(one) : [hidden]) block(status, code, text) }
  // Worded so that whoever still has to judge it cannot tell whether somebody ran it.
  stop(unanswered, promoting || accepting ? 'unverified' : 'quarantined', 'critical_counterexample', (r) => `严重反例 ${r} 需要重新测试通过。`, '有严重反例需要重新测试通过。')
  stop(missed, 'unverified', 'regression_not_run', (r) => `回归样本 ${r} 需要测试通过。`, '有回归样本需要测试通过。')
  const notices = [...(!veto && vetoes.includes(false) ? ['作者本人报告过，有必须通过的用例没过。这不会自动阻止使用，请先核对。'] : []), ...names(against).map((r) => `关联了反例 ${r}。`)]

  /** Opinions on exactly this target that count now: a pass, from nobody who wrote a part, given after the parts last changed. */
  const own = nodeRef(delivery ?? self), mine = groups.filter((g) => g.outcome === 'pass' && !g.open && nodeRef(g.target) === own).flatMap((g) => g.opinions.filter((o) => o.verdict === 'pass')), since = (o: Opinion): boolean => o.created_at.getTime() > changed
  const passes = (counts: (o: Opinion) => boolean): Opinion[] => mine.filter((o) => !authors.has(o.reviewer_id) && since(o) && counts(o))
  return { blockers, block, nodes, closure, candidates, passes, gone: [...gone.get(own) ?? [], ...mine.filter((o) => !since(o))], notices }
}

export const SECOND = ['unverified', 'needs_second_reviewer', '评审里有必须通过的用例，需要两位独立评审人在同一个样本上分别通过。'] as const

/** Said to everyone who still has to judge it, whether or not others already did. `open`: what is left for someone who gave an opinion that did not cover it, or HELD for whoever wrote it. */
export const blind = (open: readonly string[]) => (open === HELD ? ['unverified', 'no_independent_pass', '独立复验还没有完成。还有人没有检查，所以这里不说明有没有结果。'] : open.length ? ['unverified', 'case_open', `你还没有独立评审这些必须通过的用例：${open.join('、')}。提交之前，这里不说明他人的意见。`]
  : ['unverified', 'no_independent_pass', '独立复验还没有完成。你还没有提交自己的独立意见，所以这里不说明他人是否评审过。']) as readonly [Status, string, string]
/**
 * Runs `look` for each and, when it found something in the way of an unapproved version that the caller still has to judge, once more
 * as if nobody had judged it: what is missing would tell what the first reviewer said. Two opinions that disagree, or all
 * that are needed, were given without knowing of each other, so there is nothing left to protect. For whoever wrote the version, everything is held back until all have judged it, see author.ts.
 * `judges`: what each is about.
 */
async function unspoiledAll<T extends { blockers: Blocker[]; candidates: Node[] }>(ctx: Ctx, judges: Node[][], envId: string | null, look: (n: number, unseen?: Unjudged) => T | Promise<T>): Promise<T[]> {
  const out: T[] = []
  for (const n of judges.keys()) out.push(await look(n))
  const doubt = out.flatMap((found, n) => (!found.blockers.length ? [] : [{ n, nodes: distinct([...judges[n]!, ...found.candidates]), split: found.blockers.some((b) => b.code === 'dispute') }]))
  const both = doubt.filter((d) => !d.split).flatMap((d) => d.nodes), open = both.length ? await unjudged(ctx, distinct(both), envId) : new Map() as Unjudged, held = await heldBack(ctx, distinct(doubt.flatMap((d) => d.nodes)))
  for (const { n, nodes, split } of doubt) {
    const unseen: Unjudged = new Map(nodes.flatMap((x) => { const left = held.get(nodeRef(x)) ?? (split ? undefined : open.get(nodeRef(x))); return left ? [[nodeRef(x), left] as const] : [] }))
    if (!unseen.size) continue
    const again = out[n] = await look(n, unseen)
    // Something was found, and only against parts they have yet to judge. Leaving that unsaid must not let it through.
    if (!again.blockers.length) for (const [ref, left] of unseen) { const [status, code, text] = blind(left); again.blockers.push({ status, code, text: `${ref}：${text}` }) }
  }
  return out
}
export const unspoiled = async <T extends { blockers: Blocker[]; candidates: Node[] }>(ctx: Ctx, judges: Node[], envId: string | null, look: (unseen?: Unjudged) => Promise<T>): Promise<T> => (await unspoiledAll(ctx, [judges], envId, (_, unseen) => look(unseen)))[0]!

const capNode = (cap: Row): Node => ({ type: 'capability', id: cap['capability_id'], revision: cap['revision'] })
export const evaluate = async (ctx: Ctx, cap: Row, { envId = null, ...at }: At): Promise<Evaluation> => (await evaluateAll(ctx, [{ cap, at }], envId))[0]!
/** Each by itself, in one environment. What has to be read for them is read together, so the number of questions does not grow with the number of versions. */
async function evaluateAll(ctx: Ctx, asked: { cap: Row; at: Target }[], envId: string | null): Promise<Evaluation[]> {
  if (!asked.length) return []
  const at = asked.map((a) => ({ ...a.at, accepting: a.at.accepting ?? a.cap['status'] === 'candidate', self: capNode(a.cap) })), all = await readAll(ctx, at, envId), here = await readEnvironment(ctx, all, at, envId)
  return unspoiledAll(ctx, at.map((a) => (a.delivery ? [a.self, a.delivery] : [a.self])), envId, (n, unseen) => weighed(ctx, asked[n]!.cap, all, here, unseen ? { ...at[n]!, unseen } : at[n]!))
}
/** What else decides about capability versions: the environment, what was found there about them and everything they need, and their success records. */
async function readEnvironment(ctx: Ctx, all: Known, asked: Asked[], envId: string | null) {
  const { tx } = ctx, selves = distinct(asked.map((a) => a.self)), caps = envId ? all.links.reach(distinct(asked.flatMap((a) => (a.delivery ? [a.self, a.delivery] : [a.self])))).filter((n) => n.type === 'capability') : []
  const env = envId ? (await tx.rows('SELECT * FROM environments WHERE org_id=app_org() AND env_id=$1', [envId]))[0] : undefined
  const states = envId ? await tx.rows(`SELECT n.*, s.state, s.updated_at, s.task_scope FROM ${NODES} JOIN adaptation_state s ON s.org_id=app_org() AND s.capability_id=n.i AND s.capability_revision=n.r
     WHERE s.env_id=$4 AND s.state<>'untested' ORDER BY n.i, n.r, s.updated_at DESC, s.state='quarantined' DESC`, [...nodeParams(caps), envId]) : []
  const failed = envId ? await tx.rows(`SELECT DISTINCT x.method, x.form FROM eval_runs r JOIN eval_plans p USING (org_id, plan_id) CROSS JOIN LATERAL (SELECT CASE WHEN r.arm='M2' THEN p.doc->>'capability_ref' END AS method, p.doc->'deliveries'->>r.arm AS form) x
     WHERE r.org_id=app_org() AND r.env_id=$1 AND r.hard_failure AND r.contaminated IS NULL AND (x.method=ANY($2) OR x.form=ANY($3))`,
    [envId, selves.map((n) => formatRef(n.id, n.revision)), asked.flatMap(({ delivery: d }) => (d ? [formatRef(d.id, d.revision)] : []))]) : []
  const successes = await tx.rows(`SELECT n.*, v.applicability AS a, v.provenance='recorded' AND v.status IN ('candidate','verified') AS counts FROM ${NODES} JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.dst_type='asset' AND l.relation='validated_by'
      JOIN asset_versions v ON v.org_id=l.org_id AND v.asset_id=l.dst_id AND v.revision=l.dst_rev`, nodeParams(selves))
  return { env, envId, states: new PerNode(states, rowNode), failedMethods: new Set(failed.map((f) => f['method'])), failedForms: new Set(failed.map((f) => f['form'])), successes: new PerNode(successes, rowNode) }
}
/** What was found about these versions in the environment, the newest for each. '*' covers every task: approving one task again overrides an older general quarantine. */
function latestStates(here: Awaited<ReturnType<typeof readEnvironment>>, nodes: Node[], taskScope: string | null): Row[] {
  const seen = new Set<string>()
  return here.states.of(nodes).filter((s) => { const ref = nodeRef(rowNode(s)); if (seen.has(ref) || taskScope !== null && ![taskScope, '*'].includes(s['task_scope'])) return false; seen.add(ref); return true })
}
function weighed(ctx: Ctx, cap: Row, all: Known, here: Awaited<ReturnType<typeof readEnvironment>>, at: Target): Evaluation {
  const { taskScope = null, delivery = null, promoting = false, accepting = false, revalidateAt, unseen } = at, { now } = ctx, { envId } = here, self = capNode(cap)
  // 1. Everything that would stop any version.
  const { block, passes: passing, gone, ...found } = inspected(all, self, { delivery, promoting, accepting, ...(unseen ? { unseen } : {}) }), { nodes } = found
  // Approved now, these still could not be used: the current recommendation must not give way to them yet.
  for (const n of found.candidates) if (all.parts.get(nodeRef(n))?.['not_yet']) block('unavailable', 'not_usable_yet', `必要资料 ${formatRef(n.id, n.revision)} 不可用。`)
  if (['suspended', 'retired', 'draft'].includes(cap['status'])) block('unavailable', `status_${cap['status']}`, '这个版本已停用、已退役，或尚未提交。')
  if ([cap['revalidate_at'], revalidateAt].some((d) => d && d <= now)) block('unverified', 'revalidation_due', '已到复验日期。')

  // 2. Known environment, and nothing in it quarantined.
  if (!envKnown(here.env)) block('unverified', 'env_unknown', '环境信息不完整，不能沿用其他环境的结论。')
  const held = latestStates(here, nodes, taskScope)

  // 3. Independent human evidence for this exact combination, and nothing failed or quarantined in it.
  if (here.failedMethods.has(formatRef(self.id, self.revision)) || delivery && here.failedForms.has(formatRef(delivery.id, delivery.revision))) block('failed', 'hard_failure', HARD_FAILURE)
  const passes = passing((o) => !!envId && o.env_id === envId)
  const open = unseen?.get(nodeRef(delivery ?? self))
  if (open) block(...blind(open))
  else if (!passes.length) block('unverified', 'no_independent_pass', '这个环境里还没有独立真人复验通过。')
  else if (!passes.some((o) => o.holdout)) block('unverified', 'no_holdout', '独立复验还没有覆盖保留样本。')
  if (accepting && needsSecond(passes, gone)) block(...SECOND)
  for (const h of held) {
    if (h['state'] === 'verified') continue
    const lifted = promoting && nodeRef(rowNode(h)) === nodeRef(self) && passes.some((o) => o.holdout && o.created_at > h['updated_at'])
    if (lifted || (!promoting && h['state'] !== 'quarantined')) continue       // retest and retire advice does not move a pointer
    block(h['state'] === 'quarantined' ? 'quarantined' : 'unverified', `adaptation_${h['state']}`, h['state'] === 'quarantined' ? '该组合已隔离，重新独立复验通过后才能恢复。' : '该组合需要先重新复验。')
  }

  const { covered, needsReview } = coverage(cap['applicability'], nodes.flatMap((n) => { const p = all.parts.get(nodeRef(n)); return p ? [p['applicability']] : [] }), here.successes.of([self]) as unknown as { a: any; counts: boolean }[])
  if (taskScope && !covered.task_kinds.includes(taskScope.toLowerCase())) block('unverified', 'task_not_covered', '这个版本没有登记适用于该任务。')
  return { ...found, passes, covered, needsReview }
}

export type Stopped = 'suspended' | 'retired' | 'quarantined' | 'failed' | 'unavailable'
/** What a person is told about a version that nobody should go on working with, wherever they meet it. */
export const SAID: Record<Stopped, string> = { suspended: '这个版本已停用，请先不要继续使用。', retired: '这个版本已退役，请先查看有没有新版本。', quarantined: '这个版本已隔离，请先不要继续使用。', failed: '这个版本没有通过复验，请先不要继续使用。', unavailable: '这个版本现在不能使用，请先联系维护人。' }
/** Why each of these versions, assets or capabilities, cannot be used now, by nodeRef; the others are left out. A disagreement between reviewers is no reason: work under way goes on, and only new work is not sent there. */
export async function stoppedAll(ctx: Ctx, nodes: Node[], envId: string | null): Promise<Map<string, Stopped>> {
  const out = new Map<string, Stopped>(), assets = distinct(nodes.filter((n) => n.type === 'asset')), caps = distinct(nodes.filter((n) => n.type === 'capability'))
  const rows = async (of: Node[], type: 'asset' | 'capability'): Promise<{ n: Node; v: Row }[]> => (of.length ? await ctx.tx.rows(`SELECT n.t, n.i, n.r, ${type === 'asset' ? 'v.status' : 'v.*'} FROM ${NODES} JOIN ${type}_versions v ON v.org_id=app_org() AND v.${type}_id=n.i AND v.revision=n.r`, nodeParams(of)) : [])
    .map((v) => ({ n: rowNode(v), v })).filter(({ n, v }) => { const ended = v['status'] === 'suspended' || v['status'] === 'retired'; if (ended) out.set(nodeRef(n), v['status']); return !ended })
  const say = (n: Node, blockers: Blocker[]) => { const s = (['quarantined', 'failed', 'unavailable'] as const).find((x) => blockers.some((b) => b.status === x)); if (s) out.set(nodeRef(n), s) }
  const goingAssets = await rows(assets, 'asset'), goingCaps = await rows(caps, 'capability')
  if (goingAssets.length) { const all = await readAll(ctx, goingAssets.map(({ n }) => ({ self: n })), envId); for (const { n } of goingAssets) say(n, inspected(all, n, {}).blockers) }
  for (const [at, e] of (await evaluateAll(ctx, goingCaps.map(({ v }) => ({ cap: v, at: {} })), envId)).entries()) say(goingCaps[at]!.n, e.blockers)
  return out
}

export interface CapabilityState { recommendable: boolean; status: Status; reasons: Reason[] }
export interface DetailedState extends CapabilityState { evaluation: Evaluation; delivery: Node | null; revalidateAt: Date | null }

/** A version already loaded as visible to this person, and the task it is asked about, if any. */
interface Wanted { cap: Row; taskScope?: string | null | undefined }
/** In one environment, or in none, in the order asked. The number of questions does not grow with the number of versions or tasks. */
export async function statesOf(ctx: Ctx, wanted: Wanted[], envId: string | null = null): Promise<DetailedState[]> {
  if (!wanted.length) return []
  // The recommendation each is judged by: for the task asked about, or else for any, one that holds before one that is suspended. With it, for a suspended one, what was found out there.
  const defaults = new Map((envId ? await ctx.tx.rows(`SELECT DISTINCT ON (n.n) n.n, d.*, s.state FROM unnest($1::text[],$2::int[],$3::text[]) WITH ORDINALITY AS n(i,r,task,n) JOIN defaults d ON d.org_id=app_org() AND d.capability_id=n.i AND d.capability_revision=n.r AND (n.task IS NULL OR d.task_scope=n.task)
      LEFT JOIN adaptation_state s ON s.org_id=d.org_id AND s.capability_id=d.capability_id AND s.capability_revision=d.capability_revision AND s.env_id=d.env_id AND s.task_scope=d.task_scope
     WHERE d.env_id=$4 ORDER BY n.n, d.status, d.task_scope`, [wanted.map((w) => w.cap['capability_id']), wanted.map((w) => w.cap['revision']), wanted.map((w) => w.taskScope ?? null), envId]) : []).map((d) => [d['n'] - 1, d]))
  const deliveryOf = (d: Row | undefined): Node | null => (d?.['delivery_variant_id'] ? { type: 'delivery', id: d['delivery_variant_id'], revision: d['delivery_revision'] } : null)
  const evaluations = await evaluateAll(ctx, wanted.map(({ cap, taskScope }, n) => { const d = defaults.get(n); return { cap, at: { taskScope: taskScope ?? d?.['task_scope'], delivery: deliveryOf(d), revalidateAt: d?.['revalidate_at'] } } }), envId)
  return wanted.map(({ cap }, n): DetailedState => {
    const evaluation = evaluations[n]!, d = defaults.get(n), { blockers } = evaluation, worst = SEVERITY.find((s) => blockers.some((b) => b.status === s))
    const reasons: Reason[] = blockers.map(({ code, text }) => ({ code, text }))
    let status: Status
    if (d?.['status'] === 'suspended') {
      status = worst === 'unavailable' ? worst : d['state'] === 'retired' || d['state'] === 'quarantined' ? d['state'] : 'suspended'
      reasons.unshift({ code: 'default_suspended', text: '这项推荐已暂停或停用。' })
    } else if (worst) status = worst
    else if (d) status = 'recommended'
    else { status = cap['status'] === 'verified' ? 'verified' : 'ready'; reasons.push({ code: 'not_default', text: '维护人没有把这个版本设为推荐。' }) }
    return { recommendable: status === 'recommended', status, reasons: isKeeper(ctx) ? reasons : [], evaluation, delivery: deliveryOf(d), revalidateAt: d?.['revalidate_at'] ?? cap['revalidate_at'] ?? null }
  })
}

/**
 * For other modules, in the order asked. Missing and hidden versions are simply not recommendable. Leave envId out when it
 * is not known: the answer is then 'unverified', because results never carry over between environments.
 */
export async function capabilityStates(ctx: Ctx, asked: { id: string; revision: number; taskScope?: string | null | undefined }[], envId: string | null = null): Promise<CapabilityState[]> {
  const seen = await capabilityVersions(ctx, asked), rows = asked.map((n) => seen.get(nodeRef({ type: 'capability', id: n.id, revision: n.revision }))), wanted = asked.flatMap(({ taskScope }, n) => (rows[n] ? [{ cap: rows[n], taskScope }] : []))
  const states = (await statesOf(ctx, wanted, envId)).values()
  return rows.map((cap) => { if (!cap) return { recommendable: false, status: 'unavailable', reasons: [] }; const { recommendable, status, reasons } = states.next().value!; return { recommendable, status, reasons } })
}
export const capabilityState = async (ctx: Ctx, id: string, revision: number, { taskScope, envId }: { taskScope?: string | null; envId?: string | null } = {}): Promise<CapabilityState> => (await capabilityStates(ctx, [{ id, revision, taskScope }], envId))[0]!
