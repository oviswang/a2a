/**
 * The one place that decides whether a capability version may be recommended or made the default.
 * Computed live on every call: rights, reviews and issues take effect without waiting for a job.
 */
import type { Ctx } from '#core/types.ts'
import type { Reads, Row, Tx } from '#core/db.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, isKeeper, lacking, requiredClosure, type Node } from '#domain/access.ts'
import { NODES, authorsOf, nodeParams, nodeRef, requiredNodes, unjudged, visibleVersion, type Unjudged } from './graph.ts'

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

const HARD_FAILURE = '有否决项未通过，不能用其他分数抵消。请提交新版本。'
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
  if ([...lost].some((ref) => !accepting || ref !== nodeRef(delivery ?? self))) block('unverified', 'review_void', '原有的独立复验不再算数：所用的样本已泄露，或判断标准不合格、已停用。需要重新独立复验。')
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
  const notices = [...(veto && !veto['qualified'] ? ['作者本人报告过否决项未通过。这不会自动阻止使用，请先核对。'] : []), ...names(against).map((r) => `关联了反例 ${r}。`)]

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
  if (['suspended', 'retired', 'draft'].includes(cap['status'])) block('unavailable', `status_${cap['status']}`, '这个版本已停用或尚未提交。')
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
