/** What one person may see of a capability, and why it is or is not recommended to them. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, parseRef } from '#core/util.ts'
import { accessParams, authorHidden, isKeeper, outdated, type Node } from '#domain/access.ts'
import { readCursor, writeCursor } from '#domain/assets/common.ts'
import { termsOf } from '#domain/assets/find.ts'
import { languageCovers } from '#domain/assets/language-tags.ts'
import { plain } from '#domain/lookup.ts'
import { capabilityVersion, nodeParams, NODES, onlyVisible, OPEN, yetToJudge } from './graph.ts'
import { opinionsFor, requireEnv } from './reviews.ts'
import { LABEL, statesOf, type Applicability, type DetailedState, type Status } from './state.ts'

export interface CapabilityQuery { capability_id?: string; revision?: number; task_kind?: string; language?: string; market?: string; env_id?: string; query?: string; cursor?: string; limit?: number }

/** Recommended in this environment, then fewest conditions outside what was proven, then newest approval, then id. Every page is worked out again, so a cursor carries a place and never a permission. */
export async function findCapabilities(ctx: Ctx, { cursor, limit = 20, ...q }: CapabilityQuery) {
  const after = readCursor(ctx, ['get_capability', q], cursor, 4) as Rank | null
  if (q.revision && !q.capability_id) return fail('INVALID', '指定版本时要同时写明能力编号。')
  await requireEnv(ctx, q.env_id)
  if (q.capability_id) {
    const v = q.revision ? await capabilityVersion(ctx, q.capability_id, q.revision) : (await currentVersions(ctx, [q.capability_id], q)).get(q.capability_id)
    if (!v) return notFound()
    return { items: [await inFull(ctx, v, q)] }
  }
  const terms = termsOf(q.query ?? '')
  if (q.query !== undefined && !terms.length) return { items: [] }
  // What orders them is worked out for all that match, before anything is cut off; what only the reader sees, for this page.
  const matching = [...(await currentVersions(ctx, null, q))].filter(([id, v]) => {
    const kinds: string[] = v['applicability']?.task_kinds ?? []
    if (q.task_kind && !kinds.map((t) => t.toLowerCase()).includes(q.task_kind.toLowerCase())) return false
    const words = [id, v['title'], v['scope'], ...kinds].join(' ').toLowerCase()
    return !terms.length || terms.some((t) => words.includes(t))
  }).map(([, v]) => v)
  const states = await statesOf(ctx, matching.map((cap) => ({ cap, taskScope: q.task_kind?.toLowerCase() })), q.env_id), found = matching.map((v, n) => { const x = judge(v, states[n]!, q); return { x, rank: [x.recommended ? 0 : 1, x.outside.length, -(v['verified_at']?.getTime() ?? 0), v['capability_id']] as Rank } })
  const rest = found.sort((a, b) => order(a.rank, b.rank)).filter((x) => !after || order(x.rank, after) > 0), page = rest.slice(0, limit)
  return { items: await cards(ctx, page.map(({ x }) => x), q), ...(rest.length > limit ? { next_cursor: writeCursor(ctx, ['get_capability', q], page.at(-1)!.rank) } : {}) }
}
type Rank = [recommended: number, outside: number, verified: number, id: string]
const order = (a: Rank, b: Rank): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] < b[3] ? -1 : a[3] > b[3] ? 1 : 0)

/** Of each capability, or of these, in the order of their ids: the version the default points at, suspended or not; otherwise the newest one this person may see. A default that they may not see hides the capability: an older version is never put in its place. */
async function currentVersions(ctx: Ctx, ids: string[] | null, q: CapabilityQuery): Promise<Map<string, Row>> {
  // Without a default: down to the newest version open to them, and above it those that they may have been asked to review: only what needs an asset they hold a review grant
  // for can be, so nothing is read of the others. What onlyVisible() says decides.
  const rows = await onlyVisible(ctx, await ctx.tx.rows(`WITH RECURSIVE asked(t,i,r) AS (SELECT 'asset', v.asset_id, v.revision FROM grants g JOIN asset_versions v ON v.org_id=g.org_id AND v.asset_id=g.asset_id AND (g.revision IS NULL OR g.revision=v.revision)
        WHERE NOT $4 AND g.org_id=app_org() AND g.user_id=$5 AND g.status='active' AND 'review'=ANY(g.actions)
      UNION SELECT l.src_type, l.src_id, l.src_rev FROM asked a JOIN links l ON l.org_id=app_org() AND l.dst_type=a.t AND l.dst_id=a.i AND l.dst_rev=a.r AND l.requirement='required'),
    pointed AS (SELECT DISTINCT ON (d.capability_id) d.capability_id, d.capability_revision FROM defaults d WHERE d.org_id=app_org() AND ($1::text[] IS NULL OR d.capability_id=ANY($1)) AND ($2::text IS NULL OR d.env_id=$2) AND ($3::text IS NULL OR folded(d.task_scope)=folded($3))
      ORDER BY d.capability_id, d.status, d.updated_at DESC, d.env_id, d.task_scope)
    SELECT v.* FROM capabilities c LEFT JOIN pointed p USING (capability_id)
      LEFT JOIN LATERAL (SELECT v.revision FROM capability_versions v WHERE p.capability_id IS NULL AND v.org_id=c.org_id AND v.capability_id=c.capability_id AND ${OPEN('$4', '$5')} ORDER BY v.revision DESC LIMIT 1) o ON true
      JOIN capability_versions v ON v.org_id=c.org_id AND v.capability_id=c.capability_id AND CASE WHEN p.capability_id IS NULL THEN v.revision>=coalesce(o.revision,0) ELSE v.revision=p.capability_revision END
    WHERE c.org_id=app_org() AND ($1::text[] IS NULL OR c.capability_id=ANY($1)) AND (${OPEN('$4', '$5')} OR (v.capability_id,v.revision) IN (SELECT i,r FROM asked WHERE t='capability')) ORDER BY c.capability_id, v.revision DESC`, [ids, q.env_id ?? null, q.task_kind ?? null, isKeeper(ctx), ctx.user.id])), out = new Map<string, Row>()
  for (const v of rows) if (!out.has(v['capability_id'])) out.set(v['capability_id'], v)
  return out
}

