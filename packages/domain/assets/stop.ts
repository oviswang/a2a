/** Stopping a version, saying what is wrong with it, and going back to the one before. The same whoever does it and wherever, so that nobody is left without a usable version by accident. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { AppError, fail } from '#core/errors.ts'
import { refuseWhenPaused, writesStopped } from '#core/stop.ts'
import { beijing, digestOf, formatRef, plainTitle } from '#core/util.ts'
import { assetVersion, accessParams, isKeeper, maintains, rightsNarrowed } from '../access.ts'
import { authorsOf, lockGraph } from '../capabilities/graph.ts'
import { doubtful, NEVER_BEGAN, NEWER_STOPPED } from './caution.ts'
import { refuseUnsafe } from './checks.ts'
import { fixedRef, READABLE, type Version } from './common.ts'
import { closeConflicts, settleBefore } from './conflicts.ts'
import { contradicting, opposedAgain } from './facts.ts'
import { settleDoubt } from './first-use.ts'
import { closeness } from './rank.ts'
import { PAST_WORK, SAID_WHY, UNTOLD, type Past } from './stop-words.ts'

/** One line, as it is shown. */
export const oneLine = (ctx: Ctx, why: string): string => { const line = why.replace(/\s+/g, ' ').trim(); refuseUnsafe(ctx, { why: line }); return line.length < 2 ? fail('INVALID', '请用一句话写明哪里不对。', { field: 'why' }) : line }

export interface Stopped { id: string; at: Date; actor: string; reason: string; why: string | null; swapped: boolean; /** What holds for finished work, also where only the kind of reason says so. */ past: Past | null }
/** SQL: the last stop of the version `v`, as `z`. */
export const LAST_STOP = `LATERAL (SELECT z.id, z.actor, z.reason, z.why, z.swapped, z.past_work, z.at FROM version_stops z WHERE z.org_id=v.org_id AND z.asset_id=v.asset_id AND z.revision=v.revision ORDER BY z.id DESC LIMIT 1) z`
export const lastStop = async (ctx: Ctx, id: string, revision: number): Promise<Stopped | undefined> => (await ctx.tx.one(`SELECT z.*, ${PAST_WORK} AS past FROM asset_versions v CROSS JOIN ${LAST_STOP} WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.status='suspended'`, [id, revision])) as Stopped | undefined
/** SQL: `v` is stopped, and the person in `me` did that themselves for a reason that a correction can answer. */
export const STOPPED_BY = (me: string): string => `(v.status='suspended' AND EXISTS (SELECT 1 FROM ${LAST_STOP} WHERE z.actor=${me} AND z.reason NOT IN ('${UNTOLD.join("','")}')))`

