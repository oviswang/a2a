/**
 * Finished work made with a version that was stopped because it was wrong. Each person sees their own recorded uses and says of each what they found; nobody else gets any of it, nor a number.
 * It stands apart from the corrections of reported problems (to_recheck in ops/learning.ts): a use can be about both, and an answer to one never answers the other.
 */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail } from '#core/errors.ts'
import { dayAt, digestOf, formatRef, parseRef } from '#core/util.ts'
import { allOutOfReach } from '../attention.ts'
import type { Node } from '../access.ts'
import { nodeRef } from '../capabilities/graph.ts'
import { aboutStopped, LAST_STOP } from './stop.ts'
import { PAST_WORK, UNTOLD } from './stop-words.ts'

/** Their last word about one use and one reason. `due`: they could not tell, and now is the time to look again. `outdated`: they compared it with a version that was stopped as wrong itself since. */
export interface Looked { result: string; note: string | null; at: Date; look_again?: string; due?: true; outdated?: true; scope_unsure?: true }
export interface Delivery { project: string | null; delivery_id: string; revision: number }
export const deliveryOf = (u: Row): Delivery | null => (u['delivery_id'] ? { project: u['project'], delivery_id: u['delivery_id'], revision: u['delivery_revision'] } : null)
/** `day`, `fix`: why it is time to look again. `answer`: which answer their last word was part of. `against`: the version that holds now. */
export interface PastUse { use_id: string; ref: string; task_alias: string; delivery: Delivery | null; used_at: Date; title: string; why?: string; check: string; looked_at: Looked | null; stop: string; stopped_at: Date; against: number | null; day: boolean; fix: boolean }
export const RECENT_DAYS = 180
export const stillOpen = (u: PastUse): boolean => !u.looked_at || !!u.looked_at.outdated
/** They could not tell and have not said that they will never look. */
export const unsure = (u: PastUse): boolean => u.looked_at?.result === 'cannot_tell' && u.looked_at.look_again !== 'never'

/**
 * Of this person's own recorded uses, or of those in `only`, the ones whose version is stopped now and may need another look, the latest first. What they could not tell yet stays, however old the use is.
 * Whether past work is concerned was said by whoever stopped it, or follows from why. After a leak or for its rights there is nothing, and of a version they lost there is nothing either.
 */
