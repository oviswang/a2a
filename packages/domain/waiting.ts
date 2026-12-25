/** What waits for a person in one organization. The page that lists it and the notice that counts it both ask here, so that nobody is told of something the page does not have. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { accessParams, isKeeper, type Node } from './access.ts'
import { WAITING, who } from './assets/proposals.ts'
import { mayApprove } from './capabilities/approve.ts'
import { nodeRef, unjudged } from './capabilities/graph.ts'

export interface Item { ref: string; title: string; kind: string }
/**
 * `checks`: this person has yet to judge it. That is all they are told, whatever others have said by now: even the number would tell them. `approvals`: they judged it or cannot,
 * it has what an approval needs, and it is theirs to approve. `own`: they wrote it, so it waits for somebody else. `later`: how many more they judged and
 * could perhaps approve, that nobody looked at here.
 */
export interface Waits { proposals: { id: string; title: string; kind: string; change: boolean }[]; checks: Item[]; approvals: Item[]; later: number; own: { title: string; id?: string; ref?: string }[] }

/** All that this session may see, the oldest first. `most`: how many approvals are looked at closely, because that asks the database a good deal. */
export async function waitingFor(ctx: Ctx, most: number): Promise<Waits> {
  const proposals = await ctx.tx.rows(`SELECT s.submission_id, s.content->>'title' AS title, s.kind, s.purpose FROM submissions s WHERE ${WAITING} ORDER BY s.submitted_at, s.submission_id`, who(ctx))
  const sent = await ctx.tx.rows(`SELECT submission_id, content->>'title' AS title FROM submissions WHERE org_id=app_org() AND submitter_id=$1 AND status='submitted' AND ($2 OR audience='org') ORDER BY submitted_at, submission_id`, [ctx.user.id, ctx.org.trusted])
  const out: Waits = { proposals: proposals.map((s) => ({ id: s['submission_id'], title: s['title'] ?? '', kind: s['kind'], change: s['purpose'] === 'change' })), checks: [], approvals: [], later: 0, own: sent.map((s) => ({ title: s['title'] ?? '', id: s['submission_id'] })) }
  // Asked at every lookup until there is something to say, and most people have nothing here: first the versions they may have to do with at all, then what asset_access says of those.
  const near = await ctx.tx.rows(`SELECT v.asset_id, v.revision FROM asset_versions v WHERE v.org_id=app_org() AND v.status='candidate' AND ($2 OR v.author_id=$1 OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.asset_id=v.asset_id AND g.user_id=$1 AND g.status='active' AND 'review'=ANY(g.actions)))
    AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='verified')`, [ctx.user.id, isKeeper(ctx)])
  if (!near.length) return out
  // `unjudged` is what yetToJudge() says of a version by itself. Of one that needs others, whose parts this person may have written, it is asked below.
  const rows = await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.title, v.kind, v.author_id=$1 AS mine, ($6 OR s.maintainer_id=$1) AS theirs,
      NOT EXISTS (SELECT 1 FROM adjudications j WHERE j.org_id=v.org_id AND j.target_type='asset' AND j.target_id=v.asset_id AND j.target_rev=v.revision AND j.adjudicator_id=$1)
        AND (NOT EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_type='asset' AND r.target_id=v.asset_id AND r.target_rev=v.revision AND r.reviewer_id=$1 AND r.reviewer_kind='human' AND r.verdict<>'not_run') OR EXISTS (SELECT 1 FROM open_cases($1,'asset',v.asset_id,v.revision))) AS unjudged,
      EXISTS (SELECT 1 FROM links l WHERE l.org_id=v.org_id AND l.src_type='asset' AND l.src_id=v.asset_id AND l.src_rev=v.revision AND l.requirement='required') AS linked
    FROM unnest($4::text[],$5::int[]) AS c(i,r) JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=c.i AND v.revision=c.r JOIN assets s ON s.org_id=v.org_id AND s.asset_id=v.asset_id
    CROSS JOIN LATERAL (SELECT * FROM asset_access($1,$2,$3) x WHERE x.asset_id=v.asset_id AND x.revision=v.revision) a WHERE a.can_read AND (a.can_review OR v.author_id=$1) ORDER BY v.created_at, v.asset_id, v.revision`,
  [...accessParams(ctx), near.map((n) => n['asset_id']), near.map((n) => n['revision']), ctx.org.permissions.has('owner')])
  const nodeOf = (v: Row): Node => ({ type: 'asset', id: v['asset_id'], revision: v['revision'] }), open = await unjudged(ctx, rows.filter((v) => !v['mine'] && v['unjudged'] && v['linked']).map(nodeOf))
  let looked = 0
  for (const v of rows) {
    const node = nodeOf(v), item: Item = { ref: `${node.id}@${node.revision}`, title: v['title'], kind: v['kind'] }
    if (v['mine']) out.own.push({ title: item.title, ref: item.ref })
    else if (v['unjudged'] && (!v['linked'] || open.has(nodeRef(node)))) out.checks.push(item)
    else if (v['theirs'] && looked++ >= most) out.later++
    else if (v['theirs'] && await mayApprove(ctx, item.ref)) out.approvals.push(item)
  }
  return out
}