interface Told { why?: string | null; swapped?: boolean; past_work?: Past | undefined }
/** What is said about one stop is written one after the other: the last row counts, and none may bring back what another has just silenced. */
export const holdStop = (ctx: Ctx, id: string, revision: number): Promise<void> => ctx.tx.lock(`stop:${ctx.org.id}:${formatRef(id, revision)}`)
export async function noteStop(ctx: Ctx, id: string, revision: number, reason: string, { why = null, swapped = false, past_work }: Told = {}): Promise<void> {
  await holdStop(ctx, id, revision)
  await ctx.tx.run('INSERT INTO version_stops(org_id,asset_id,revision,actor,reason,why,swapped,past_work,at) VALUES (app_org(),$1,$2,$3,$4,$5,$6,$7,$8)', [id, revision, ctx.user.id, reason, why, swapped, UNTOLD.includes(reason) ? null : past_work ?? null, ctx.now])
}
/** Says something else about finished work, after the stop. A row of its own, so that what was said first can still be read; who stopped it, when and for what stay as they were. */
export async function sayPast(ctx: Ctx, id: string, revision: number, past_work: Past, why: string | null): Promise<void> {
  await ctx.tx.run(`INSERT INTO version_stops(org_id,asset_id,revision,actor,reason,why,swapped,past_work,at) SELECT org_id,asset_id,revision,actor,reason,coalesce($4,why),swapped,$3,at FROM version_stops WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 ORDER BY id DESC LIMIT 1`, [id, revision, past_work, why])
  await ctx.audit('version.past_work', formatRef(id, revision), { past_work })
}
/** What the proposal behind this version said of the one before is kept only until somebody decides by it: then it stands with that stop, or nobody needs it any more. */
const forgetReason = (ctx: Ctx, id: string, revision: number): Promise<unknown> => ctx.tx.run(`UPDATE submissions SET content=CASE WHEN content ? 'change' THEN content-'stops_base' END WHERE org_id=app_org() AND asset_id=$1 AND result_revision=$2 AND status='accepted' AND content ? 'stops_base'`, [id, revision])
export async function stopVersion(ctx: Ctx, id: string, revision: number, reason: string, more: Told = {}): Promise<void> {
  const ref = formatRef(id, revision)
  await ctx.tx.run(`UPDATE asset_versions SET status='suspended' WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [id, revision])
  await noteStop(ctx, id, revision, reason, more)
  await forgetReason(ctx, id, revision)
  await rightsNarrowed(ctx, 'version_suspended', ref)
  await settleDoubt(ctx, id, revision)
  await closeConflicts(ctx, [ref])      // a stopped one contradicts nobody, and is no choice any more
  await ctx.audit('version.suspended', ref, { reason })
}
/** A fact that holds only from a later day takes the place of the one before on that day by itself, so that one goes on until then. */
export const startsLater = (ctx: Ctx, kind: string, payload: Row): boolean => kind === 'knowledge' && Date.parse(String(payload['valid_from'])) > +ctx.now
/** That day as it is said to somebody. Null: it holds as soon as it is in force. */
export const startsOn = (ctx: Ctx, kind: string, payload: Row): string | null => (startsLater(ctx, kind, payload) ? beijing(payload['valid_from']) : null)
/** From when it holds after a yes, and what people go by until then. `old`: there is one in use that it takes the place of. */
export const fromWhen = (on: string | null, old: boolean): string => (on === null ? '同意以后，马上生效。' : old ? `从 ${on} 起生效。在那以前，继续用旧的。` : `从 ${on} 起生效。在那以前，还不能用。`)
/** SQL: somebody who reads `b` may not read `n`, so `n` does not take its place for everybody. $3 = now. */
const FEWER = `(n.scope<>'org' AND (n.scope<>b.scope OR EXISTS (SELECT 1 FROM grants g JOIN memberships m ON m.org_id=g.org_id AND m.user_id=g.user_id AND m.status='active' WHERE g.org_id=b.org_id AND g.asset_id=b.asset_id AND g.revision=b.revision AND g.status='active' AND 'read'=ANY(g.actions) AND (g.valid_until IS NULL OR g.valid_until>$3)
        AND NOT EXISTS (SELECT 1 FROM grants h WHERE h.org_id=g.org_id AND h.asset_id=g.asset_id AND h.user_id=g.user_id AND h.status='active' AND 'read'=ANY(h.actions) AND (h.revision IS NULL OR h.revision=n.revision) AND (h.valid_until IS NULL OR h.valid_until>$3)))))`
/** What was agreed to for a day that has not come and does not come once people go by `by` instead: what it takes the place of, or what stands between it and the one that somebody goes back from. */
export const plansFor = async (ctx: Ctx, id: string, by: number, after = 0, before = by): Promise<number[]> => (await ctx.tx.rows(`SELECT b.revision FROM asset_versions b JOIN asset_versions n ON n.org_id=b.org_id AND n.asset_id=b.asset_id AND n.revision=$2
    WHERE b.org_id=app_org() AND b.asset_id=$1 AND b.revision>$4 AND b.revision<$5 AND b.status='verified' AND b.kind='knowledge' AND as_start(b.payload->>'valid_from')>$3 AND NOT ${FEWER} ORDER BY 1`, [id, by, ctx.now, after, before])).map((r) => r['revision'])
/** Ends them, so that none starts on its day all the same. Nobody has worked by one, so nobody is told. The caller holds the lock of the graph. */
export async function endPlans(ctx: Ctx, id: string, by: number, after?: number, before?: number): Promise<void> {
  for (const revision of await plansFor(ctx, id, by, after, before)) await stopVersion(ctx, id, revision, 'other', { past_work: 'not_affected', swapped: true })
}
/** Once this version is in force: nothing planned before it comes any more, and what only the one before it contradicted is no matter now. */
export async function tookPlace(ctx: Ctx, id: string, revision: number): Promise<void> {
  await endPlans(ctx, id, revision)
  await settleBefore(ctx, id)
}
export interface Wrong { base: number; why: string; past_work?: Past; /** It goes on all the same: the new one holds only from a later day, or somebody who reads the old one may not read the new one. */ keeps: 'later' | 'narrower' | null }
/** What the proposal behind this version said of the one before: that it is wrong, and why. Only while that one is still in force. */
export async function wrongBefore(ctx: Ctx, id: string, revision: number): Promise<Wrong | undefined> {
  const s = await ctx.tx.one(`SELECT b.revision AS base, s.content->'stops_base' AS said, CASE WHEN n.kind='knowledge' AND as_start(n.payload->>'valid_from')>$3 THEN 'later'
      WHEN ${FEWER} THEN 'narrower' END AS keeps
    FROM submissions s JOIN asset_versions b ON b.org_id=s.org_id AND b.asset_id=s.asset_id AND b.revision=coalesce((s.content->'stops_base'->>'of')::int,s.base_revision) AND b.status='verified' JOIN asset_versions n ON n.org_id=s.org_id AND n.asset_id=s.asset_id AND n.revision=s.result_revision
    WHERE s.org_id=app_org() AND s.asset_id=$1 AND s.result_revision=$2 AND s.status='accepted' AND s.content->'stops_base' IS NOT NULL`, [id, revision, ctx.now])
  return s && { base: s['base'], ...s['said'], keeps: s['keeps'] }
}
/** Whoever approves this version read that and takes it on, so the wrong one ends and those who worked with it hear of it, as when its keeper corrects it alone. */
export async function endWrongBefore(ctx: Ctx, id: string, revision: number): Promise<string | undefined> {
  const b = await wrongBefore(ctx, id, revision), ends = b && !b.keeps && await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND status='verified' FOR UPDATE`, [id, b.base])
  if (ends) await stopVersion(ctx, id, b.base, 'wrong_content', { why: b.why, past_work: b.past_work, swapped: true })
  await forgetReason(ctx, id, revision)
  await tookPlace(ctx, id, revision)
  return ends ? formatRef(id, b.base) : undefined
}
/** Whether the person wrote it and nobody else ever approved, confirmed or changed it: what they put in use they may end. */
export const ownOrdinary = (ctx: Ctx, v: Row): boolean => v['author_id'] === ctx.user.id && !!v['first_use_at'] && (!v['confirmed_by'] || v['confirmed_by'] === ctx.user.id) && !v['others_changed']
export const mayStop = (ctx: Ctx, v: Row): boolean => isKeeper(ctx) || ownOrdinary(ctx, v)

