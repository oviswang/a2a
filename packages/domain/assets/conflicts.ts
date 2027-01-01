/** Contradicting knowledge: same scope, overlapping conditions and dates, different statement. */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { refuseWhenPaused } from '#core/stop.ts'
import { lockGraph } from '../capabilities/graph.ts'
import { beijing, digestOf, doUrl, newId, type Json } from '#core/util.ts'
import { accessParams, assetVersion, maintains, rightsNarrowed } from '../access.ts'
import type { Job } from '../worker.ts'
import { refuseUnsafe } from './checks.ts'
import { REF, array, bodyFor, fixedRef, input, refOf, text, type Obj, type Version } from './common.ts'
import { askOrGoOn, digestNow, holdYes, marked, noteYes, onlyOnPage, SAID, shownAs, talks, type Before, type Said } from './in-chat.ts'
import { fromWhen, holdsToday, inForce, LAST_STOP, lostAgainst, noteStop, startsOn, TAKE_BACK } from './stop.ts'
import { HELD, settleDoubt } from './first-use.ts'
import { PAST_WORDS } from './stop-words.ts'
import { confirmedAs } from './confirmed.ts'
import { mayStart, startAccepted } from './start.ts'
import { contradicting, covers, pairsOver, REPLACED, type Fact } from './facts.ts'

const LESS = '停用的那一份还管到一些留下的这一份没有管到的工作、语言、市场或时间。在那些情况下，这两份都不再适用。'
/** Where one of two takes the place of the other and they do not hold for the same: for what each of them does, and that something is left without a rule. */
export function narrower(stays: Fact, ends: Fact): { stays?: Record<string, Json>; ends?: Record<string, Json>; less?: string } {
  const whole = covers(stays, ends); if (whole && covers(ends, stays)) return {}
  const limits = (f: Fact): Record<string, Json> => ({ 适用范围: f.applicability as Json, ...(f.details?.['valid_until'] ? { 有效期至: beijing(f.details['valid_until']) } : {}) })
  return { stays: limits(stays), ends: limits(ends), ...(whole ? {} : { less: LESS }) }
}
export const factOf = (ctx: Ctx, v: Version): Fact => { const { payload, details } = bodyFor(ctx, v) as unknown as Pick<Fact, 'payload' | 'details'>; return { asset_id: v['asset_id'], payload, details, applicability: v['applicability'] } }
export const replacedAmong = async (ctx: Ctx, refs: string[]): Promise<Set<string>> => new Set((refs.length ? await ctx.tx.rows(`SELECT v.asset_id, v.revision FROM asset_versions v WHERE v.org_id=app_org() AND v.asset_id||'@'||v.revision=ANY($1) AND ${REPLACED('v', '$2')}`, [refs, ctx.now]) : []).map(refOf))
/** The one rule in force that a new one contradicts, where this person looks after it. `ends`: with it every earlier version of it that was replaced and never stopped, for that speaks against the new one just the same. */
export interface Against { v: Version; ends: string[] }
export async function onlyAgainst(ctx: Ctx, f: Fact): Promise<Against | undefined> {
  // One that holds only from a later day would leave nobody with a rule until then.
  if (startsOn(ctx, 'knowledge', f.payload) !== null) return undefined
  const refs = (await contradicting(ctx, f)).map(fixedRef), at = refs.at(-1); if (!at || refs.some((r) => r.id !== at.id) || !await maintains(ctx, 'asset', at.id)) return undefined
  const v = await assetVersion(ctx, at.id, at.revision, 'can_see'), before = await replacedAmong(ctx, refs.slice(0, -1).map((r) => `${r.id}@${r.revision}`))
  if (v['status'] !== 'verified' || v['scope'] !== 'org' || !v.access.can_read || before.size !== refs.length - 1 || startsOn(ctx, 'knowledge', v['payload']) !== null || (await replacedAmong(ctx, [refOf(v)])).size || await marked(ctx, at.id)) return undefined
  return { v, ends: [refOf(v), ...[...refs].reverse().slice(1).map((r) => `${r.id}@${r.revision}`)] }
}

