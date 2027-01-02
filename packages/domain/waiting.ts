/** What waits for a person in one organization. The page that lists it and the notice that counts it both ask here, so that nobody is told of something the page does not have. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { daySql, plainTitle } from '#core/util.ts'
import { accessParams, isKeeper, OTHERS_DECIDE, type Node } from './access.ts'
import { questionsHere, type Listed } from './questions.ts'
import { requestsHere, type Asked } from './requests.ts'
import { WAITING, who } from './assets/proposals.ts'
import { NEVER_BEGAN } from './assets/caution.ts'
import { theirsToSettle } from './assets/start.ts'
import { ITS_END, LAST_STOP } from './assets/stop.ts'
import { UNTOLD } from './assets/stop-words.ts'
import { mayApprove } from './capabilities/approve.ts'
import { askedAbout, daysWaited, REMIND_AFTER_DAYS, TELL_AFTER_DAYS } from './capabilities/author.ts'
import { nodeRef, unjudged } from './capabilities/graph.ts'
import { toldAuthor, type Told } from './capabilities/outcome.ts'
import { verdicts } from './capabilities/state.ts'

export interface Item { ref: string; title: string; kind: string; /** Only of what waits for a check, and only once it is long: for how many days its author has waited. */ waited?: number }
/**
 * `checks`: this person has yet to judge it. That is all they are told, whatever others have said by now: even the number would tell them. What has waited long comes first. `approvals`: they judged it or cannot,
 * it has what an approval needs, and it is theirs to approve, as mayDecide() says. `own`: they wrote it, so it waits for somebody else. `mine`: their own rule against another one that they look after (`against`), so it waits for nobody else. `failed`: they
 * wrote it and it did not pass, so it is theirs to go on with, until they have. Of one that another contradicts, nothing of this is asked before it is decided which one stays. `undecided`: theirs to decide on, everybody has judged it, and that does not settle it; `open` where the checks themselves do not. `later`: how many more they judged and
 * could perhaps approve, that nobody looked at here. `questions`: what members left and this person can deal with now. `pending`: such questions that are with somebody else or
 * have no method as their answer. `asked`: their own. `requests`: what a colleague asked of this one person, `sent`: what they asked of one, both only for the two of them. `held`: methods that work without an approval, which somebody said are wrong, for their author and whoever maintains them.
 */
export interface Waits { proposals: { id: string; title: string; kind: string; change: boolean }[]; checks: Item[]; approvals: Item[]; later: number; own: { title: string; id?: string; ref?: string; told?: Told }[]; mine: { id: string; title: string; kind: string; against: string }[]; failed: { title: string; ref: string; told: Told }[]; undecided: (Item & { open: boolean })[]; questions: Listed[]; pending: Listed[]; asked: Listed[]; requests: Asked[]; sent: Asked[]; held: Item[]; /** Held as well, but a correction waits for this very person, or for its check and approval, that says the same and settles both, so they are not named apart. */ corrected: string[] }

