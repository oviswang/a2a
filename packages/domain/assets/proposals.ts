/** Who sees a proposal, and whom it waits for, as SQL on a submission `s`. Apart from the operations, so that the notices can use it as well. */
import type { Ctx } from '#core/types.ts'
import { isKeeper, OTHERS_DECIDE } from '../access.ts'

/** SQL on a submission `s`: nobody but its submitter wrote a revision it builds on that is not open to everyone. */
export const OWN_WORK = `NOT EXISTS (SELECT 1 FROM asset_versions o WHERE o.org_id=s.org_id AND o.asset_id=s.asset_id AND o.revision<=s.base_revision AND o.scope<>'org' AND o.author_id<>s.submitter_id)`
/** SQL on a submission `s`: its submitter may choose who gets it, being the asset's maintainer, an owner, or the author of everything restricted in it. */
export const FREE_CHOICE = `(${OWN_WORK} OR EXISTS (SELECT 1 FROM asset_versions b WHERE b.org_id=s.org_id AND b.asset_id=s.asset_id AND b.revision=s.base_revision AND b.scope='org')
  OR EXISTS (SELECT 1 FROM memberships m JOIN assets a ON a.org_id=m.org_id AND a.asset_id=s.asset_id WHERE m.org_id=s.org_id AND m.user_id=s.submitter_id AND m.status='active'
    AND ('owner'=ANY(m.permissions) OR ('maintainer'=ANY(m.permissions) AND a.maintainer_id=m.user_id))))`

/** The designated reviewer still has the membership they were named under. Someone who left and came back does not. */
export const REVIEWER = `EXISTS (SELECT 1 FROM memberships r WHERE r.org_id=s.org_id AND r.user_id=s.reviewer_id AND r.status='active' AND r.joined_at=(s.member_since->>r.user_id)::timestamptz)`
/** The caller's own access to the revision a proposal builds on. */
const BASE = (right: 'can_see' | 'can_review') => `(s.asset_id,s.base_revision) IN (SELECT asset_id, revision FROM asset_access($1,$3,$4) WHERE ${right})`
/**
 * Submitter; the designated reviewer, who must still be allowed to review somebody else's restricted
 * revision it rests on; and maintainers. A restricted proposal, and one that would open a restricted
 * revision to everyone though its submitter may no longer decide that, shows only to the maintainer
 * of that asset, and, when no reviewer is left, to the others unless it rests on somebody else's
 * restricted revision that they cannot see. Restricted ones never show in untrusted sessions.
 */
export const VISIBLE = `s.org_id=app_org() AND ($3 OR s.audience='org') AND (s.submitter_id=$1 OR (s.reviewer_id=$1 AND ${REVIEWER} AND (${FREE_CHOICE} OR ${BASE('can_review')})) OR ($2 AND ((s.audience<>'restricted' AND ${FREE_CHOICE})
  OR EXISTS (SELECT 1 FROM assets a WHERE a.org_id=s.org_id AND a.asset_id=s.asset_id AND a.maintainer_id=$1 AND s.base_revision>0)
  OR (NOT ${REVIEWER} AND (${OWN_WORK} OR ${BASE('can_see')})))))`
export const who = (ctx: Ctx): unknown[] => [ctx.user.id, isKeeper(ctx), ctx.org.trusted, ctx.now]
/** A submitted proposal of somebody else that this person is expected to decide: named as its reviewer, maintaining its asset, a new one that names nobody, or a change by the maintainer themselves that names nobody, as mayDecide() says; owners also find the ones that only they may decide, also where nobody looks after the asset any more. Takes who(ctx) as $1-$4. */
export const WAITING = `${VISIBLE} AND s.status='submitted' AND s.submitter_id<>$1 AND ((s.reviewer_id=$1 AND ${REVIEWER}) OR EXISTS (SELECT 1 FROM assets a WHERE a.org_id=s.org_id AND a.asset_id=s.asset_id AND a.maintainer_id=$1 AND s.base_revision>0) OR ($2 AND NOT ${REVIEWER} AND (s.base_revision=0 OR ${OTHERS_DECIDE('s.asset_id', 's.submitter_id', 's.audience')}
  OR EXISTS (SELECT 1 FROM memberships o WHERE o.org_id=s.org_id AND o.user_id=$1 AND 'owner'=ANY(o.permissions)) AND (s.audience<>'restricted' OR ${BASE('can_review')})
    AND NOT EXISTS (SELECT 1 FROM assets a JOIN memberships k ON k.org_id=a.org_id AND k.user_id=a.maintainer_id WHERE a.org_id=s.org_id AND a.asset_id=s.asset_id AND k.user_id<>s.submitter_id AND k.status='active' AND k.permissions && '{maintainer,owner}'))))`
/** The first of these proposals that is on this person's own list. */
export const firstToDecide = async (ctx: Ctx, ids: string[]): Promise<string | undefined> => (await ctx.tx.one(`SELECT s.submission_id AS id FROM submissions s WHERE ${WAITING} AND s.submission_id=ANY($5) ORDER BY 1 LIMIT 1`, [...who(ctx), ids]))?.['id']
/** Whether somebody has this proposal on their list. Once it was decided it is on nobody's, and what was said of it stays. */
export async function awaited(ctx: Ctx, s: Record<string, any>): Promise<boolean> {
  if (s['status'] !== 'submitted') return true
  for (const m of await ctx.tx.rows(`SELECT user_id, permissions && '{maintainer,owner}' AS keeper FROM memberships WHERE org_id=app_org() AND status='active' AND (user_id=$1 OR permissions && '{maintainer,owner}')`, [s['reviewer_id']]))
    if (await ctx.tx.one(`SELECT 1 FROM submissions s WHERE ${WAITING} AND s.submission_id=$5`, [m['user_id'], m['keeper'], true, ctx.now, s['submission_id']])) return true
  return false
}
/** Those of these own proposals that are on nobody's list, for example since the only person who could take them has left. */
export async function unattended(ctx: Ctx, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const s of ids.length ? await ctx.tx.rows('SELECT submission_id, status, reviewer_id FROM submissions WHERE org_id=app_org() AND submission_id=ANY($1)', [ids]) : []) if (!await awaited(ctx, s)) out.add(s['submission_id'])
  return out
}
