/** What counts as a task done by someone else, and what a contributor may learn about it. */
import type { Env } from '#core/types.ts'
import type { Row, Tx } from '#core/db.ts'
import { deliveryStates, queue } from './events.ts'
import { methodString } from './refs.ts'

/** Every registered opportunity with its single result, if any, and what the business system finally said. */
export async function opportunityRows(tx: Tx, now: Date, filter: { experiment?: string | undefined; withUseOnly?: boolean } = {}): Promise<Row[]> {
  return tx.rows(`WITH ${deliveryStates('$1')}
    SELECT o.*, e.synthetic, r.outcome, r.author_help, r.on_time, r.reviewer_id, r.method_used, r.use_id, r.hard_failure, r.minutes, r.review_minutes, r.maintenance_minutes, r.rework_minutes, r.confirmation_minutes, r.evaluation_minutes, r.issue_types_seen, r.completed_at, r.blind, r.cost_minor, r.currency, r.recorded_at,
      u.ref_type, u.ref_id, u.ref_rev, u.trial, u.env_id AS used_env, u.project, u.delivery_id, u.delivery_revision,
      l.use_id IS NOT NULL AS linked, CASE WHEN l.use_id IS NOT NULL THEN s.status END AS receipt, s.accepted_at, coalesce(av.verified_at, cv.verified_at) AS approved_at
    FROM opportunities o JOIN experiments e USING (org_id,experiment_id)
    LEFT JOIN opportunity_results r USING (org_id,experiment_id,opportunity_id)
    LEFT JOIN uses u ON u.org_id=o.org_id AND u.use_id=r.use_id
    LEFT JOIN asset_versions av ON av.org_id=o.org_id AND u.ref_type='asset' AND av.asset_id=u.ref_id AND av.revision=u.ref_rev
    LEFT JOIN capability_versions cv ON cv.org_id=o.org_id AND u.ref_type='capability' AND cv.capability_id=u.ref_id AND cv.revision=u.ref_rev
    LEFT JOIN LATERAL (SELECT use_id FROM use_delivery_links x WHERE x.org_id=o.org_id AND x.use_id=r.use_id LIMIT 1) l ON true
    LEFT JOIN state s ON s.project=u.project AND s.delivery_id=u.delivery_id AND s.revision=u.delivery_revision
    WHERE o.org_id=app_org() AND ($2::text IS NULL OR o.experiment_id=$2) AND (NOT $3 OR r.use_id IS NOT NULL)
    ORDER BY o.experiment_id, o.opportunity_id`, [now, filter.experiment ?? null, filter.withUseOnly ?? false])
}

export const selfUse = (r: Row): boolean => r['author_id'] !== null && r['author_id'] === r['user_id']
/** Done alone, in time, checked by a third person, and not later taken back by the business system. */
export const delivered = (r: Row): boolean => r['outcome'] === 'passed' && !r['author_help'] && r['on_time'] && !r['hard_failure'] && !selfUse(r)
  && r['reviewer_id'] !== null && r['reviewer_id'] !== r['user_id'] && r['reviewer_id'] !== r['author_id'] && (!r['linked'] || r['receipt'] === 'accepted')
/** A trial of a version that is still not approved. Approval settles it, because it is that same unchangeable version. */
export const waiting = (r: Row): boolean => r['trial'] && r['approved_at'] === null
/** The same, with exactly the version fixed in advance. Trying out a version is not reuse until it has been approved. */
export const reused = (r: Row): boolean => delivered(r) && !waiting(r) && r['method_ref'] !== null && r['method_used'] === r['method_ref']
/** The strictest reading: also a reported use linked to a receipt that is accepted now. */
export const proven = (r: Row): boolean => reused(r) && r['linked'] && r['receipt'] === 'accepted'
/** When the last piece of that proof arrived. */
export const provenAt = (r: Row): Date => new Date(Math.max(r['recorded_at'].getTime(), r['accepted_at'].getTime(), r['trial'] ? r['approved_at'].getTime() : 0))

const month = (d: Date): string => d.toISOString().slice(0, 7)
export const monthStart = (m: string): Date => new Date(`${m}-01T00:00:00Z`)
export const nextMonth = (m: string): string => { const d = monthStart(m); return month(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) }
export const lastClosedMonth = (now: Date): string => month(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)))
export const isClosed = (m: string, now: Date): boolean => monthStart(nextMonth(m)) <= now

/** Publication happens once, after the calendar month (UTC) is over. */
export const schedulePublication = (tx: Tx, org: string, now: Date): Promise<number> =>
  queue(tx, org, 'contributions.publish', month(now), { month: month(now) }, monthStart(nextMonth(month(now))))