/** Whether a version is recommended for what was asked, and what else is. */
interface Judged { v: Row; s: DetailedState; outside: string[]; recommended: boolean; usable: boolean }
function judge(v: Row, s: DetailedState, q: CapabilityQuery): Judged {
  const { closure, covered } = s.evaluation, outside = ([['task_kinds', q.task_kind], ['languages', q.language], ['markets', q.market]] as [keyof Applicability, string | undefined][])
    .filter(([d, want]) => want && !covered[d].some((x) => x === want.toLowerCase() || x !== '*' && (d === 'languages' ? languageCovers(x, want) : plain(x) === plain(want)))).map(([d]) => d)
  // Approval may still be pending for those allowed to look; anything else missing hides every detail.
  return { v, s, outside, recommended: s.recommendable && !outside.length, usable: closure.blocked.every((b) => b.reason === 'status_candidate') }
}
async function cards(ctx: Ctx, page: Judged[], q: CapabilityQuery) {
  const basis = (x: Judged): string[] => (x.usable ? x.s.evaluation.closure.assets.map((n) => formatRef(n.id, n.revision)) : []), all = await outdated(ctx, [...new Set(page.flatMap(basis))].map((ref) => parseRef(ref)!))
  return page.map((x) => { const refs = new Set(basis(x)); return card(ctx, x, q, all.filter((n) => refs.has(n.ref))) })
}
function card(ctx: Ctx, { v, s, outside, recommended, usable }: Judged, q: CapabilityQuery, newer: { ref: string; newer: string }[]) {
  const id = v['capability_id'] as string, rev = v['revision'] as number, { covered, needsReview } = s.evaluation, status: Status = !usable ? 'unavailable' : s.status
  return {
    ref: formatRef(id, rev), capability_id: id, revision: rev, title: v['title'], scope: v['scope'], version_status: v['status'], available: usable,
    conditions: { applies_to: covered, needs_review: needsReview },
    recommendation: { recommended, status, label: outside.length && s.recommendable ? '不在已验证范围内' : LABEL[status], outside, why: explain(status, covered, outside, !!q.env_id), ...(isKeeper(ctx) ? { reasons: s.reasons } : {}) }, revalidate_at: s.revalidateAt,
    ...(recommended && s.delivery ? { delivery: formatRef(s.delivery.id, s.delivery.revision) } : {}),
    ...(newer.length ? { newer_basis: { versions: newer, notice: '依据已有新版本，待复核。' } } : {}),
  }
}
async function inFull(ctx: Ctx, v: Row, q: CapabilityQuery) {
  const id = v['capability_id'] as string, rev = v['revision'] as number, self: Node = { type: 'capability', id, revision: rev }
  const x = judge(v, (await statesOf(ctx, [{ cap: v, taskScope: q.task_kind?.toLowerCase() }], q.env_id))[0]!, q), { usable } = x, { closure, nodes } = x.s.evaluation, [base] = await cards(ctx, [x], q)
  const blind = v['status'] === 'candidate' && !!await yetToJudge(ctx, self, nodes)
  return {
    ...base!,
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
  const card = `v.asset_id, v.revision, v.kind, v.title, v.author_alias, v.rights, v.status, v.verified_at, v.first_use_at, v.proven_at, v.confirmed_by, v.revalidate_at, v.provenance, ${authorHidden('$4')} AS author_hidden,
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
    evidence_level: r['provenance'] === 'unverified' ? '待核实' : r['status'] === 'verified' ? (r['proven_at'] ? '同事用过，已验证' : r['confirmed_by'] ? '由负责人确认' : r['first_use_at'] ? '新方法，还没有验证' : '已复验') : '待复验' })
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
    const { status } = (await statesOf(ctx, [{ cap: v, taskScope: q.task_kind?.toLowerCase() }], e['env_id']))[0]!
    out.push({ env_id: e['env_id'], provider: e['provider'], model: e['model'], model_revision: e['model_revision'], client: e['client'], confidence: e['confidence'], status, label: LABEL[status] })
  }
  return out
}

async function visibleVersions(ctx: Ctx, id: string) {
  const rows = await ctx.tx.rows('SELECT * FROM capability_versions WHERE org_id=app_org() AND capability_id=$1 ORDER BY revision DESC LIMIT 20', [id])
  return (await onlyVisible(ctx, rows)).map((v) => ({ ref: formatRef(id, v['revision']), status: v['status'] }))
}