export async function pastUses(ctx: Ctx, { only = null, most = 2000, undecided = false }: { only?: string[] | null; most?: number; undecided?: boolean } = {}): Promise<PastUse[]> {
  if (only && !only.length) return []
  const rows = await ctx.tx.rows(`SELECT u.*, z.id::text AS stop, z.at AS stopped_at, k.id::text AS answer, k.answers, k.result, k.note, k.at, k.look_again, k.fix_usable,
      -- Where they recorded a use of that later version as well, its own stop asks them about it.
      k.result<>'cannot_tell' AND NOT EXISTS (SELECT 1 FROM uses o WHERE o.org_id=u.org_id AND o.user_id=u.user_id AND NOT o.trial AND o.ref_type='asset' AND o.ref_id=u.ref_id AND o.ref_rev=k.against)
        AND EXISTS (SELECT 1 FROM asset_versions v CROSS JOIN ${LAST_STOP} WHERE v.org_id=u.org_id AND v.asset_id=u.ref_id AND v.revision=k.against AND v.status='suspended' AND z.reason<>ALL($4) AND ${PAST_WORK}='look_again') AS outdated
    FROM uses u JOIN asset_versions v ON v.org_id=u.org_id AND v.asset_id=u.ref_id AND v.revision=u.ref_rev AND v.status='suspended' CROSS JOIN ${LAST_STOP}
    LEFT JOIN LATERAL (SELECT r.*, count(*) OVER ()::int AS answers FROM use_rechecks r WHERE r.org_id=u.org_id AND r.use_id=u.use_id AND r.stop_id=z.id ORDER BY r.id DESC LIMIT 1) k ON true
    WHERE u.org_id=app_org() AND u.user_id=$1 AND u.ref_type='asset' AND NOT u.trial AND ($3::text[] IS NULL OR u.use_id=ANY($3)) AND (u.created_at>$2 AND NOT $5 OR k.result='cannot_tell') AND z.reason<>ALL($4) AND ${PAST_WORK}='look_again'
    ORDER BY u.created_at DESC, u.use_id LIMIT ${most}`, [ctx.user.id, new Date(ctx.now.getTime() - RECENT_DAYS * 86_400_000), only, UNTOLD, undecided])
  const nodes = new Map(rows.map((u): [string, Node] => [formatRef(u['ref_id'], u['ref_rev']), { type: 'asset', id: u['ref_id'], revision: u['ref_rev'] }])), lost = await allOutOfReach(ctx, [...nodes.values()]), about = await aboutStopped(ctx, [...nodes.keys()]), today = dayAt(ctx.now)
  return rows.flatMap((u) => {
    const ref = formatRef(u['ref_id'], u['ref_rev']), a = about.get(ref); if (!a || lost.has(nodeRef(nodes.get(ref)!))) return []
    const against = a.instead ? parseRef(a.instead.ref)!.revision : null, waits = u['result'] === 'cannot_tell' && u['look_again'] !== 'never', day = waits && !!u['look_again'] && u['look_again'] <= today, fix = waits && u['fix_usable'] === false && against !== null
    // Bound to the person, this membership, the use and this very stop. The end counts the answers so far and names the version that held when it was shown.
    const check = `check_${digestOf([ctx.org.id, ctx.user.id, ctx.org.membershipEpoch, u['use_id'], 'stop', u['stop']]).slice(0, 24)}.${u['answers'] ?? 0}${against === null ? '' : `v${against}`}`
    return [{ use_id: u['use_id'], ref: `asset:${ref}`, task_alias: u['task_alias'], delivery: deliveryOf(u), used_at: u['created_at'], title: a.title, ...(a.why ? { why: a.why } : {}), check, stop: u['stop'], stopped_at: u['stopped_at'], against, day, fix,
      looked_at: u['result'] ? { result: u['result'], note: u['note'], at: u['at'], ...(u['look_again'] ? { look_again: u['look_again'] } : {}), ...(day || fix ? { due: true as const } : {}), ...(u['outdated'] ? { outdated: true as const } : {}) } : null }]
  })
}
/** Of these versions, by nodeRef, those about which this person has nothing left to say: they looked at all of it, or put it aside. */
export async function allLookedAt(ctx: Ctx, refs: string[]): Promise<Set<string>> {
  if (!refs.length || ctx.env.orgLearning === 'off') return new Set()
  const past = await pastUses(ctx), asks = new Set(past.filter((u) => stillOpen(u) || u.day || u.fix).map((u) => u.ref))
  return new Set(past.map((u) => u.ref).filter((ref) => !asks.has(ref)))
}

/**
 * Where a page of one of the two lists went to. The order has to stay the same while somebody turns the pages: first what had no answer yet when the first page was asked for (`seen`: the last answer there was then),
 * and in both parts the latest first. `since`: where the window began then.
 */