/** Why somebody decides between two rules that they look after, in the list and on the page. */
export const onlyOne = (title: string): string => `和你维护的“${title}”说法不同，只能留一份`
/** All that this session may see, the oldest first. `most`: how many approvals are looked at closely, because that asks the database a good deal. `brief`: for the notice, which has nothing to say of their own version before anybody judged it or a week went by, so that is not looked into. `requests`: where they were read already. */
export async function waitingFor(ctx: Ctx, most: number, brief = false, requests?: Awaited<ReturnType<typeof requestsHere>>): Promise<Waits> {
  const proposals = await ctx.tx.rows(`SELECT s.submission_id, s.content->>'title' AS title, s.kind, s.purpose FROM submissions s WHERE ${WAITING} ORDER BY s.submitted_at, s.submission_id`, who(ctx))
  const sent = await ctx.tx.rows(`SELECT submission_id, content->>'title' AS title, kind, base_revision FROM submissions WHERE org_id=app_org() AND submitter_id=$1 AND status='submitted' AND ($2 OR audience='org') ORDER BY submitted_at, submission_id`, [ctx.user.id, ctx.org.trusted])
  const { open: questions, later: pending, own: asked } = await questionsHere(ctx), { received, sent: between } = requests ?? await requestsHere(ctx)
  const out: Waits = { proposals: proposals.map((s) => ({ id: s['submission_id'], title: s['title'] ?? '', kind: s['kind'], change: s['purpose'] === 'change' })), checks: [], approvals: [], later: 0, own: [], mine: [], failed: [], undecided: [], questions, pending, asked, requests: received, sent: between, held: [], corrected: [] }
  for (const s of sent) {
    const x = { title: s['title'] ?? '', id: s['submission_id'] }, against = s['kind'] === 'knowledge' && !s['base_revision'] && await theirsToSettle(ctx, x.id)
    if (against) out.mine.push({ ...x, kind: s['kind'], against }); else out.own.push(x)
  }
  for (const v of await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.title, v.kind, EXISTS (SELECT 1 FROM submissions p WHERE p.org_id=v.org_id AND p.asset_id=v.asset_id AND p.base_revision=v.revision AND p.content ? 'stops_base'
      AND (p.submission_id=ANY($3) OR $4 AND p.status='accepted' AND EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=p.org_id AND n.asset_id=p.asset_id AND n.revision=p.result_revision AND n.status='candidate'))) AS corrected FROM asset_versions v JOIN assets s ON s.org_id=v.org_id AND s.asset_id=v.asset_id WHERE v.org_id=app_org() AND v.status='verified' AND v.held_at IS NOT NULL AND v.scope='org'
        AND (v.author_id=$1 OR s.maintainer_id=$1 OR $2) AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='verified') ORDER BY v.held_at, v.asset_id`, [ctx.user.id, ctx.org.permissions.has('owner'), proposals.map((s) => s['submission_id']), isKeeper(ctx)])) { const ref = `${v['asset_id']}@${v['revision']}`; if (v['corrected']) out.corrected.push(ref); else out.held.push({ ref, title: v['title'], kind: v['kind'] }) }
  // Asked at every lookup until there is something to say, and most people have nothing here: first the versions they may have to do with at all, then what asset_access says of those.
  const near = await ctx.tx.rows(`SELECT v.asset_id, v.revision FROM asset_versions v WHERE v.org_id=app_org() AND v.status='candidate' AND ($2 OR v.author_id=$1 OR EXISTS (SELECT 1 FROM grants g WHERE g.org_id=v.org_id AND g.asset_id=v.asset_id AND g.user_id=$1 AND g.status='active' AND 'review'=ANY(g.actions)))
    AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='verified')`, [ctx.user.id, isKeeper(ctx)])
  if (!near.length) return out
  // `unjudged` is what yetToJudge() says of a version by itself. Of one that needs others, whose parts this person may have written, it is asked below.
  const rows = await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.title, v.kind, v.created_at, v.author_id=$1 AS mine, EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_type='asset' AND r.target_id=v.asset_id AND r.target_rev=v.revision) AS judged,
      v.author_id=$1 AND (EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision) OR EXISTS (SELECT 1 FROM submissions p WHERE p.org_id=v.org_id AND p.asset_id=v.asset_id AND p.base_revision>=v.revision AND p.status='submitted')) AS gone_on, ($6 OR s.maintainer_id=$1 OR $7 AND ${OTHERS_DECIDE('v.asset_id', 'v.author_id', 'v.scope')}) AS theirs,
      EXISTS (SELECT 1 FROM issues i WHERE i.org_id=v.org_id AND i.target_type='asset' AND i.target_id=v.asset_id AND i.target_rev=v.revision AND i.issue_type='conflict' AND i.status<>'closed') AS contradicted,
      NOT EXISTS (SELECT 1 FROM adjudications j WHERE j.org_id=v.org_id AND j.target_type='asset' AND j.target_id=v.asset_id AND j.target_rev=v.revision AND j.adjudicator_id=$1)
        AND (NOT EXISTS (SELECT 1 FROM reviews r WHERE r.org_id=v.org_id AND r.target_type='asset' AND r.target_id=v.asset_id AND r.target_rev=v.revision AND r.reviewer_id=$1 AND r.reviewer_kind='human' AND r.verdict<>'not_run') OR EXISTS (SELECT 1 FROM open_cases($1,'asset',v.asset_id,v.revision))) AS unjudged,
      EXISTS (SELECT 1 FROM links l WHERE l.org_id=v.org_id AND l.src_type='asset' AND l.src_id=v.asset_id AND l.src_rev=v.revision AND l.requirement='required') AS linked
    FROM unnest($4::text[],$5::int[]) AS c(i,r) JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=c.i AND v.revision=c.r JOIN assets s ON s.org_id=v.org_id AND s.asset_id=v.asset_id
    CROSS JOIN LATERAL (SELECT * FROM asset_access($1,$2,$3) x WHERE x.asset_id=v.asset_id AND x.revision=v.revision) a WHERE a.can_read AND (a.can_review OR v.author_id=$1) ORDER BY v.created_at, v.asset_id, v.revision`,
  [...accessParams(ctx), near.map((n) => n['asset_id']), near.map((n) => n['revision']), ctx.org.permissions.has('owner'), isKeeper(ctx)])
  const nodeOf = (v: Row): Node => ({ type: 'asset', id: v['asset_id'], revision: v['revision'] }), open = await unjudged(ctx, rows.filter((v) => !v['mine'] && v['unjudged'] && v['linked']).map(nodeOf))
  const told = await toldAuthor(ctx, rows.filter((v) => v['mine'] && (!brief || v['judged'] || daysWaited(v['created_at'], ctx.now) >= TELL_AFTER_DAYS)).map(nodeOf)), rest: { node: Node; item: Item }[] = []
  let looked = 0
  for (const v of rows) {
    const node = nodeOf(v), item: Item = { ref: `${node.id}@${node.revision}`, title: v['title'], kind: v['kind'] }
    if (v['mine']) {
      const about = told.get(nodeRef(node))
      if (about?.status !== 'failed') out.own.push({ title: item.title, ref: item.ref, ...(about ? { told: about } : {}) })
      else if (!v['gone_on']) out.failed.push({ title: item.title, ref: item.ref, told: about })
    } else if (v['contradicted']) continue
    else if (v['unjudged'] && (!v['linked'] || open.has(nodeRef(node)))) { const waited = daysWaited(v['created_at'], ctx.now); out.checks.push(waited >= REMIND_AFTER_DAYS ? { ...item, waited } : item) }
    else if (v['theirs'] && looked++ >= most) out.later++
    else if (v['theirs']) { if (await mayApprove(ctx, item.ref)) out.approvals.push(item); else rest.push({ node, item }) }
  }
  // Judged by them and not ready. While others have yet to judge it, it waits for those, and nothing is said. One that did not pass waits for its author.
  const others = await askedAbout(ctx, rest.map((x) => x.node)), done = rest.filter((x) => !others.get(nodeRef(x.node))?.left.length), came = await verdicts(ctx.tx, done.map((x) => x.node))
  for (const { node, item } of done) { const verdict = came.get(nodeRef(node)); if (verdict !== 'failed') out.undecided.push({ ...item, open: verdict !== 'passed' }) }
  return out
}

