/** What one person may see of a capability, and why it is or is not recommended to them. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, authorHidden, isKeeper, outdated, type Node } from '#domain/access.ts'
import { readCursor, writeCursor } from '#domain/assets/common.ts'
import { termsOf } from '#domain/assets/find.ts'
import { capabilityVersion, nodeParams, NODES, visibleVersion, yetToJudge } from './graph.ts'
import { opinionsFor, requireEnv } from './reviews.ts'
import { LABEL, stateOf, type Applicability, type Status } from './state.ts'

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
