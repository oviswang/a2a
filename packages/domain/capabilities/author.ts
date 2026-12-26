/**
 * When the author of a version learns what its check came to. Not before everybody who is to check it has done so, so that nobody who has yet to judge hears of it, by way of the
 * author, what others found; but after a week the author alone is told what there is. Time decides only that: nothing is approved, refused or closed by it.
 */
import type { Ctx } from '#core/types.ts'
import { formatRef } from '#core/util.ts'
import { accessOfAll, requiredLinks, type Node } from '#domain/access.ts'
import { authorsBy, leftToJudge, NODES, nodeParams, nodeRef, unjudged, type Judge, type Unjudged } from './graph.ts'

/** Full days since a version went to be checked. From the first number on, whoever has not checked it finds it first on their list. From the second on, its author is told what there is so far. */
export const REMIND_AFTER_DAYS = 3, TELL_AFTER_DAYS = 7
/** `since`: when a proposal is accepted, the version it becomes is there to be checked at once, and that moment is stored with it and never changes. Somebody who may check it only later does not start it anew. */
export const daysWaited = (since: Date, now: Date): number => Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000))

/** `left`: who has yet to judge it and still can. `aside`: who has not, and read what others said, so that what they say is no independent check any more. `replaced`: a newer version was approved, so nobody is asked about this one. */
export interface Asked { days: number; left: string[]; aside: string[]; replaced: boolean }
/**
 * Of these versions the ones that wait for a check, by nodeRef, with everybody it waits for. Those are the people who have it on their own list: they look after things here
 * or were asked to review it, may read all of it, wrote no part of it and have not judged it. It is worked out from what is true now, so whoever left, lost the right
 * or stood aside is no longer waited for. For the service's own use: the number alone would tell the author that somebody has judged.
 */
export async function askedAbout(ctx: Ctx, nodes: Node[]): Promise<Map<string, Asked>> {
  const out = new Map<string, Asked>(), found = !nodes.length ? [] : await ctx.tx.rows(`SELECT n.*, v.created_at, EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND w.revision>v.revision AND w.status='verified') AS replaced,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.user_id,'keeper',m.permissions && '{maintainer,owner}') ORDER BY m.user_id),'[]') FROM memberships m WHERE m.org_id=v.org_id AND m.status='active' AND m.user_id<>v.author_id
        AND (m.permissions && '{maintainer,owner}' OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.asset_id=v.asset_id AND g.user_id=m.user_id AND g.status='active' AND 'review'=ANY(g.actions)))) AS near
    FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r AND v.status='candidate'`, nodeParams(nodes)), near: { who: Judge; target: Node }[] = []
  for (const r of found) {
    const target: Node = { type: 'asset', id: r['i'], revision: r['r'] }
    out.set(nodeRef(target), { days: daysWaited(r['created_at'], ctx.now), left: [], aside: [], replaced: r['replaced'] })
    if (!r['replaced']) near.push(...(r['near'] as Judge[]).map((who) => ({ who, target })))
  }
  if (!near.length) return out
  // The very question their own list asks, put for each of them.
  const links = await requiredLinks(ctx, near.map((x) => x.target)), all = near.map((x) => ({ ...x, nodes: links.reach([x.target]) }))
  const answers = await leftToJudge(ctx, all, null, (people, of) => accessOfAll(ctx, people, of)), open = all.filter((_, n) => answers[n]), refs = (of: Node[]) => of.filter((n) => n.type === 'asset').map((n) => formatRef(n.id, n.revision))
  // As wasShown() says of one person.
  const read = new Set((open.length ? await ctx.tx.rows(`SELECT actor, object_ref FROM audit_log WHERE org_id=app_org() AND actor=ANY($1) AND action='asset.read' AND object_ref=ANY($2) AND detail->'opinions'='true'`, [[...new Set(open.map((x) => x.who.id))], [...new Set(open.flatMap((x) => refs(x.nodes)))]]) : []).map((r) => `${r['actor']} ${r['object_ref']}`))
  for (const { who, target, nodes: of } of open) out.get(nodeRef(target))![refs(of).some((ref) => read.has(`${who.id} ${ref}`)) ? 'aside' : 'left'].push(who.id)
  return out
}

/** Stands for a version of which nothing may be said to this caller because others have yet to judge it, where leftToJudge() has what the caller themselves have left. */
export const HELD: readonly string[] = Object.freeze([])
/**
 * Of these versions the ones whose check is under way and that this caller wrote, all or a part of: until it is done they are told nothing of it, not even that there is something. After a week
 * the author is. Whoever wrote only a part of it is not: they are neither its author nor somebody who checks it.
 */
export async function heldBack(ctx: Ctx, nodes: Node[]): Promise<Unjudged> {
  const open = nodes.some((n) => n.type === 'asset') ? (await ctx.tx.rows(`SELECT n.* FROM ${NODES} JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r AND v.status='candidate'`, nodeParams(nodes))).map((r): Node => ({ type: 'asset', id: r['i'], revision: r['r'] })) : []
  if (!open.length) return new Map()
  const links = await requiredLinks(ctx, open), by = await authorsBy(ctx.tx, links.reach(open)), wrote = (n: Node) => !!by.get(nodeRef(n))?.has(ctx.user.id), theirs = open.filter((n) => links.reach([n]).some(wrote)), asked = await askedAbout(ctx, theirs)
  return new Map(theirs.filter((n) => { const a = asked.get(nodeRef(n)); return a?.left.length && !(wrote(n) && a.days >= TELL_AFTER_DAYS) }).map((n) => [nodeRef(n), HELD]))
}
/** Of these versions, those of which nothing may be said to this caller: they have yet to judge them, or wrote them and others have. */
export const unsaid = async (ctx: Ctx, nodes: Node[]): Promise<Unjudged> => new Map([...await heldBack(ctx, nodes), ...await unjudged(ctx, nodes)])