/**
 * SQL on submissions `s` of the person $1: what became of their own proposals, `v` being the version that came of one. `stopped`: approved once, not in force now. The page, the
 * notice and the repeated commit_share all ask here. The content of a rejected one is gone, title included.
 */
export const becameSql = (where: string): string => `SELECT s.submission_id AS id, CASE WHEN v.proven_at IS NOT NULL THEN 'proven' WHEN v.confirmed_by=s.submitter_id THEN 'confirmed' WHEN v.confirmed_by IS NOT NULL OR v.first_use_at IS NOT NULL AND v.author_id<>s.submitter_id THEN 'taken_over' WHEN v.first_use_at IS NOT NULL THEN 'in_use' WHEN v.verified_at IS NOT NULL THEN 'approved' ELSE s.status END AS became, v.asset_id||'@'||v.revision AS ref, coalesce(v.status,'')<>'verified' AS stopped, coalesce(s.content->>'title',v.title) AS title, s.kind, s.reason,
    ${daySql('s.submitted_at')} AS sent, greatest(s.resolved_at,v.verified_at,v.proven_at) AS at
  FROM submissions s LEFT JOIN asset_versions v ON v.org_id=s.org_id AND v.asset_id=s.asset_id AND v.revision=s.result_revision WHERE s.org_id=app_org() AND s.submitter_id=$1 AND ${where}`