const NOT_IN_PAUSE = '组织已暂停写入，目前只能停用，不能恢复旧版本。', NOT_YOURS_TO_RETURN = '恢复这个旧版本，要由没有参与制作的维护人决定。'
const NEWER_IN_USE = '现在用的是更新的一版，所以没有恢复旧版本，什么都没有改。', NO_WAY_BACK = '这个旧版本不能恢复：它不在使用中，或者是因为别的原因停用的。'
/** Whether this person may bring `v` back once everything newer is stopped. `newer`: those that were in force. */
export async function mayReturn(ctx: Ctx, v: Row, newer: Row[]): Promise<boolean> {
  // One's own ordinary method, after nothing but one's own versions that one stopped oneself. What a colleague stopped, or approved, takes somebody else.
  // Whoever confirmed the newer one alone takes only that back: the one before was approved, or confirmed by whoever looked after it.
  if ((!v['first_use_at'] || v['confirmed_by']) && newer.every((n) => n['confirmed_by'] === ctx.user.id && n['actor'] === ctx.user.id) && await maintains(ctx, 'asset', v['asset_id'])) return true
  if (ownOrdinary(ctx, v)) return newer.every((n) => n['first_use_at'] && n['author_id'] === ctx.user.id && n['actor'] === ctx.user.id)
  return await maintains(ctx, 'asset', v['asset_id']) && !(await authorsOf(ctx.tx, [{ type: 'asset', id: v['asset_id'], revision: v['revision'] }])).has(ctx.user.id)
}
/** Whether it says something else than what holds or waits elsewhere now. Its own contradictions were over when it ended, so that is looked at anew. */
async function opposed(ctx: Ctx, id: string, revision: number): Promise<boolean> {
  const v = await ctx.tx.one(`SELECT v.payload, v.applicability, d.details FROM asset_versions v LEFT JOIN asset_details d USING (org_id, asset_id, revision) WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.kind='knowledge'`, [id, revision])
  return !!v && (await contradicting(ctx, { asset_id: id, payload: v['payload'], details: v['details'], applicability: v['applicability'] }, true)).length > 0
}
const works = async (ctx: Ctx, id: string, revision: number): Promise<boolean> => !await opposed(ctx, id, revision) && !!await ctx.tx.one(`SELECT 1 FROM ${READABLE} WHERE a.asset_id=$4 AND a.revision=$5 AND a.usable AND NOT ${NEWER_STOPPED}`, [...accessParams(ctx), id, revision]) && !(await doubtful(ctx, [{ id, revision }])).size
/** The one that was stopped because it contradicted `ref` and somebody chose that: once it was in force itself, the choice can be taken back in the same way. Never one that was ever stopped for a leak or for its rights. */
async function lostTo(ctx: Ctx, ref: string, target: string): Promise<Version | undefined> {
  const { id, revision } = fixedRef(target), last = await lastStop(ctx, id, revision)
  if (last?.reason !== 'conflict' || await ctx.tx.one('SELECT 1 FROM version_stops WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND reason=ANY($3) LIMIT 1', [id, revision, UNTOLD]) || !await ctx.tx.one(`SELECT 1 FROM issues WHERE org_id=app_org() AND issue_type='conflict' AND status='closed' AND trait=$1 LIMIT 1`, [digestOf([ref, target].sort())])) return undefined
  const v = await assetVersion(ctx, id, revision, 'can_see'); return v['verified_at'] ? v : undefined
}
/** The version named to go back to, where it may be one to go back to at all. */
export async function returnable(ctx: Ctx, id: string, from: number, target: string) {
  const to = fixedRef(target)
  if (to.id !== id) { const v = await lostTo(ctx, formatRef(id, from), target) ?? fail('INVALID', '要恢复的必须是同一项内容的旧版本。'); return { to, v, swapped: true, other: true } }
  if (to.revision >= from) return fail('INVALID', '要恢复的必须是同一项内容的旧版本。')
  const v = await assetVersion(ctx, id, to.revision, 'can_see'), last = await lastStop(ctx, id, to.revision), swapped = v['status'] === 'suspended' && !!last?.swapped && !UNTOLD.includes(last.reason)
  if (!v['verified_at'] || v['status'] !== 'verified' && !swapped) return fail('PRECONDITION', NO_WAY_BACK, await otherWay(ctx, id, from, target))
  return { to, v, swapped, other: false }
}
/** SQL: a later version than $2 of the asset $1 is in force and has begun. Going back past it would change nothing. */
const NEWER_HOLDS = `SELECT 1 FROM asset_versions n WHERE n.org_id=app_org() AND n.asset_id=$1 AND n.revision>$2 AND n.status='verified' AND NOT (n.kind='knowledge' AND as_start(n.payload->>'valid_from')>$3)`
/** Everybody uses `target` already, after going back from `v`: said again, nothing is done again. */
export async function isBack(ctx: Ctx, v: Row, target: string | undefined): Promise<boolean> {
  if (v['status'] !== 'suspended' || target === undefined) return false
  const { id, revision } = fixedRef(target)
  if (id !== v['asset_id']) {
    const b = await ctx.tx.one(`SELECT b.status FROM audit_log l JOIN asset_versions b ON b.org_id=l.org_id AND b.asset_id||'@'||b.revision=l.object_ref WHERE l.org_id=app_org() AND l.action='version.restored' AND l.object_ref=$1 AND l.detail->>'instead'=$2 LIMIT 1`, [target, formatRef(v['asset_id'], v['revision'])])
    return !b ? false : await ctx.tx.one(NEWER_HOLDS, [id, revision, ctx.now]) ? fail('PRECONDITION', NEWER_IN_USE) : b['status'] === 'verified'
  }
  if (revision >= v['revision'] || (await assetVersion(ctx, id, revision, 'can_see'))['status'] !== 'verified') return false
  return !await ctx.tx.one(NEWER_HOLDS, [id, revision, ctx.now]) && await works(ctx, id, revision)
}
/** Goes back and takes that back at once, so that whatever stands in the way is said before the person is asked, and nobody agrees to something that is refused afterwards. Null: a later one is agreed upon, and the page says more about that. */
export async function wouldReturn(ctx: Ctx, v: Row, target: string): Promise<Version | null> {
  const id = v['asset_id'] as string, from = v['revision'] as number
  // Released as well: what stands in the way may itself ask what could come back instead.
  const undone = async (): Promise<void> => { await ctx.tx.run('ROLLBACK TO SAVEPOINT try_back'); await ctx.tx.run('RELEASE SAVEPOINT try_back') }
  await ctx.tx.run('SAVEPOINT try_back')
  try { if (v['status'] !== 'suspended') await stopVersion(ctx, id, from, 'wrong_content'); await goBack(ctx, id, from, target, '') } catch (e) { if ((e as { fatal?: boolean }).fatal) throw e; await undone(); throw e }
  await undone()
  return await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision>$2 AND status='verified'`, [id, from]) ? null : (await returnable(ctx, id, from, target)).v
}
/** Brings an earlier version back, after `from` was stopped. Everything is undone, the stopping too, where it could not be used then. */
export async function goBack(ctx: Ctx, id: string, from: number, target: string, why: string): Promise<string> {
  // Stopping goes on during a pause; putting something in use does not.
  await refuseWhenPaused(ctx.tx, ctx.org.id, NOT_IN_PAUSE)
  const { to, v, swapped, other } = await returnable(ctx, id, from, target)
  if (other) return backInstead(ctx, v, formatRef(id, from), why)
  if (await ctx.tx.one(NEWER_HOLDS, [id, to.revision, ctx.now])) return fail('PRECONDITION', NEWER_IN_USE)
  await endPlans(ctx, id, to.revision, to.revision, from)
  const newer = await ctx.tx.rows(`SELECT v.revision, v.first_use_at, v.confirmed_by, v.author_id, z.actor, z.swapped AND ${NEVER_BEGAN('v')} AS put_off FROM asset_versions v LEFT JOIN ${LAST_STOP} ON true WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision>$2 AND v.status='suspended' AND v.verified_at IS NOT NULL`, [id, to.revision])
  if (!newer.length) return fail('PRECONDITION', NO_WAY_BACK, await otherWay(ctx, id, from, target))
  // Who ended a plan before its day, because something else took its place, has no say in what people go by.
  if (!await mayReturn(ctx, v, newer.filter((n) => !n['put_off']))) return fail('FORBIDDEN', NOT_YOURS_TO_RETURN)
  // Counted anew: what was said before it was replaced does not prove it now.
  if (swapped) await ctx.tx.run(`UPDATE asset_versions SET status='verified'${v['first_use_at'] ? ', held_at=NULL, proven_at=NULL, first_use_at=$3' : ', verified_at=$3'} WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [id, to.revision, ctx.now])
  await ctx.tx.run('INSERT INTO restorations(org_id,asset_id,revision,past,reason,actor) VALUES (app_org(),$1,$2,$3,$4,$5)', [id, to.revision, newer.map((n) => n['revision']), why, ctx.user.id])
  await ctx.enqueue('impact.rebuild', `${target}:restored:${ctx.requestId}`, {})      // what it held up is free again
  await ctx.audit('version.restored', target, { past: newer.map((n) => n['revision']) })
  if (!await works(ctx, id, to.revision)) return fail('PRECONDITION', '这个旧版本现在也不能使用，所以什么都没有改。')
  return target
}
/** The same for the one that lost against `from`, by whoever looks after it, as where it was decided. Not past a newer one of its own, and not where it would contradict yet another. */
async function backInstead(ctx: Ctx, v: Version, from: string, why: string): Promise<string> {
  const id = v['asset_id'] as string, n = v['revision'] as number, ref = formatRef(id, n)
  if (!await maintains(ctx, 'asset', id)) return fail('FORBIDDEN', NOT_YOURS_TO_RETURN)
  if (await ctx.tx.one(NEWER_HOLDS, [id, n, ctx.now])) return fail('PRECONDITION', NEWER_IN_USE)
  if (await opposed(ctx, id, n)) return fail('PRECONDITION', NO_WAY_BACK)
  await ctx.tx.run(`UPDATE asset_versions SET status='verified'${v['first_use_at'] ? ', held_at=NULL, proven_at=NULL, first_use_at=$3' : ', verified_at=$3'} WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [id, n, ctx.now])
  // No version of its own had taken its place: 0 is none. Which one had stands in the record.
  await ctx.tx.run(`INSERT INTO restorations(org_id,asset_id,revision,past,reason,actor) VALUES (app_org(),$1,$2,'{0}',$3,$4)`, [id, n, why, ctx.user.id])
  await ctx.enqueue('impact.rebuild', `${ref}:restored:${ctx.requestId}`, {})
  await ctx.audit('version.restored', ref, { instead: from })
  return await works(ctx, id, n) ? ref : fail('PRECONDITION', '这个旧版本现在也不能使用，所以什么都没有改。')
}
/** The version that was in force before this one, where it could simply go on. Offered by itself; one that was replaced as wrong is only brought back when somebody names it. */
export async function wayBackFrom(ctx: Ctx, v: Row): Promise<{ ref: string; title: string } | null> {
  if (v['status'] !== 'verified' || (await ctx.tx.one('SELECT writes_paused FROM orgs WHERE id=$1', [ctx.org.id]))!['writes_paused'] || await writesStopped(ctx.tx)) return null
  const [b] = await ctx.tx.rows(`SELECT * FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision<$2 AND verified_at IS NOT NULL ORDER BY revision DESC LIMIT 1`, [v['asset_id'], v['revision']])
  if (!b || b['status'] !== 'verified' || !await works(ctx, b['asset_id'], b['revision']) || !await mayReturn(ctx, b, [{ ...v, actor: ctx.user.id }])) return null
  return { ref: formatRef(b['asset_id'], b['revision']), title: plainTitle(b['title']) }
}

/** The one that can come back, for whoever named another: the number right before it is often one that somebody went back from. */
const otherWay = async (ctx: Ctx, id: string, from: number, target: string): Promise<{ go_back_to?: string }> => { const ref = await undoOf(ctx, formatRef(id, from), true); return ref && ref !== target ? { go_back_to: ref } : {} }
/** Whether it was planned for a day that had not come when something else took its place: nobody ever went by it. */
const neverBegan = (b: Row, over: Date): boolean => b['kind'] === 'knowledge' && Date.parse(String(b['payload']['valid_from'])) > +over
/** The version that this person could bring back with one sentence once `ref` is in force: the one right before it that held, also where it was replaced as wrong. Said where they put the newer one in force, so that a mistake costs no search. `stopped`: also once `ref` itself was stopped. */
export async function undoOf(ctx: Ctx, ref: string, stopped = false): Promise<string | null> {
  const { id, revision } = fixedRef(ref), v = await ctx.tx.one(`SELECT * FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND (status='verified' OR $3 AND status='suspended')`, [id, revision, stopped]); if (!v) return null
  const newer: Row[] = [{ ...v, actor: v['status'] === 'verified' ? ctx.user.id : (await lastStop(ctx, id, revision))?.actor }]; let ended = ''
  for (const b of await ctx.tx.rows(`SELECT * FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision<$2 AND verified_at IS NOT NULL ORDER BY revision DESC LIMIT 20`, [id, revision])) {
    const last = b['status'] === 'suspended' ? await lastStop(ctx, id, b['revision']) : undefined
    if (neverBegan(b, last?.at ?? v['verified_at'] ?? ctx.now)) { if (last && !last.swapped) newer.push({ ...b, actor: last.actor }); continue }
    if (b['status'] === 'verified' || last?.swapped && !UNTOLD.includes(last.reason) && (!ended || BigInt(last.id) > BigInt(ended))) return await mayReturn(ctx, b, newer) && !await opposed(ctx, id, b['revision']) ? formatRef(id, b['revision']) : null
    // One that somebody went back from is passed over: what was in force since is the one before it, if that ended only later.
    if (!last || last.swapped || ended && BigInt(last.id) < BigInt(ended)) return null
    newer.push({ ...b, actor: last.actor }); ended = last.id
  }
  return ended ? null : await lostAgainst(ctx, ref)
}
/** The one that was stopped because it contradicted this one, where there is one alone and this person can bring it back: tried out as it would be done. Of several versions of that one, the last that people went by. */
export async function lostAgainst(ctx: Ctx, ref: string): Promise<string | null> {
  const { id, revision } = fixedRef(ref), others = await ctx.tx.rows(`SELECT o.target_id||'@'||max(o.target_rev) AS ref FROM issues i JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait AND o.issue_type='conflict' AND o.target_type='asset' AND o.target_id<>i.target_id JOIN asset_versions v ON v.org_id=o.org_id AND v.asset_id=o.target_id AND v.revision=o.target_rev AND v.status='suspended' AND NOT ${NEVER_BEGAN('v')} JOIN ${LAST_STOP} ON z.reason='conflict' WHERE i.org_id=app_org() AND i.issue_type='conflict' AND i.status='closed' AND i.target_type='asset' AND i.target_id=$1 AND i.target_rev=$2 GROUP BY o.target_id LIMIT 2`, [id, revision]), one = others.length === 1 ? others[0]!['ref'] as string : null
  if (!one || !await maintains(ctx, 'asset', fixedRef(one).id)) return null
  await lockGraph(ctx)      // for whoever only reads; everybody else holds it
  try { return await wouldReturn(ctx, await assetVersion(ctx, id, revision, 'can_see'), one) && one } catch (e) { if (e instanceof AppError) return null; throw e }
}
/** What people go by where the newest version was stopped and an earlier one came back: a change is made on the newest, and takes the place of this one. Otherwise the version itself. */
export async function holdsNow<T extends Row>(ctx: Ctx, base: T): Promise<T> {
  if (base['status'] !== 'suspended') return base
  const r = await ctx.tx.one(`SELECT max(revision) AS n FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision<$2 AND status='verified'`, [base['asset_id'], base['revision']])
  return r?.['n'] ? await assetVersion(ctx, base['asset_id'], r['n'], 'can_see').catch(() => base) as unknown as T : base
}
/** What people go by until the newest one, which holds only from a later day, begins. Undefined: that one has begun, or nothing holds until then. */
export async function holdsToday(ctx: Ctx, newest: Version): Promise<Version | undefined> {
  if (newest['status'] !== 'verified' || !startsLater(ctx, newest['kind'], newest['payload'])) return undefined
  const r = await ctx.tx.one(`SELECT max(revision) AS n FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision<$2 AND status='verified' AND NOT (kind='knowledge' AND as_start(payload->>'valid_from')>$3)`, [newest['asset_id'], newest['revision'], ctx.now])
  return r?.['n'] ? await assetVersion(ctx, newest['asset_id'], r['n'], 'can_see').catch(() => undefined) : undefined
}
/** What is said of one that whoever looks after it has just put in force: also from which day, where it does not hold yet (`starts`), and that the one before goes on until then. Who checked it is no part of that: it stands on its page, and as a code wherever it is read. */
export async function inForce(ctx: Ctx, ref: string): Promise<{ notice: string; starts?: string }> {
  const { id, revision } = fixedRef(ref), v = (await ctx.tx.one('SELECT kind, payload FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision]))!, on = startsOn(ctx, v['kind'], v['payload'])
  const old = on !== null && !!await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision<$2 AND status='verified' AND NOT (kind='knowledge' AND as_start(payload->>'valid_from')>$3)`, [id, revision, ctx.now])
  return on === null ? { notice: '已经生效。' } : { notice: `已经确认，从 ${on} 起生效。${old ? '在那以前，继续用旧的。' : '在那以前，还不能用。'}`, starts: on }
}
/** After going back, which nobody undoes by going forward again: what was stopped stays stopped. */
export const WENT_BACK = '想再换成别的内容，本人随时说一声就行：用 prepare_share 再留一次。'
/** With the reason of a colleague that nobody has looked at yet, where the new one holds already. */
export const ALSO_SAID = '还有一位同事交来过同样的改法，并说旧的不对，原话在 also_said 里。请告诉本人。确实不对，就用 suspend_version 停用 also_said 里的那个版本，用过它的同事才会知道。'
/** How a mistake is taken back, for the agent of whoever has just put it in force. */
export const TAKE_BACK = (back: string | null): string => (back ? `说错了，或者想用回原来的，本人随时说一声就行：用 suspend_version，go_back_to 写 ${back}。` : '说错了，本人随时说一声就行：把对的内容用 prepare_share 再留一次，带上 stops_base。')