/** `deliveries` keeps who reused each piece, because differences between two versions are judged by people. */
export interface Tally { asset_id: string; revision: number; author_id: string; reusers: Set<string>; deliveries: Map<string, Set<string>> }
/** Proven, non-synthetic reuse completed in one month, per asset version. A capability credits the versions it requires. */
export async function tally(tx: Tx, m: string, now: Date): Promise<Map<string, Tally>> {
  const from = monthStart(m), to = monthStart(nextMonth(m)), out = new Map<string, Tally>()
  const rows = (await opportunityRows(tx, now, { withUseOnly: true })).filter((r) => !r['synthetic'] && proven(r) && provenAt(r) >= from && provenAt(r) < to)
  if (!rows.length) return out
  const parts = await tx.rows(`SELECT 'asset:'||asset_id||'@'||revision AS used, asset_id, revision, author_id FROM asset_versions WHERE org_id=app_org()
    UNION SELECT 'capability:'||l.src_id||'@'||l.src_rev, v.asset_id, v.revision, v.author_id FROM links l JOIN asset_versions v ON v.org_id=l.org_id AND v.asset_id=l.dst_id AND v.revision=l.dst_rev
      WHERE l.org_id=app_org() AND l.src_type='capability' AND l.dst_type='asset' AND l.requirement='required'`)
  for (const r of rows) for (const p of parts) {
    if (p['used'] !== methodString(r['ref_type'], r['ref_id'], r['ref_rev']) || p['author_id'] === r['user_id'] || p['author_id'] === r['reviewer_id']) continue
    const key = `${p['asset_id']}@${p['revision']}`
    const t = out.get(key) ?? { asset_id: p['asset_id'], revision: p['revision'], author_id: p['author_id'], reusers: new Set<string>(), deliveries: new Map<string, Set<string>>() }
    const piece = `${r['project']}\n${r['delivery_id']}`
    t.reusers.add(r['user_id']); t.deliveries.set(piece, (t.deliveries.get(piece) ?? new Set()).add(r['user_id'])); out.set(key, t)
  }
  return out
}

/**
 * Whether these counts can be shown side by side. Adding and subtracting them can isolate every group
 * of pieces that lies inside the same ones of these versions and outside the others, so each such
 * group must come from enough different people by itself.
 */
export function separable(shown: Pick<Tally, 'deliveries'>[], floor: number): boolean {
  const groups = new Map<string, Set<string>>()
  for (const t of shown) for (const [piece, people] of t.deliveries) {
    const key = shown.map((o) => (o.deliveries.has(piece) ? 1 : 0)).join('')
    groups.set(key, new Set([...groups.get(key) ?? [], ...people]))
  }
  return [...groups.values()].every((people) => people.size >= floor)
}

/**
 * Freezes one closed month. A number is stored for disclosure only when enough different people
 * reused the version, at least one other member did not, so it never says "everyone", and it gives
 * nothing away next to the author's numbers already chosen. The order is fixed by reference, so which
 * ones are left out says nothing about the counts.
 */
export async function publish(tx: Tx, env: Env, org: string, m: string, now: Date): Promise<void> {
  if (!isClosed(m, now)) throw Object.assign(new Error('month not over'), { code: 'TOO_EARLY' })
  await tx.lock(`publish:${org}`)
  // Approval of a version tried out this month may come in a later one, so that month has to be counted too.
  const next = nextMonth(m)
  if ((await opportunityRows(tx, now, { withUseOnly: true })).some((r) => delivered(r) && (waiting(r) || r['trial'] && r['approved_at'] >= monthStart(next)))) await queue(tx, org, 'contributions.publish', next, { month: next }, monthStart(nextMonth(next)))
  if (await tx.one('SELECT 1 FROM contribution_snapshots WHERE org_id=app_org() AND window_start=$1 LIMIT 1', [`${m}-01`])) return
  const active = (await tx.rows(`SELECT user_id FROM memberships WHERE org_id=app_org() AND status='active'`)).map((r) => r['user_id'])
  const floor = Math.max(2, env.disclosureFloor), shown = new Map<string, Tally[]>()
  for (const [, t] of [...await tally(tx, m, now)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const others = active.filter((u) => u !== t.author_id).length, beside = [...shown.get(t.author_id) ?? [], t]
    const count = t.reusers.size >= floor && t.reusers.size < others && separable(beside, floor) ? t.deliveries.size : null
    if (count !== null) shown.set(t.author_id, beside)
    await tx.run('INSERT INTO contribution_snapshots(org_id,asset_id,revision,window_start,distinct_reusers,disclosed_count,computed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [org, t.asset_id, t.revision, `${m}-01`, t.reusers.size, count, now])
    if (count !== null) await tx.run(`INSERT INTO contribution_notices(org_id,user_id,asset_id,revision,window_start,created_at)
      SELECT m.org_id, m.user_id, $2, $3, $4, $5 FROM memberships m JOIN contribution_preferences p USING (org_id,user_id) JOIN orgs o ON o.id=m.org_id
      WHERE m.org_id=app_org() AND m.user_id=$1 AND m.status='active' AND p.notices AND o.background_notices ON CONFLICT DO NOTHING`, [t.author_id, t.asset_id, t.revision, `${m}-01`, now])
  }
}