/** Not put in force by $1, who sent it. Another one with the same words may have been. */
const NOT_THEIRS = '(v.first_use_at IS NULL OR v.confirmed_by<>$1 OR v.author_id<>$1)'
/** Decided by somebody else since $3, and nothing that this session may not see, by $2. */
const DECIDED = `($2 OR s.audience='org') AND (v.verified_at>$3 AND ${NOT_THEIRS} OR v.proven_at>$3 OR s.status IN ('accepted','returned','rejected') AND s.resolved_at>$3 AND s.resolved_by<>$1)`
export const becameSince = (ctx: Ctx, since: Date): Promise<Row[]> => ctx.tx.rows(`${becameSql(DECIDED)} ORDER BY at DESC, id`, [ctx.user.id, ctx.org.trusted, since])
export interface Outcome { id: string; /** The version that came of it. */ ref: string | null; became: 'returned' | 'rejected' | 'approved' | 'taken_over' | 'proven'; stopped: boolean; title: string | null; kind: string; reason: string | null; sent: string }
/** For how many days the page says what was decided, and for how many it keeps one that was sent back and so waits for the person. */
export const DECIDED_DAYS = 7, RETURNED_DAYS = 30
/**
 * What ended without this person: a version they wrote that somebody else stopped, and a fact they look after whose known last day has passed. Only while nothing of it is in force and nobody has handed in or written a next one:
 * they are the one who can put it right. Of a stop for a leak or for its rights nothing is said, and nothing of a table or long text that colleagues share: there is none to hand in again. `mark` only goes up with a later end.
 */
export interface Over { ref: string; title: string; how: 'stopped' | 'over'; why: string | null; mark: number }
export const overHere = async (ctx: Ctx): Promise<Over[]> => (await ctx.tx.rows(`SELECT v.asset_id||'@'||v.revision AS ref, v.title, CASE v.status WHEN 'suspended' THEN 'stopped' ELSE 'over' END AS how, z.why, coalesce(z.id,0)::int AS mark
  FROM asset_versions v JOIN assets s ON s.org_id=v.org_id AND s.asset_id=v.asset_id LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision LEFT JOIN ${LAST_STOP} ON v.status='suspended'
  WHERE v.org_id=app_org() AND v.verified_at IS NOT NULL AND v.scope='org' AND (d.details ? 'document') IS NOT TRUE AND (v.status='suspended' AND v.author_id=$1 AND z.actor<>$1 AND z.reason<>ALL($2) AND z.at>$3 AND NOT (z.swapped AND ${NEVER_BEGAN('v')})
      OR v.status='verified' AND v.kind='knowledge' AND coalesce(s.maintainer_id,v.author_id)=$1 AND ${ITS_END}<=$5 AND ${ITS_END}>$4)
    AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision<>v.revision AND (n.status='verified' OR n.revision>v.revision AND n.status='candidate'))
    AND NOT EXISTS (SELECT 1 FROM submissions p WHERE p.org_id=v.org_id AND p.asset_id=v.asset_id AND p.status='submitted') ORDER BY 1`,
[ctx.user.id, UNTOLD, new Date(ctx.now.getTime() - RETURNED_DAYS * 86_400_000), new Date(ctx.now.getTime() - DECIDED_DAYS * 86_400_000), ctx.now])).map((r) => ({ ...r, title: plainTitle(r['title']) }) as Over)
/** For the page: what was sent back stands first, unless the person took it back or sent the same thing again since. Then the rest of the last days, newest first. One that was only accepted is not here: it stands with what waits, or with what did not pass its check. */
export async function becameHere(ctx: Ctx): Promise<Outcome[]> {
  const ago = (days: number) => new Date(ctx.now.getTime() - days * 86_400_000)
  const rows = await ctx.tx.rows(`${becameSql(`${DECIDED} AND (s.status='returned' AND NOT EXISTS (SELECT 1 FROM submissions n WHERE n.org_id=s.org_id AND n.submitter_id=s.submitter_id AND n.submitted_at>s.resolved_at
      AND (s.base_revision>0 AND n.asset_id=s.asset_id OR n.content->>'title'=s.content->>'title')) OR s.status='rejected' AND s.resolved_at>$4 OR v.verified_at>$4 AND ${NOT_THEIRS} OR v.proven_at>$4)`)} ORDER BY s.status='returned' DESC, at DESC, id`, [ctx.user.id, ctx.org.trusted, ago(RETURNED_DAYS), ago(DECIDED_DAYS)])
  return rows.map((r) => ({ id: r['id'], ref: r['ref'], became: r['became'], stopped: r['became'] !== 'returned' && r['became'] !== 'rejected' && r['stopped'], title: r['title'], kind: r['kind'], reason: r['reason'], sent: r['sent'] }))
}