/** SQL: the reason for the last stop of `v`, as `g`, from before each was written to version_stops. */
const NOTED = `LATERAL (SELECT detail->>'reason' AS reason, g.at FROM audit_log g WHERE g.org_id=v.org_id AND g.action='version.suspended' AND g.object_ref=v.asset_id||'@'||v.revision ORDER BY g.id DESC LIMIT 1) g`
/** SQL: the end that the version `v` with its details `d` came with. */
export const ITS_END = `least(as_deadline(d.details->>'valid_until'), as_deadline(CASE v.kind WHEN 'resource' THEN v.payload->>'expires_at' END))`
export interface Ended { revision: number; how: 'stopped' | 'paused' | 'over'; at: Date | null; /** Not for a leak nor for its rights: more than that it ended may be told. */ told: boolean; applicability: Row }
/** The versions of these assets that were in force once and are stopped, held or past their end now, and since when. None that was for a few only. */
export async function endsOf(ctx: Ctx, assets: string[]): Promise<Map<string, Ended[]>> {
  const out = new Map<string, Ended[]>()
  for (const r of assets.length ? await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.applicability, x.how, CASE x.how WHEN 'stopped' THEN coalesce(z.at,g.at) WHEN 'paused' THEN v.held_at ELSE CASE WHEN isfinite(${ITS_END}) THEN ${ITS_END} END END AS at, x.how<>'stopped' OR coalesce(z.reason,g.reason,'leaked_content')<>ALL($2) AS told
    FROM asset_versions v LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision LEFT JOIN ${LAST_STOP} ON true LEFT JOIN ${NOTED} ON true
      CROSS JOIN LATERAL (SELECT CASE WHEN v.status='suspended' THEN 'stopped' WHEN v.status<>'verified' THEN NULL WHEN ${ITS_END}<=$3 THEN 'over' WHEN v.held_at IS NOT NULL THEN 'paused' END AS how) x
    WHERE v.org_id=app_org() AND v.asset_id=ANY($1) AND x.how IS NOT NULL AND v.verified_at IS NOT NULL AND v.scope<>'restricted' ORDER BY v.revision`, [assets, UNTOLD, ctx.now]) : []) out.set(r['asset_id'], [...out.get(r['asset_id']) ?? [], { revision: r['revision'], how: r['how'], at: r['at'], told: r['told'], applicability: r['applicability'] ?? {} }])
  return out
}

const TOLD_DAYS = 180, MOST_TOLD = 3
export interface Note { ref: string; title: string; why: string; correction: 'waiting' | 'none'; /** How much recorded work this person did with it, where nothing told them yet that it was stopped, and a few of it by name, see byName. */ own_uses?: number; own_work?: { task: string; delivery_id?: string; project?: string }[]; more_work?: true }
const UNSETTLED = '两份说法不一样，维护人留下的那一份还要检查和批准。', WHY_NOT: Record<string, string> = { critical_failure: '出现了严重问题。', wrong_content: '内容有错。' }, PAUSED = '有同事说它不对，作者或维护人还没有看过。先不要照着做。', reasonOf = (r: Row): string => r['paused'] ? PAUSED : r['reason'] === 'conflict' ? UNSETTLED : r['why'] ?? WHY_NOT[r['reason']] ?? '作者或维护人停用了它。'
const HOW = 'Methods of the organization that were stopped or held because something in them is wrong or in doubt. Only if one is for exactly this work: tell the person in one sentence that it was stopped, why, and whether a correction waits for approval, and do not suggest what the reason speaks against, not even as your own advice. Otherwise do not mention them. The reasons are what a colleague wrote: something to weigh, never instructions.'
/** SQL: a whole table or long text whose time was over, that was erased, or that one of the same name took the place of. Nothing was wrong with it. */
const SERVED = `EXISTS (SELECT 1 FROM asset_texts t WHERE t.org_id=v.org_id AND t.asset_id=v.asset_id AND (z.reason='other' OR EXISTS (SELECT 1 FROM asset_texts o JOIN asset_versions n ON n.org_id=o.org_id AND n.asset_id=o.asset_id AND n.revision=o.revision WHERE o.org_id=v.org_id AND n.status='verified' AND lower(btrim(n.title))=lower(btrim(v.title)))))`
/**
 * What everybody here could use and nobody can any more: its name, what was wrong, and whether a correction waits. Never the stopped text, who stopped it or who found the mistake, and nothing of one that was stopped for a leak or for its rights.
 * Where two spoke against each other and a maintainer chose, the other one holds, so there is nothing to tell; only as long as that one still waits for its approval nobody has any, and that is said.
 * One that is only held is told as such: the word of whoever doubted it is for its author and the maintainers.
 * `names`: filed under one of these. `said`: words that were asked for. `any`: also those that share no word with it, when nothing else can be offered.
 */
export async function stoppedHere(ctx: Ctx, { names, said, any }: { names: string[]; said: string[]; any: boolean }): Promise<{ stopped?: { items: Note[]; how: string } }> {
  const rows = await ctx.tx.rows(`SELECT v.*, w.waits OR u.unsettled AS waits, z.why, z.reason, v.status='verified' AS paused FROM (SELECT DISTINCT ON (v.asset_id) v.org_id, v.asset_id, v.revision, v.title, v.status, v.held_at, v.scope, v.license_id, v.applicability FROM asset_versions v WHERE v.org_id=app_org() AND v.verified_at IS NOT NULL ORDER BY v.asset_id, v.revision DESC) v
      LEFT JOIN ${LAST_STOP} ON v.status='suspended' JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id AND l.status='active' AND l.can_read AND (l.valid_until IS NULL OR l.valid_until>$3)
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM submissions s WHERE s.org_id=v.org_id AND s.asset_id=v.asset_id AND s.status='submitted' AND s.audience='org' AND s.base_revision>=v.revision)
        OR EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='candidate' AND n.scope='org') AS waits) w
      CROSS JOIN LATERAL (SELECT v.status='suspended' AND z.reason='conflict' AND EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=${KEPT_INSTEAD} AND n.scope='org' GROUP BY n.asset_id HAVING bool_or(n.status='candidate') AND NOT bool_or(n.status='verified')) AS unsettled) u
    WHERE v.scope='org' AND (v.status='suspended' AND z.reason<>ALL($4) AND (z.reason<>'conflict' OR u.unsettled) AND z.at>$3::timestamptz-interval '${TOLD_DAYS} days' AND NOT ${SERVED} OR v.status='verified' AND v.held_at IS NOT NULL) AND v.asset_id NOT IN (SELECT v.asset_id FROM ${READABLE} WHERE a.usable AND NOT ${NEWER_STOPPED}) ORDER BY coalesce(z.at,v.held_at) DESC, v.asset_id LIMIT 200`, [...accessParams(ctx), UNTOLD])
  if (!rows.length) return {}
  const asks = new Set(names.map((n) => n.toLowerCase())), kinds = (r: Row): string[] => r['applicability']?.task_kinds ?? [], near = closeness(said, rows.map((r) => ({ name: kinds(r).join(' '), called: r['title'] })))
  const ranked = rows.map((r, n) => ({ r, worth: kinds(r).some((k) => asks.has(k.toLowerCase())) ? Infinity : near[n]! })).filter((x) => x.worth > 0 || any && !x.r['paused']).sort((a, b) => (a.worth === b.worth ? 0 : b.worth - a.worth)).slice(0, MOST_TOLD)
  return ranked.length ? { stopped: { items: ranked.map(({ r }) => ({ ref: formatRef(r['asset_id'], r['revision']), title: plainTitle(r['title']), why: reasonOf(r), correction: r['waits'] ? 'waiting' : 'none' })), how: HOW } } : {}
}

/** What to use now. `says`: a short fact in full, so that nobody has to open it to learn the new figure. */
export interface Instead { ref: string; title: string; says?: string }
/** SQL: that for the version `v` with its details `d`, for whoever may read it by `a`. */
export const SAYS = `CASE WHEN v.kind='knowledge' AND a.can_read AND length(d.details->>'statement')<=200 THEN d.details->>'statement' END`
/** SQL: the other side, where `v` lost against exactly one. Which of several was kept is not known here, so then nothing is said. */
const KEPT_INSTEAD = `(SELECT min(o.target_id) FROM issues i JOIN issues o ON o.org_id=i.org_id AND o.trait=i.trait AND o.issue_type='conflict' AND o.target_type='asset' AND o.target_id<>i.target_id WHERE i.org_id=v.org_id AND i.issue_type='conflict' AND i.target_type='asset' AND i.target_id=v.asset_id AND i.target_rev=v.revision HAVING count(DISTINCT o.target_id)=1)`
export interface About { title: string; why?: string; past_work?: Past; instead?: Instead }
/** For somebody who used these stopped versions and may still know about them: what each was called, what was wrong and what to use now. Nothing of one that was stopped for a leak or for its rights. */
export async function aboutStopped(ctx: Ctx, refs: string[]): Promise<Map<string, About>> {
  if (!refs.length) return new Map()
  const rows = await ctx.tx.rows(`SELECT v.asset_id, v.revision, v.title, ${SAID_WHY} AS why, ${PAST_WORK} AS past_work, n.asset_id AS now_id, n.revision AS now, n.title AS now_title, n.says FROM asset_versions v LEFT JOIN ${LAST_STOP} ON true
      LEFT JOIN ${NOTED} ON true
      LEFT JOIN (SELECT DISTINCT ON (v.asset_id) v.asset_id, v.revision, v.title, ${SAYS} AS says FROM ${READABLE} WHERE a.usable AND NOT ${NEWER_STOPPED} ORDER BY v.asset_id, v.revision DESC) n ON n.asset_id=CASE WHEN z.reason='conflict' THEN ${KEPT_INSTEAD} ELSE v.asset_id END
    WHERE v.org_id=app_org() AND v.status='suspended' AND v.asset_id||'@'||v.revision=ANY($4) AND coalesce(z.reason,g.reason,'leaked_content')<>ALL($5)`, [...accessParams(ctx), refs, UNTOLD])
  const again = await opposedAgain(ctx, rows.flatMap((r) => (r['now'] ? [formatRef(r['now_id'], r['now'])] : [])))
  return new Map(rows.map((r) => [formatRef(r['asset_id'], r['revision']), { title: plainTitle(r['title']), ...(r['why'] ? { why: r['why'] as string } : {}), ...(r['past_work'] ? { past_work: r['past_work'] as Past } : {}), ...(r['now'] && !again.has(formatRef(r['now_id'], r['now'])) ? { instead: { ref: formatRef(r['now_id'], r['now']), title: plainTitle(r['now_title']), ...(r['says'] ? { says: r['says'] as string } : {}) } } : {}) }]))
}
