/**
 * Going back is one sentence, so it happens often enough that somebody was told in between to use the newer version. They hear once that the one they used before holds again: work done by the newer one in the meantime may need another look.
 * Nobody hears of it who was told nothing of the newer one, or who has looked at all of their work since and found nothing to do, and nobody twice: whoever recorded a use of the newer one is told of that one's stop, and whoever corrected finished work by it has that work in my_affected_uses.
 */
import type { Ctx } from '#core/types.ts'
import { formatRef, plainTitle } from '#core/util.ts'
import { accessParams } from '../access.ts'
import { noteHeard, notSaid } from '../capabilities/outcome.ts'
import { toldByLook } from '../reminders.ts'
import { NEWER_STOPPED } from './caution.ts'
import { READABLE } from './common.ts'
import { SAYS } from './stop.ts'

const RECENT_DAYS = 180
/** That a list which changes nothing named this version as stopped, with what to use instead. Written down so that somebody who read only that hears it as well when the version comes back. */
const LISTED = 'listed'
/** `key`, `mark`: for the recurring look. `word`: names this very return, for what is said beside other work. */
export interface Again { ref: string; title: string; says?: string; key: string; mark: number; word: string }
export const keyOfAgain = (ref: string): string => `stopped_use:${ref}/again`
/** All that there is to hear, whether it was told already or not. */
export async function holdsAgain(ctx: Ctx): Promise<Again[]> {
  const back = await ctx.tx.rows(`SELECT r.id, r.at, r.past, r.instead, v.asset_id, v.revision, v.title, ${SAYS} AS says FROM ${READABLE} CROSS JOIN LATERAL (SELECT r.*, CASE WHEN r.past='{0}' THEN (SELECT l.detail->>'instead' FROM audit_log l WHERE l.org_id=r.org_id AND l.action='version.restored' AND l.object_ref=r.asset_id||'@'||r.revision ORDER BY l.id DESC LIMIT 1) END AS instead FROM restorations r WHERE r.org_id=v.org_id AND r.asset_id=v.asset_id AND r.revision=v.revision ORDER BY r.id DESC LIMIT 1) r
    WHERE a.usable AND NOT ${NEWER_STOPPED} AND r.actor<>$4 AND EXISTS (SELECT 1 FROM uses u WHERE u.org_id=v.org_id AND u.user_id=$4 AND NOT u.trial AND u.ref_type='asset' AND u.ref_id=v.asset_id AND u.ref_rev=v.revision AND u.created_at>$5)
      -- They have worked by it again since, or used what had taken its place: then they know already, or hear of it there.
      AND NOT EXISTS (SELECT 1 FROM uses u WHERE u.org_id=v.org_id AND u.user_id=$4 AND NOT u.trial AND u.ref_type='asset' AND u.ref_id=v.asset_id AND (u.ref_rev=ANY(r.past) OR u.ref_rev=v.revision AND u.created_at>greatest(v.verified_at,v.first_use_at)))
      AND (r.instead IS NULL OR NOT EXISTS (SELECT 1 FROM uses u WHERE u.org_id=v.org_id AND u.user_id=$4 AND NOT u.trial AND u.ref_type='asset' AND u.ref_id||'@'||u.ref_rev=r.instead))
      AND NOT EXISTS (SELECT 1 FROM uses u JOIN use_rechecks k ON k.org_id=u.org_id AND k.use_id=u.use_id AND k.result='corrected' AND k.against=ANY(r.past) WHERE u.org_id=v.org_id AND u.user_id=$4 AND u.ref_type='asset' AND u.ref_id=v.asset_id)
      AND EXISTS (SELECT 1 FROM uses u WHERE u.org_id=v.org_id AND u.user_id=$4 AND NOT u.trial AND u.ref_type='asset' AND u.ref_id=v.asset_id AND u.ref_rev=v.revision AND coalesce((SELECT k.result FROM use_rechecks k WHERE k.org_id=u.org_id AND k.use_id=u.use_id AND k.stop_id=(SELECT max(z.id) FROM version_stops z WHERE z.org_id=v.org_id AND z.asset_id=v.asset_id AND z.revision=v.revision) ORDER BY k.id DESC LIMIT 1),'')<>'no_impact')
      -- No newer one is in force: then that one is what holds.
      AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='verified')
    ORDER BY r.id DESC LIMIT 50`, [...accessParams(ctx), ctx.user.id, new Date(ctx.now.getTime() - RECENT_DAYS * 86_400_000)])
  if (!back.length) return []
  const refs = back.map((r) => formatRef(r['asset_id'], r['revision'])), look = await toldByLook(ctx), tookOver = (r: (typeof back)[number]): string[] => (r['instead'] ? [r['instead'] as string] : (r['past'] as number[]).map((n) => formatRef(r['asset_id'], n))), newer = back.flatMap(tookOver)
  // What they were told before it came back: that it was stopped, by a notice or a list, or the newer one itself, which they read. An answer of theirs about finished work shows that they knew as well.
  const heard = await ctx.tx.rows(`SELECT object_ref AS ref, min(at) AS at FROM audit_log WHERE org_id=app_org() AND actor=$1 AND action='asset.read' AND (object_ref=ANY($2) AND (detail->>'check' LIKE 'stopped:%' OR detail->>'check'='${LISTED}') OR object_ref=ANY($3)) GROUP BY 1`, [ctx.user.id, refs.map((r) => `asset:${r}`), newer])
  const first = new Map(heard.map((h) => [h['ref'] as string, h['at'] as Date])), answered = new Set((await ctx.tx.rows(`SELECT DISTINCT u.ref_id||'@'||u.ref_rev AS ref FROM uses u JOIN use_rechecks k ON k.org_id=u.org_id AND k.use_id=u.use_id AND k.stop_id IS NOT NULL WHERE u.org_id=app_org() AND u.user_id=$1 AND u.ref_type='asset' AND u.ref_id||'@'||u.ref_rev=ANY($2)`, [ctx.user.id, refs])).map((r) => r['ref'] as string))
  return back.flatMap((r, n) => {
    const own = refs[n]!, ref = `asset:${own}`, before = (x: string): boolean => { const at = first.get(x); return !!at && at < r['at'] }
    if (!before(ref) && !tookOver(r).some(before) && !look.has(`stopped_use:${ref}`) && !look.has(keyOfAgain(ref)) && !answered.has(own)) return []
    return [{ ref, title: plainTitle(r['title']), ...(r['says'] ? { says: r['says'] as string } : {}), key: keyOfAgain(ref), mark: Number(r['id']), word: `again:${r['id']}` }]
  })
}
/** Of these, what nothing told this person yet. */
export async function againNews(ctx: Ctx, all?: Again[]): Promise<Again[]> {
  const found = all ?? await holdsAgain(ctx); if (!found.length) return []
  const look = await toldByLook(ctx)
  return (await notSaid(ctx, found)).filter((x) => (look.get(x.key)?.mark ?? -1) < x.mark)
}
/** An answer that they asked for themselves has said these. Nothing is left to do about them, so they do not stand there a second time. */
export async function noteTold(ctx: Ctx, lines: Again[]): Promise<void> { await noteHeard(ctx, (await notSaid(ctx, lines)).map(({ ref, word }) => ({ ref, word, named: true }))) }
/** Once for each version: an answer that they asked for themselves named these as stopped, with what to use instead. */
export async function noteListed(ctx: Ctx, refs: string[]): Promise<void> {
  for (const { ref, word } of await notSaid(ctx, refs.map((ref) => ({ ref, word: LISTED })))) await ctx.audit('asset.read', ref, { check: word })
}