/** `refs`: of a contradiction, both sides as far as this person may see them: it is one thing to decide, whichever side it is opened from. */
export interface Report { id: string; ref: string; refs: string[]; title: string | null; issue_type: string; severity: string; status: string; day: string }
/** SQL on issues `i`: they are for owners, by $4, and for whoever maintains what they are about, as maintains() says. */
const THEIRS = `($4 OR CASE i.target_type WHEN 'asset' THEN EXISTS (SELECT 1 FROM assets s WHERE s.org_id=i.org_id AND s.asset_id=i.target_id AND s.maintainer_id=$1)
  ELSE EXISTS (SELECT 1 FROM capabilities c WHERE c.org_id=i.org_id AND c.maintainer_id=$1 AND c.capability_id=CASE i.target_type WHEN 'delivery' THEN (SELECT d.capability_id FROM delivery_versions d WHERE d.org_id=i.org_id AND d.delivery_variant_id=i.target_id AND d.revision=i.target_rev) ELSE i.target_id END) END)`
/** Open reports about what this person maintains, critical ones first. Of a version they still have to check nothing is said: that somebody found a fault would come before their own opinion. A form of delivery may be in use without ever being judged, so its reports are always there. Only the page asks, not every lookup. */
export async function reportsHere(ctx: Ctx): Promise<Report[]> {
  if (!isKeeper(ctx)) return []
  const rows = await ctx.tx.rows(`SELECT i.*, ${daySql('i.created_at')} AS day, coalesce(a.title,c.title) AS title FROM issues i JOIN visible_targets($1,$2,$3) v ON v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev
    LEFT JOIN asset_versions a ON a.org_id=i.org_id AND i.target_type='asset' AND a.asset_id=i.target_id AND a.revision=i.target_rev LEFT JOIN capability_versions c ON c.org_id=i.org_id AND i.target_type='capability' AND c.capability_id=i.target_id AND c.revision=i.target_rev
    WHERE i.org_id=app_org() AND i.status<>'closed' AND ${THEIRS} ORDER BY i.severity='critical' DESC, i.created_at, i.issue_id`, [...accessParams(ctx), ctx.org.permissions.has('owner')])
  const nodeOf = (i: Row): Node => ({ type: i['target_type'], id: i['target_id'], revision: i['target_rev'] }), open = await unjudged(ctx, [...new Map(rows.filter((i) => i['target_type'] !== 'delivery').map((i) => [nodeRef(nodeOf(i)), nodeOf(i)])).values()])
  const pairs = new Map((rows.some((i) => i['issue_type'] === 'conflict') ? await ctx.tx.rows(`SELECT i.trait, array_agg('asset:'||v.asset_id||'@'||v.revision ORDER BY v.created_at, v.asset_id) AS refs, array_agg(v.title ORDER BY v.created_at, v.asset_id) AS titles FROM issues i JOIN asset_access($1,$2,$3) a ON a.asset_id=i.target_id AND a.revision=i.target_rev AND a.can_see
    JOIN asset_versions v ON v.org_id=i.org_id AND v.asset_id=i.target_id AND v.revision=i.target_rev WHERE i.org_id=app_org() AND i.issue_type='conflict' AND i.target_type='asset' AND i.status<>'closed' AND i.trait=ANY($4) GROUP BY i.trait`, [...accessParams(ctx), rows.flatMap((i) => (i['issue_type'] === 'conflict' ? [i['trait']] : []))]) : []).map((p) => [p['trait'] as string, p]))
  // By the older side wherever they see to both. That two pieces disagree is nobody's opinion of either, and a check is not asked for before it is settled: so it is told also to those who have yet to check one.
  const first = (i: Row): boolean => { const refs: string[] = pairs.get(i['trait'])?.['refs'] ?? []; return i['issue_type'] !== 'conflict' || !rows.some((o) => o['issue_type'] === 'conflict' && o['trait'] === i['trait'] && refs.indexOf(nodeRef(nodeOf(o))) < refs.indexOf(nodeRef(nodeOf(i)))) }
  return rows.filter((i) => (i['issue_type'] === 'conflict' ? first(i) : !open.has(nodeRef(nodeOf(i))))).map((i) => ({ id: i['issue_id'], ref: nodeRef(nodeOf(i)), refs: i['issue_type'] === 'conflict' ? pairs.get(i['trait'])?.['refs'] ?? [nodeRef(nodeOf(i))] : [nodeRef(nodeOf(i))], title: i['issue_type'] === 'conflict' && pairs.get(i['trait'])?.['titles'].map(plainTitle).join(' / ') || i['title'], issue_type: i['issue_type'], severity: i['severity'], status: i['status'], day: i['day'] }))
}
