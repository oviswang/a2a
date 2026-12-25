/**
 * The one place that decides whether a capability version may be recommended or made the default.
 * Computed live on every call: rights, reviews and issues take effect without waiting for a job.
 */
import type { Ctx } from '#core/types.ts'
import type { Row, Tx } from '#core/db.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, isKeeper, lacking, requiredClosure, type Node } from '#domain/access.ts'
import { NODES, authorsOf, nodeParams, nodeRef, requiredNodes, visibleVersion } from './graph.ts'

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

export interface Opinion { review_id: string; reviewer_id: string; verdict: string; holdout: boolean; env_id: string | null; created_at: Date }
export interface Group { target: Node; sample: string; opinions: Opinion[]; ruling: 'pass' | 'fail' | null; open: boolean; outcome: 'pass' | 'fail' }

/**
 * Independent human opinions per target and sample. A ruling replaces only the opinions it names;
 * an opinion written later counts again and can reopen the disagreement. Opinions that name no
 * environment speak to all of them. Without envId every environment is grouped on its own, because
 * different results in different environments are not a disagreement.
 */
export async function standing(tx: Tx, nodes: Node[], envId: string | null): Promise<Group[]> {
  const reviews = await tx.rows(
    `SELECT r.* FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r
     WHERE r.independent AND r.reviewer_kind='human' AND r.verdict<>'not_run' AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4) ORDER BY r.created_at, r.review_id`, [...nodeParams(nodes), envId])
  const rulings = await tx.rows(`SELECT a.verdict, a.settles FROM ${NODES} JOIN adjudications a ON a.org_id=app_org() AND a.target_type=n.t AND a.target_id=n.i AND a.target_rev=n.r
     ORDER BY a.created_at DESC, a.adjudication_id`, nodeParams(nodes))
  const groups = new Map<string, Group>()
  for (const r of reviews) {
    const target: Node = { type: r['target_type'], id: r['target_id'], revision: r['target_rev'] }, key = `${nodeRef(target)} ${r['sample_digest']} ${envId ?? r['env_id']}`
    const g: Group = groups.get(key) ?? { target, sample: r['sample_digest'], opinions: [], ruling: null, open: false, outcome: 'pass' }
    g.opinions.push(r as unknown as Opinion); groups.set(key, g)
  }
  for (const g of groups.values()) {
    const mine = rulings.filter((a) => g.opinions.some((o) => a['settles'].includes(o.review_id)))
    const settled = new Set(mine.flatMap((a) => a['settles'] as string[]))
    g.ruling = mine[0]?.['verdict'] ?? null
    const live = new Set([...g.opinions.filter((o) => !settled.has(o.review_id)).map((o) => o.verdict), ...(g.ruling ? [g.ruling] : [])])
    g.open = live.size > 1
    g.outcome = live.has('fail') ? 'fail' : 'pass'
  }
  return [...groups.values()]
}

const VETOES = `FROM ${NODES} JOIN reviews r ON r.org_id=app_org() AND r.target_type=n.t AND r.target_id=n.i AND r.target_rev=n.r
     WHERE r.hard_failure AND r.reviewer_kind IN ('human','program') AND ($4::text IS NULL OR r.env_id IS NULL OR r.env_id=$4)`