/** What the person reads of the rule that ends with the same yes or press, wherever a new one takes its place. `far`: for what each of the two holds, where that is not the same. */
export function takesPlaceOf(ctx: Ctx, f: Fact, { v, ends }: Against): { now: Record<string, Json>; note: string; less?: string; stops: string | string[]; past: string; far: ReturnType<typeof narrower> } {
  const far = narrower(f, factOf(ctx, v))
  return { now: { ...shownAs('knowledge', { title: v['title'], ...bodyFor(ctx, v) }, refOf(v)), ...far.ends }, note: '两份说法不同，只能留一份。', ...(far.less ? { less: far.less } : {}), stops: ends.length > 1 ? ends : refOf(v), past: PAST_WORDS.look_again, far }
}

/** Opens one issue on each side, or takes up the ones this pair already has. The caller holds the knowledge lock. asset_access treats an open one as "not usable" from this transaction on. */
export async function openConflictIssues(ctx: Ctx, ref: string, others: string[]): Promise<{ with: string; issue_ids: string[] }[]> {
  const out = []
  for (const other of others) {
    const trait = digestOf([ref, other].sort()), issue_ids: string[] = []
    for (const side of [ref, other]) {
      const t = fixedRef(side)
      const id = (await ctx.tx.one(`INSERT INTO issues(org_id,issue_id,target_type,target_id,target_rev,issue_type,trait,severity,created_at,updated_at) VALUES ($1,$2,'asset',$3,$4,'conflict',$5,'normal',$6,$6)
        ON CONFLICT (org_id,target_type,target_id,target_rev,env_id,issue_type,trait) DO UPDATE SET status=CASE WHEN issues.status='closed' THEN 'reopened' ELSE issues.status END, updated_at=$6 RETURNING issue_id`, [ctx.org.id, newId('issue'), t.id, t.revision, trait, ctx.now]))!['issue_id'] as string
      await ctx.enqueue('impact.rebuild', `${side}:${id}:${ctx.now.getTime()}`, { cause: 'conflict', ref: side })
      issue_ids.push(id)
    }
    out.push({ with: other, issue_ids })
  }
  return out
}