export type Spot = [group: number, at: string, use_id: string] | null
export interface Place { seen: string; since: number; stopped: Spot | 'start' | 'end'; corrected: Spot | 'start' | 'end' }
const bound = (ctx: Ctx): string => digestOf([ctx.org.id, ctx.user.id, ctx.org.membershipEpoch, 'my_affected_uses'])
/** For any agent of this person, for a day: everything is looked at anew with the rights of that moment, so it carries none. */
export const writePlace = (ctx: Ctx, p: Place): string => Buffer.from(JSON.stringify([bound(ctx), p.seen, p.since, p.stopped, p.corrected])).toString('base64url')
export async function readPlace(ctx: Ctx, cursor: string | undefined): Promise<Place> {
  const start = ctx.now.getTime() - RECENT_DAYS * 86_400_000
  if (cursor === undefined) return { seen: (await ctx.tx.one('SELECT coalesce(max(r.id),0)::text AS id FROM use_rechecks r JOIN uses u ON u.org_id=r.org_id AND u.use_id=r.use_id WHERE r.org_id=app_org() AND u.user_id=$1', [ctx.user.id]))!['id'], since: start, stopped: 'start', corrected: 'start' }
  const isTime = (t: unknown): boolean => { if (typeof t !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(t)) return false; const d = new Date(t); return !Number.isNaN(+d) && d.toISOString().slice(0, 19) === t.slice(0, 19) }
  const spot = (x: unknown): boolean => x === 'start' || x === 'end' || Array.isArray(x) && x.length === 3 && [0, 1].includes(x[0]) && isTime(x[1]) && typeof x[2] === 'string'
  try {
    const [who, seen, since, stopped, corrected] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as [string, string, number, Place['stopped'], Place['corrected']]
    if (who === bound(ctx) && /^\d{1,18}$/.test(seen) && typeof since === 'number' && start >= since && start - since < 86_400_000 && spot(stopped) && spot(corrected)) return { seen, since, stopped, corrected }
  } catch { /* falls through */ }
  return fail('INVALID', '翻页位置已失效，请重新查询。')
}
/** SQL: when a use was recorded, to the microsecond, as a spot keeps it. */
export const SPOT_AT = `to_char(u.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
/** SQL for one list: which part a use belongs to, and that it comes after `spot`. `about`: the column of use_rechecks that is set for this reason. */
export const partOf = (about: 'stop_id' | 'issue_id', seen: string): string => `(EXISTS (SELECT 1 FROM use_rechecks p WHERE p.org_id=app_org() AND p.use_id=u.use_id AND p.${about} IS NOT NULL AND p.id<=${seen}))::int`
export const afterSpot = (part: string, n: number): string => `($${n}::int IS NULL OR ${part}>$${n} OR ${part}=$${n} AND (u.created_at<$${n + 1}::timestamptz OR u.created_at=$${n + 1}::timestamptz AND u.use_id>$${n + 2}))`
export const spotParams = (spot: Place['stopped']): [number | null, string | null, string | null] => (Array.isArray(spot) ? spot : [null, null, null])

export interface OwnUse { use_id: string; task_alias: string; used_at: Date; delivery: Delivery | null; possible_repeat_of?: string; check?: string; looked_at?: Looked | null }
export interface OwnUses { own_uses: OwnUse[]; own_total: number; not_located: number }
/** The recorded uses behind these versions, one page of them. `key`: the version and the environment, as given. Only a use that may need another look has a check. */
export async function ownUses(ctx: Ctx, of: { ref: string; env_id: string | null }[], place: Place, most: number, use: string | null): Promise<{ by: (ref: string, env: string | null) => OwnUses; next: Place['stopped'] }> {
  const key = (ref: string, env: string | null) => JSON.stringify([ref, env]), groups = `unnest($2::text[],$3::text[]) AS g(ref,env) JOIN uses u ON u.org_id=app_org() AND u.user_id=$1 AND NOT u.trial AND u.ref_type||':'||u.ref_id||'@'||u.ref_rev=g.ref AND u.env_id IS NOT DISTINCT FROM g.env`, given = [ctx.user.id, of.map((x) => x.ref), of.map((x) => x.env_id), new Date(place.since)]
  const inTime = `(u.created_at>$4 OR EXISTS (SELECT 1 FROM use_rechecks r WHERE r.org_id=u.org_id AND r.use_id=u.use_id AND r.stop_id IS NOT NULL AND r.result='cannot_tell') AND u.use_id=$5)`, part = partOf('stop_id', place.seen)
  const rows = place.stopped === 'end' || !of.length ? [] : await ctx.tx.rows(`SELECT u.*, g.ref, ${SPOT_AT} AS at, ${part} AS part FROM ${groups} WHERE ${inTime} AND ($5::text IS NULL OR u.use_id=$5) AND ${afterSpot(part, 6)} ORDER BY part, u.created_at DESC, u.use_id LIMIT ${most + 1}`, [...given, use, ...spotParams(place.stopped)])
  const counts = new Map((of.length ? await ctx.tx.rows(`SELECT g.ref, g.env, count(*)::int AS n, count(*) FILTER (WHERE u.delivery_id IS NULL)::int AS without FROM ${groups} WHERE u.created_at>$4 GROUP BY 1,2`, given) : []).map((c) => [key(c['ref'], c['env']), c]))
  const shown = rows.slice(0, most), last = shown.at(-1), past = new Map((await pastUses(ctx, { only: shown.map((u) => u['use_id'] as string) })).map((p) => [p.use_id, p])), by = new Map<string, OwnUse[]>()
  for (const u of shown) {
    const p = past.get(u['use_id']), k = key(u['ref'], u['env_id'])
    by.set(k, [...by.get(k) ?? [], { use_id: u['use_id'], task_alias: u['task_alias'], used_at: u['created_at'], delivery: deliveryOf(u), ...(u['repeat_of'] ? { possible_repeat_of: u['repeat_of'] } : {}), ...(p ? { check: p.check, looked_at: p.looked_at } : {}) }])
  }
  return { by: (ref, env) => { const c = counts.get(key(ref, env)); return { own_uses: by.get(key(ref, env)) ?? [], own_total: c?.['n'] ?? 0, not_located: c?.['without'] ?? 0 } }, next: rows.length > most ? [last!['part'], last!['at'], last!['use_id']] : 'end' }
}