/** Which of these, as nodeRef, were vetoed, failed or are disputed, in any environment or in the one given. A pass no longer speaks for them without saying where. */
export async function contested(tx: Tx, nodes: Node[], envId: string | null = null): Promise<Set<string>> {
  const vetoed = await tx.rows(`SELECT n.t AS type, n.i AS id, n.r AS revision ${VETOES} AND r.qualified`, [...nodeParams(nodes), envId])
  return new Set([...(await standing(tx, nodes, envId)).filter((g) => g.open || g.outcome === 'fail').map((g) => nodeRef(g.target)), ...vetoed.map((v) => nodeRef(v as Node))])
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
export interface Target { taskScope?: string | null | undefined; envId?: string | null | undefined; delivery?: Node | null | undefined; promoting?: boolean }

/** What stops any version, whatever it is: rights and freshness of everything required, open or failed reviews, vetoes and critical issues. */
export async function inspect(ctx: Ctx, self: Node, { envId = null, delivery = null, promoting = false }: Target) {
  const { tx, now } = ctx, nodes = await requiredNodes(tx, delivery ? [self, delivery] : [self])
  const blockers: Blocker[] = [], block = (status: Status, code: string, text: string) => { if (!blockers.some((b) => b.code === code && b.text === text)) blockers.push({ status, code, text }) }

  // Rights and freshness of everything required, for this person, right now.
  const closure = await requiredClosure(ctx, self)
  if (delivery) { const d = await requiredClosure(ctx, delivery); closure.blocked.push(...d.blocked); closure.assets.push(...d.assets); closure.available &&= d.available }
  const candidates: Node[] = [], hidden = new Set(closure.blocked.filter((b) => b.reason === 'hidden').map((b) => nodeRef(b.node)))
  if (hidden.size) block('unavailable', 'part_hidden', '有必要资料你无权查看。')      // never which, never how many, never what else is wrong with it
  for (const b of closure.blocked) {
    if (hidden.has(nodeRef(b.node))) continue
    if (b.reason === 'status_candidate') { if (!candidates.some((n) => nodeRef(n) === nodeRef(b.node))) candidates.push(b.node) }
    else block('unavailable', b.reason, `必要资料 ${formatRef(b.node.id, b.node.revision)} 不可用。`)
  }
  if (candidates.length && !promoting) block('unavailable', 'part_not_approved', '必要资料还没有通过复验。')
  // Loaded with this form but not a part of the method: promotion never approves these, so they must be usable already.
  const loaded = (delivery ? await tx.rows(`SELECT c.ref, a.usable FROM delivery_versions d CROSS JOIN LATERAL unnest(d.context_refs) AS c(ref) LEFT JOIN asset_access($1,$2,$3) a ON a.asset_id||'@'||a.revision=c.ref
     WHERE d.org_id=app_org() AND d.delivery_variant_id=$4 AND d.revision=$5`, [...accessParams(ctx), delivery.id, delivery.revision]) : []).filter((l) => !nodes.some((n) => nodeRef(n) === `asset:${l['ref']}`))
  if (loaded.some((l) => !l['usable']) || (await lacking(ctx, loaded.map((l) => parseRef(l['ref'])!))).size) block('unavailable', 'context_unavailable', '一并加载的资料当前不可用。')
  const stale = await tx.rows(`SELECT v.asset_id, v.revision, v.provenance FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
     WHERE v.revalidate_at<=$4 OR v.provenance='unverified'`, [...nodeParams(nodes), now])
  for (const s of stale) if (!hidden.has(`asset:${formatRef(s['asset_id'], s['revision'])}`)) block('unavailable', s['provenance'] === 'unverified' ? 'provenance_unverified' : 'revalidation_due', `必要资料 ${formatRef(s['asset_id'], s['revision'])} 待核实或需要复验。`)
  for (const n of nodes) if (n.type === 'capability' && nodeRef(n) !== nodeRef(self)) {
    const c = await tx.one('SELECT status FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 AND revision=$2', [n.id, n.revision])
    if (c?.['status'] !== 'verified') block('unavailable', 'part_not_approved', '必要的能力版本还没有通过复验。')
  }

  // No veto or open question anywhere in it. A hard failure from someone who could not judge it, such as its author, stops nobody.
  const groups = await standing(tx, nodes, envId), authors = await authorsOf(tx, nodes)
  const changed = (await tx.one(`SELECT max(l.created_at) AS at FROM ${NODES} JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required'`, nodeParams(nodes)))?.['at'] as Date | null
  if (groups.some((g) => g.open)) block('disputed', 'dispute', '独立评审有分歧，需要第三位复核人裁定。')
  if (groups.some((g) => !g.open && g.outcome === 'fail')) block('failed', 'sample_failed', '有样本未通过独立复验。')
  const veto = await tx.one(`SELECT r.qualified ${VETOES} ORDER BY r.qualified DESC LIMIT 1`, [...nodeParams(nodes), envId])
  if (veto?.['qualified']) block('failed', 'hard_failure', HARD_FAILURE)
  // An unconfirmed report stops a promotion, but one member's word does not stop everyone's current method.
  const critical = await tx.one(`SELECT 1 FROM ${NODES} JOIN issues i ON i.org_id=app_org() AND i.target_type=n.t AND i.target_id=n.i AND i.target_rev=n.r
     WHERE i.severity='critical' AND i.status<>'closed' AND ($5 OR i.confirmed_at IS NOT NULL) AND ($4::text IS NULL OR i.env_id IN ('*',$4))`, [...nodeParams(nodes), envId, promoting])
  if (critical) block('quarantined', 'critical_issue', '有关键问题尚未解决。')

  /** Opinions on exactly this target that count now: a pass, from nobody who wrote a part, given after the parts last changed. */
  const passes = (counts: (o: Opinion) => boolean): Opinion[] => groups.filter((g) => g.outcome === 'pass' && !g.open && nodeRef(g.target) === nodeRef(delivery ?? self))
    .flatMap((g) => g.opinions.filter((o) => o.verdict === 'pass' && !authors.has(o.reviewer_id) && (!changed || o.created_at > changed) && counts(o)))
  return { blockers, block, nodes, closure, candidates, passes, notices: veto && !veto['qualified'] ? ['作者本人报告过否决项未通过。这不会自动阻止使用，请先核对。'] : [] }
}

export async function evaluate(ctx: Ctx, cap: Row, { taskScope = null, envId = null, delivery = null, promoting = false }: Target): Promise<Evaluation> {
  const { tx, now } = ctx, self: Node = { type: 'capability', id: cap['capability_id'], revision: cap['revision'] }
  // 1. Everything that would stop any version.
  const { block, passes: passing, ...found } = await inspect(ctx, self, { envId, delivery, promoting }), { nodes } = found
  // Approved now, these still could not be used: the current recommendation must not give way to them yet.
  for (const v of await tx.rows(`SELECT v.asset_id, v.revision FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r
     WHERE v.scope='callable' OR (v.kind='knowledge' AND as_start(v.payload->>'valid_from')>$4)`, [...nodeParams(found.candidates), now])) block('unavailable', 'not_usable_yet', `必要资料 ${formatRef(v['asset_id'], v['revision'])} 不可用。`)
  if (['suspended', 'retired', 'draft'].includes(cap['status'])) block('unavailable', `status_${cap['status']}`, '这个版本已停用或尚未提交。')
  if (cap['revalidate_at'] && cap['revalidate_at'] <= now) block('unverified', 'revalidation_due', '已到复验日期。')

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
  if (!passes.length) block('unverified', 'no_independent_pass', '这个环境里还没有独立真人复验通过。')
  else if (!passes.some((o) => o.holdout)) block('unverified', 'no_holdout', '独立复验还没有覆盖保留样本。')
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

export interface CapabilityState { recommendable: boolean; status: Status; reasons: Reason[] }
export interface DetailedState extends CapabilityState { evaluation: Evaluation; delivery: Node | null }

/** For a version already loaded through capabilityVersion(). */
export async function stateOf(ctx: Ctx, cap: Row, { taskScope = null, envId = null }: { taskScope?: string | null | undefined; envId?: string | null | undefined }): Promise<DetailedState> {
  const d = envId ? await ctx.tx.one(`SELECT * FROM defaults WHERE org_id=app_org() AND capability_id=$1 AND capability_revision=$2 AND env_id=$3 AND ($4::text IS NULL OR task_scope=$4)
     ORDER BY status, task_scope LIMIT 1`, [cap['capability_id'], cap['revision'], envId, taskScope]) : undefined
  const delivery: Node | null = d?.['delivery_variant_id'] ? { type: 'delivery', id: d['delivery_variant_id'], revision: d['delivery_revision'] } : null
  const evaluation = await evaluate(ctx, cap, { taskScope: taskScope ?? d?.['task_scope'], envId, delivery })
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
  return { recommendable: status === 'recommended', status, reasons: isKeeper(ctx) ? reasons : [], evaluation, delivery }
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