const MOST_READ = 200
/** What colleagues read of a reason: one line. The whole of it stays with the contradiction. */
const inBrief = (reason = ''): string | null => { const line = reason.replace(/\s+/g, ' ').trim(), all = [...line]; return line.length < 2 ? null : line.length <= MOST_READ ? line : `${all.slice(0, Math.min(all.length, MOST_READ / 2 - 1)).join('')}…` }
/** Ends the ones that lost against another, and with them every contradiction that they were part of: a stopped one contradicts nobody. The caller holds the lock of the graph. */
export async function endAgainst(ctx: Ctx, refs: string[], reason?: string): Promise<void> {
  for (const ref of refs) {
    // One that had ended before keeps what was said of it then.
    if (!await ctx.tx.run(`UPDATE asset_versions SET status='suspended' WHERE org_id=$1 AND asset_id||'@'||revision=$2 AND status<>'suspended'`, [ctx.org.id, ref])) continue
    const { id, revision } = fixedRef(ref)
    // The other one was the rule all along, so whoever worked by this one may want to look at that again.
    await noteStop(ctx, id, revision, 'conflict', { why: inBrief(reason), past_work: 'look_again' })
    await rightsNarrowed(ctx, 'conflict_resolved', ref)
    await settleDoubt(ctx, id, revision)
  }
  await closeConflicts(ctx, refs, reason)
}
const closePairs = (ctx: Pick<Ctx, 'tx' | 'now'>, traits: string[], reason: string | null): Promise<unknown> => ctx.tx.run(`UPDATE issues SET status='closed', resolution=$2, updated_at=$3 WHERE org_id=app_org() AND issue_type='conflict' AND status<>'closed' AND trait=ANY($1)`, [traits, reason, ctx.now])
/** Every contradiction that one of these was part of is over. The caller holds the lock of the graph. */
export async function closeConflicts(ctx: Ctx, refs: string[], reason?: string): Promise<void> {
  const open = await ctx.tx.rows(`SELECT i.trait FROM issues i JOIN unnest($1::text[]) r ON i.target_id||'@'||i.target_rev=r WHERE i.org_id=app_org() AND i.issue_type='conflict' AND i.status<>'closed'`, [refs])
  if (open.length) await closePairs(ctx, open.map((i) => i['trait']), reason ?? null)
}
/** Once a later version of this one is in force: what only the ones before it contradicted is over (`pairsOver`), and what that held up is free again. None of them is stopped by it: work under way with one goes on as with any that was replaced. The caller holds the lock of the graph. */
export async function settleBefore(ctx: Ctx, id: string): Promise<void> {
  const over = await pairsOver(ctx, id); if (!over.length) return
  await closePairs(ctx, over.map((p) => p.trait), null)
  await ctx.enqueue('impact.rebuild', `${id}:settled:${ctx.requestId}`, {})
}
/** The same in the background for all of them: for a version that was planned and has begun since, and for what an older service left open. */
export async function settleOver(ctx: Pick<Job, 'tx' | 'now' | 'org'>): Promise<void> {
  if (!(await pairsOver(ctx)).length) return
  await ctx.tx.lock(`links:${ctx.org}`)      // as lockGraph does
  await closePairs(ctx, (await pairsOver(ctx)).map((p) => p.trait), null)
}
interface Choice extends Said { issue_ids: string[]; keep_ref: string; reason?: string; approval_first?: boolean }
const STEP = 'resolve_conflict'
const pageOf = (i: Record<string, unknown>): string => { const id = Array.isArray(i['issue_ids']) ? i['issue_ids'][0] : null; return typeof id === 'string' && /^\w{1,80}$/.test(id) ? `report/${id}` : '' }
/** Where the one that lost was never in force, the way back is to say the right thing again. */
const UNDO = '选错了，本人随时说一声就行：把对的内容用 prepare_share 留在留下的这一份上，带上 stops_base。'
const ON_PAGE = '这一处矛盾要在网页上看过两份内容以后决定。', TO_CHECK = '留下的这一份还要先检查和批准。', STILL = '它和别的内容还有矛盾。那一处也处理好以后，才能用。'
export const OVER = '这个版本已经不在使用中。'
/** Whether the one that stays stands against something else as well, once these have ended: then nobody can use it yet. */
const stillAgainst = async (ctx: Ctx, ref: string, ends: string[]): Promise<boolean> => !!await ctx.tx.one(`SELECT 1 FROM issues i JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait AND o.issue_type='conflict' AND o.issue_id<>i.issue_id WHERE i.org_id=app_org() AND i.issue_type='conflict' AND i.status<>'closed' AND i.target_type='asset' AND i.target_id||'@'||i.target_rev=$1 AND o.target_id||'@'||o.target_rev<>ALL($2) LIMIT 1`, [ref, ends])
/** What the person decides here with a yes: both sides next to each other, and what becomes of the one that is not kept. Undefined: they cannot read both, may not keep this one, more than two are concerned, or one of them is for the page whatever was agreed to. */
async function look(ctx: Ctx, i: Choice): Promise<Before & { ends: string[] } | undefined> {
  const all: Side[][] = [], { also } = await matter(ctx, i.issue_ids[0]!)
  for (const id of i.issue_ids) { const s = await sidesOf(ctx, id, also); if (!s) return undefined; all.push(s) }
  const pairs = new Set(all.map((s) => s.map((x) => x.ref).sort().join()))
  const keep = all[0]?.find((s) => s.ref === i.keep_ref && s.mine), other = all[0]?.find((s) => s.ref !== i.keep_ref); if (pairs.size !== 1 || !keep || !other) return undefined
  const k = fixedRef(keep.ref), v = await assetVersion(ctx, k.id, k.revision, 'can_see'), starts = keep.starts && !i.approval_first, waits = v['status'] === 'candidate' && !starts
  const o = fixedRef(other.ref), against = await assetVersion(ctx, o.id, o.revision, 'can_see'); if (await marked(ctx, o.id) || await onlyOnPage(ctx, v as never, v['status'] === 'candidate' ? undefined : v)) return undefined
  const ends = [other.ref, ...othersOf(also, keep.ref)], ended = against['status'] === 'suspended', still = await stillAgainst(ctx, keep.ref, ends), far = v.access.can_read && against.access.can_read ? narrower(factOf(ctx, v), factOf(ctx, against)) : {}
  const side = (s: Side, versions: string[], more: Record<string, Json> = {}) => ({ 版本: versions.length > 1 ? versions : s.ref, 标题: s.title, ...(s.says ? { 内容: s.says } : {}), ...more }), digests = [v['digest'], against['digest']], told = inBrief(i.reason)
  return { ends, bound: [[...i.issue_ids].sort(), ends, digests, v['status'], !!i.approval_first, i.reason ?? null], preview: {
    留下: side(keep, [keep.ref], far.stays), [ended ? '已经停用的' : '同时停用']: side(other, ends, far.ends), ...(far.less ? { 提醒: far.less } : {}), ...(i.reason ? { 告诉同事: told, ...(told?.endsWith('…') ? { 全部理由: i.reason } : {}) } : {}), 什么时候能用: v['held_at'] ? `${still ? STILL : ''}${HELD}` : still ? `${STILL}${i.approval_first ? TO_CHECK : ''}` : waits ? TO_CHECK : fromWhen(startsOn(ctx, v['kind'], v['payload']), !!await holdsToday(ctx, v)), ...(ended ? {} : { 以前的工作: PAST_WORDS.look_again }), ...(starts ? { 同事会看到: confirmedAs(v['author_id'] === ctx.user.id) } : {}),
  } as Record<string, Json> }
}
/** For an agent that lists what waits: each side this person may keep, with what its yes would be for. */
export async function settleInChat(ctx: Ctx, issue: string): Promise<{ input: Record<string, Json>; digest: string; preview: Before['preview'] }[]> {
  const out = [], { about, also } = await matter(ctx, issue)
  for (const s of await sidesOf(ctx, about, also) ?? []) { const input = { issue_ids: [about], keep_ref: s.ref }, x = s.mine ? await look(ctx, input) : undefined; if (x) out.push({ input, digest: digestNow(ctx, STEP, x), preview: x.preview }) }
  return out
}
/** The same choice said again once it was made, for whoever may make it and may see what lost: what holds now, and nothing is done twice. */
async function settled(ctx: Ctx, i: Choice): Promise<{ kept: string; suspended: string[]; usable: boolean } | undefined> {
  const { id, revision } = fixedRef(i.keep_ref), lost = await ctx.tx.rows(`SELECT x.issue_id, v.asset_id, v.revision FROM issues x JOIN issues k ON k.org_id=x.org_id AND k.trait=x.trait AND k.issue_type='conflict' AND k.target_type='asset' AND k.target_id||'@'||k.target_rev=$2 JOIN issues o ON o.org_id=x.org_id AND o.trait=x.trait AND o.issue_type='conflict' AND o.issue_id<>k.issue_id AND o.target_type='asset'
      JOIN asset_versions v ON v.org_id=o.org_id AND v.asset_id=o.target_id AND v.revision=o.target_rev AND v.status='suspended' JOIN ${LAST_STOP} ON z.reason='conflict' WHERE x.org_id=app_org() AND x.issue_type='conflict' AND x.status='closed' AND x.issue_id=ANY($1)`, [i.issue_ids, i.keep_ref])
  if (new Set(lost.map((l) => l['issue_id'])).size !== new Set(i.issue_ids).size || !await maintains(ctx, 'asset', id)) return undefined
  for (const l of lost) await assetVersion(ctx, l['asset_id'], l['revision'], 'can_see')
  return { kept: i.keep_ref, suspended: [...new Set(lost.map(refOf))], usable: (await assetVersion(ctx, id, revision, 'can_see')).access.usable }
}
const resolve = defineOp<Choice, unknown>({
  name: STEP, title: '处理相互矛盾的依据', scope: 'org', allow: ['maintainer', 'owner'], sensitive: true, byYes: true, nothingDone: ['yes_in_chat'], write: true, page: pageOf,
  description: 'Use after a maintainer has read both sides of a contradiction (get_version shows them under conflicts) and decided which one holds. Keeps keep_ref, which must be an asset this person maintains unless they are an owner, suspends the contradicting versions, and closes these issues. Whatever requires a suspended one stops, and checks measured by a suspended standard stop counting. People who used a suspended one read the start of the reason, if there is one. A kept fact or rule that was not in force yet takes effect with the same press, marked as confirmed by this person alone. yes_in_chat: nothing is done yet; do as next says. With approval_first, and where a contract, a promise or anything else needs it, it still waits for its check and approval.',
  input: input({ issue_ids: { ...array(text(80)), minItems: 1 }, keep_ref: REF, reason: text(1000), approval_first: { type: 'boolean', description: 'true if the person wants it checked and approved before it takes effect.' }, ...SAID }, ['issue_ids', 'keep_ref']),
  handler: async (ctx, i) => {
    refuseUnsafe(ctx, { reason: i.reason })
    const inChat = talks(ctx, i)
    if (inChat) await holdYes(ctx)
    await lockGraph(ctx)      // before the other lock, as in accept.ts
    await ctx.tx.lock(`knowledge:${ctx.org.id}`)
    await refuseWhenPaused(ctx.tx, ctx.org.id)      // an owner may have done that while this waited
    const keep = fixedRef(i.keep_ref)
    if ((await assetVersion(ctx, keep.id, keep.revision, 'can_see'))['status'] === 'suspended') return fail('CONFLICT', OVER)      // keeping it would not bring it back
    const sides = await ctx.tx.rows(
      `SELECT target_id AS asset_id, target_rev AS revision, trait FROM issues WHERE org_id=$1 AND issue_type='conflict' AND target_type='asset' AND status<>'closed'
       AND trait IN (SELECT trait FROM issues WHERE org_id=$1 AND issue_id=ANY($2) AND issue_type='conflict' AND status<>'closed') FOR UPDATE`, [ctx.org.id, i.issue_ids])
    const known = await ctx.tx.one(`SELECT count(*)::int AS n FROM issues WHERE org_id=$1 AND issue_id=ANY($2) AND issue_type='conflict' AND status<>'closed'`, [ctx.org.id, i.issue_ids])
    if (known!['n'] !== i.issue_ids.length) return await settled(ctx, i) ?? notFound()
    const kept = new Set(sides.filter((s) => refOf(s) === i.keep_ref).map((s) => s['trait']))
    if (sides.some((s) => !kept.has(s['trait']))) return fail('INVALID', '保留的版本必须是每一处冲突的其中一方。')
    if (!(await maintains(ctx, 'asset', keep.id))) return fail('FORBIDDEN', '只有要保留的那一份的维护人或组织所有者可以这样决定。')   // it makes that version usable again
    const losers = sides.filter((s) => refOf(s) !== i.keep_ref)
    for (const l of losers) await assetVersion(ctx, l['asset_id'], l['revision'], 'can_see')    // decide only on what you can read
    if ((await pairsOver(ctx, keep.id)).some((p) => p.old === i.keep_ref && kept.has(p.trait))) return fail('CONFLICT', OVER)
    let suspended = [...new Set(losers.map(refOf))]
    if (inChat) {
      // Nobody decides in a conversation on a side that they cannot be shown there.
      const url = doUrl(ctx.env, pageOf({ ...i })), x = await look(ctx, i) ?? fail('CONFIRMATION_REQUIRED', ON_PAGE, { page: url }), asks = await askOrGoOn(ctx, STEP, i, x, url); if (asks) return asks
      suspended = x.ends
    }
    await endAgainst(ctx, suspended, i.reason)
    const own = (await assetVersion(ctx, keep.id, keep.revision, 'can_see'))['author_id'] === ctx.user.id, started = i.approval_first ? undefined : await startAccepted(ctx, keep.id, keep.revision, inChat); if (started) await settleBefore(ctx, keep.id)
    const back = inChat ? await lostAgainst(ctx, i.keep_ref) : null
    if (inChat) await noteYes(ctx, 'settled', i.keep_ref, suspended)
    await ctx.audit('conflict.resolved', i.keep_ref, { issues: i.issue_ids })
    const standard = await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=$1 AND kind='judgment' AND asset_id||'@'||revision=ANY($2) LIMIT 1`, [ctx.org.id, suspended])
    return { kept: i.keep_ref, suspended, usable: (await assetVersion(ctx, keep.id, keep.revision, 'can_see')).access.usable, ...(standard || started ? { notice: [...(started ? [(await inForce(ctx, i.keep_ref, confirmedAs(own))).notice] : []), ...(standard ? ['已停用的标准不再作数：用它做过的检查不再计入，受影响的版本要按有效的标准重新检查。'] : [])].join('') } : {}), ...(inChat ? { next: back ? TAKE_BACK(back) : UNDO } : {}) }
  },
})
/** Both sides of the open contradiction that this issue is about, for the page where it is decided. `mine`: this person may keep it, which nobody can once it was stopped or a later version has done away with what it said. `starts`: it is not in force yet, and the same press puts it there. Undefined: it is over, or they cannot read both and so cannot decide. */
export interface Side { ref: string; title: string; says: string | null; mine: boolean; starts: boolean }
/** One open contradiction between two things. `old`: of a version that was replaced since, although nothing stopped it. */
interface Pair { issue: string; trait: string; a: string; b: string; old: boolean }
const othersOf = (also: Pair[], ref: string): string[] => also.flatMap((p) => (p.a === ref ? [p.b] : p.b === ref ? [p.a] : []))
/** What this contradiction comes to in a conversation, where a rule that was changed in between is a part of it: the version that people go by now is what is decided about, and its earlier ones go with it. */
async function matter(ctx: Ctx, issue: string): Promise<{ about: string; also: Pair[] }> {
  const open = (i: string) => `${i}.issue_type='conflict' AND ${i}.target_type='asset' AND ${i}.status<>'closed'`, pairs = (await ctx.tx.rows(`SELECT DISTINCT ON (i.trait) i.issue_id AS issue, i.trait, i.target_id||'@'||i.target_rev AS a, o.target_id||'@'||o.target_rev AS b, ${REPLACED('v', '$2')} OR ${REPLACED('w', '$2')} AS old
    FROM issues x JOIN issues y ON y.org_id=x.org_id AND y.trait=x.trait AND y.target_id<>x.target_id AND ${open('y')} JOIN issues i ON i.org_id=x.org_id AND i.target_id=x.target_id AND ${open('i')} JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait AND o.target_id=y.target_id AND ${open('o')}
      JOIN asset_versions v ON v.org_id=i.org_id AND v.asset_id=i.target_id AND v.revision=i.target_rev JOIN asset_versions w ON w.org_id=o.org_id AND w.asset_id=o.target_id AND w.revision=o.target_rev
    WHERE x.org_id=app_org() AND x.issue_id=$1 AND ${open('x')} ORDER BY i.trait, i.issue_id=$1 DESC`, [issue, ctx.now])) as unknown as Pair[], now = pairs.filter((p) => !p.old), [one] = now
  return now.length === 1 ? { about: one!.issue, also: pairs.filter((p) => p.old && (p.a === one!.a || p.b === one!.b)) } : { about: issue, also: [] }
}
export async function sidesOf(ctx: Ctx, issue: string, also: Pair[] = []): Promise<Side[] | undefined> {
  const rows = await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.title, v.status, o.trait, d.details->>'statement' AS says FROM issues i JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait AND o.issue_type='conflict' AND o.target_type='asset' AND o.status<>'closed'
      JOIN asset_access($1,$2,$3) a ON a.asset_id=o.target_id AND a.revision=o.target_rev AND a.can_see JOIN asset_versions v ON v.org_id=o.org_id AND v.asset_id=o.target_id AND v.revision=o.target_rev LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
    WHERE i.org_id=app_org() AND i.issue_id=$4 AND i.issue_type='conflict' AND i.status<>'closed' ORDER BY v.created_at, 1, 2`, [...accessParams(ctx), issue])
  if (rows.length !== 2) return undefined
  const out: Side[] = [], over = new Set((await pairsOver(ctx)).flatMap((p) => (p.trait === rows[0]!['trait'] ? [p.old] : [])))
  for (const [n, r] of rows.entries()) { const mine = r['status'] !== 'suspended' && !over.has(refOf(r)) && await maintains(ctx, 'asset', r['asset_id']); out.push({ ref: refOf(r), title: r['title'], says: r['says'], mine, starts: mine && !!await mayStart(ctx, { id: r['asset_id'], revision: r['revision'], over: { traits: [r['trait'], ...also.flatMap((p) => ([p.a, p.b].includes(refOf(r)) ? [p.trait] : []))], loses: [refOf(rows[1 - n]!), ...othersOf(also, refOf(r))] } }) }) }
  return out
}
export const conflictOps: Op[] = [resolve]
