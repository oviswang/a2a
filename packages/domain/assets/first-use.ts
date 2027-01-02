/**
 * Ordinary methods are used first and proven by their use: in force as soon as their author agreed and the checks here passed, and marked as new until
 * two others used it and said that it worked. One word that it is wrong holds it back until its author or a maintainer looked.
 * Nothing here says that a method is right. That is why it is never shown as approved.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, newId, sha256 } from '#core/util.ts'
import type { Kind } from '#contracts/kinds.ts'
import { assetVersion, isKeeper, maintains, OPENED } from '../access.ts'
import { recordLearning } from '#domain/evaluation/learning.ts'
import { accept } from './accept.ts'
import { refuseUnsafe } from './checks.ts'
import { fixedRef, input, REF } from './common.ts'
import { contradicting } from './facts.ts'
import { sameWaiting } from './share.ts'
import { STOPPED_BY } from './stop.ts'

/** Ways of working and what happened with them. What an organization holds to, such as facts, standards, decisions, results and rights, is for a person to approve. */
const KINDS_USED_FIRST: ReadonlySet<Kind> = new Set<Kind>(['skill', 'workflow', 'success', 'failure'])
/** A failure that speaks against a version here, or a severe one, may stop what others rely on. */
const speaksAgainst = (p: Asked): boolean => p.kind === 'failure' && (p.content.details['severity'] !== 'normal' || /@[1-9]/.test(JSON.stringify([p.content.payload, p.content.details])))
/** So many others have to say that it worked. */
export const PROOF = 2
export const HELD = '有同事说这个方法不对，现在先不要使用。等作者或维护人看过再说。'

interface Asked { kind: Kind; audience: string; asset_id: string; base_revision: number; reviewer_id: string | null; review_first?: true | 'rule'; stops_base?: { why: string; past_work?: string }; regression_refs?: string[]; content: { applicability?: Row; payload: Record<string, any>; details: Record<string, any> } }
/** Whether this one may work before anybody approved it. `copy`, `runs`: found by the preview, which stops the same text twice and commands that run a program unasked. */
export async function usedFirst(ctx: Ctx, p: Asked, { ready, copy, runs }: { ready: boolean; copy: boolean; runs: boolean }): Promise<boolean> {
  if (!ready || copy || runs || p.review_first || p.reviewer_id || p.audience !== 'org' || !KINDS_USED_FIRST.has(p.kind) || speaksAgainst(p)) return false
  if (!(await ctx.tx.one('SELECT use_first FROM orgs WHERE id=$1', [ctx.org.id]))!['use_first']) return false
  if (!p.base_revision) return true
  // One's own that nobody approved may be bettered in the same way, also after one stopped it oneself, or while stopping it as wrong. Whatever a person approved, a colleague wrote or a colleague stopped is not replaced by one person's word.
  return !!await ctx.tx.one(`SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.author_id=$3 AND v.first_use_at IS NOT NULL AND (v.status='verified' AND (v.proven_at IS NULL OR $4) OR ${STOPPED_BY('$3')}) AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND w.verified_at IS NOT NULL AND (w.first_use_at IS NULL OR w.confirmed_by IS NOT NULL))`, [p.asset_id, p.base_revision, ctx.user.id, !!p.stops_base])
}
/** What whoever looks after it may put in force alone, by a press on a page: facts such as prices, and rules on how to work. Standards to judge others by, decisions, results and rights are for somebody else to approve. */
export const KINDS_CONFIRMED: ReadonlySet<Kind> = new Set<Kind>(['knowledge', 'skill', 'workflow'])
/**
 * Whether this person's own press puts it in force: they look after it, nothing is opened to more people, and nothing stands against it. A way of working counts only where a person had
 * approved or confirmed it, or where it is said to be a rule: any other is used first, or waits. What somebody else stopped, or what a colleague put in use, takes another look.
 * `ends`: what speaks against it and is stopped with the same yes.
 * Where failures of the version before are known, each is to be tried again first, unless that version is stopped as wrong with the same yes.
 */
export async function keeperConfirms(ctx: Ctx, p: Asked, { ready, copy, runs }: { ready: boolean; copy: boolean; runs: boolean }, ends: string[] = []): Promise<boolean> {
  if (!ready || copy || runs || p.review_first === true || p.reviewer_id || p.audience !== 'org' || !KINDS_CONFIRMED.has(p.kind) || p.regression_refs?.length && !p.stops_base) return false
  if (!(p.base_revision ? await maintains(ctx, 'asset', p.asset_id) : isKeeper(ctx)) || !(await ctx.tx.one('SELECT use_first FROM orgs WHERE id=$1', [ctx.org.id]))!['use_first']) return false
  const rule = p.kind === 'knowledge' || p.review_first === 'rule'
  if (!p.base_revision) { if (!rule) return false } else if (!await ctx.tx.one(`SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.scope='org' AND (v.status='verified' OR v.verified_at IS NOT NULL AND ${STOPPED_BY('$3')})
      AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND w.revision>v.revision AND w.status='verified') AND ($4 OR v.first_use_at IS NULL OR v.confirmed_by IS NOT NULL) AND (v.first_use_at IS NULL OR v.confirmed_by IS NOT NULL OR v.author_id=$3)`, [p.asset_id, p.base_revision, ctx.user.id, rule])
    || await ctx.tx.one(`SELECT 1 WHERE ${OPENED}`, [p.asset_id, p.base_revision + 1, p.audience])) return false
  return p.kind !== 'knowledge' || !(await contradicting(ctx, { asset_id: p.asset_id, payload: p.content.payload, details: p.content.details, applicability: p.content.applicability ?? {} })).some((ref) => !ends.includes(ref))
}
/** What a member hands to whoever looks after it, a correction above all, where that one could put it in force alone: a word of theirs is enough for this, because nothing holds before it is decided. Nothing that somebody wanted approved first, nor for a reviewer by name. */
export const forKeeper = (p: Asked, { ready, copy, runs }: { ready: boolean; copy: boolean; runs: boolean }): boolean => ready && !copy && !runs && p.review_first !== true && !p.reviewer_id && p.audience === 'org' && KINDS_CONFIRMED.has(p.kind)
/** What a colleague who had handed in the same words said is wrong with the old one. */
export interface AlsoSaid { ref: string; why: string }
/**
 * Puts a submitted proposal in force. For a method that is used first nobody decided on it, so nobody is written down as having done so. `confirmed`: whoever looks after it did.
 * `also_said`: whoever said yes did not see this, so it stops nothing. But it goes with that proposal, so they hear it now or never.
 */
export async function startUse(ctx: Ctx, s: Row, confirmed = false): Promise<Row & { also_said?: AlsoSaid }> {
  const { alias } = (await ctx.tx.one('SELECT alias FROM memberships WHERE org_id=$1 AND user_id=$2', [ctx.org.id, s['submitter_id']]))!
  const { revision } = await accept(ctx, { ...s, submitter: alias }), ref = formatRef(s['asset_id'], revision)
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=$3, first_use_at=$3, confirmed_by=$4 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [s['asset_id'], revision, ctx.now, confirmed ? ctx.user.id : null])
  const take = async (x: Row, by: string | null): Promise<Row | undefined> => ctx.tx.one(`UPDATE submissions SET status='accepted', content=$3, result_revision=$4, version=version+1, resolved_at=$5, resolved_by=$6 WHERE org_id=$1 AND submission_id=$2 AND status='submitted' RETURNING *`,
    [ctx.org.id, x['submission_id'], x['content'].change ? JSON.stringify({ title: x['content'].title, change: x['content'].change }) : null, revision, ctx.now, by])
  const done = await take(s, confirmed && s['submitter_id'] !== ctx.user.id ? ctx.user.id : null)
  await ctx.audit(confirmed ? 'version.confirmed' : 'version.used_first', ref, { submission: s['submission_id'], by_chat: s['by_chat'] })
  // The same words of somebody else, which waited: they are in force now, so nobody decides on them again, and whoever sent them hears it as of any other.
  let also_said: AlsoSaid | undefined
  if (s['audience'] === 'org' && s['base_revision']) for (const x of await sameWaiting(ctx, s as never)) if (await take(x, ctx.user.id)) {
    await ctx.audit('submission.accepted', ref, { submission: x['submission_id'] })
    const wrong = x['content'].stops_base, old = wrong?.of ?? x['base_revision']
    if (wrong && !s['content'].stops_base && await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 AND status='verified'`, [s['asset_id'], old])) also_said ??= { ref: formatRef(s['asset_id'], old), why: wrong.why }
  }
  return { ...done!, ...(also_said ? { also_said } : {}) }
}

const IS_DOCUMENT = `EXISTS (SELECT 1 FROM asset_texts t WHERE t.org_id=v.org_id AND t.asset_id=v.asset_id)`
/** Their latest recorded use of an ordinary method that is in use, by which their word that it is wrong counts. */
export const usedOrdinary = async (ctx: Ctx, id: string, revision: number): Promise<Row | undefined> => ctx.tx.one(`SELECT u.* FROM uses u JOIN asset_versions v ON v.org_id=u.org_id AND v.asset_id=u.ref_id AND v.revision=u.ref_rev WHERE u.org_id=app_org() AND u.user_id=$1 AND NOT u.trial AND u.ref_type='asset' AND u.ref_id=$2 AND u.ref_rev=$3
  AND v.status='verified' AND v.first_use_at IS NOT NULL AND v.confirmed_by IS NULL AND v.held_at IS NULL AND NOT ${IS_DOCUMENT} ORDER BY u.created_at DESC, u.use_id LIMIT 1`, [ctx.user.id, id, revision])
/** Whoever says something of a version waits here for whoever stops it, goes back from it or only asks what that would do: always the version first and then what was reported about it, or the two would stop each other. */
export const holdUsed = async (ctx: Ctx, use: Row): Promise<void> => { if (use['ref_type'] === 'asset') await ctx.tx.one('SELECT 1 FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 FOR UPDATE', [use['ref_id'], use['ref_rev']]) }
/** With a correction of it they said that it is wrong. That is the same word as give_feedback with outcome wrong, so it does the same. */
export async function saysWrong(ctx: Ctx, use: Row, note: string): Promise<void> {
  const id = newId('fb')
  await holdUsed(ctx, use)
  await ctx.tx.run(`INSERT INTO feedback(org_id,feedback_id,use_id,note,export_allowed,author_id,created_at,outcome) VALUES (app_org(),$1,$2,$3,false,$4,$5,'wrong')`, [id, use['use_id'], note, ctx.user.id, ctx.now])
  await recordLearning(ctx, { source: 'feedback', eventId: id, target: { type: use['ref_type'], id: use['ref_id'], revision: use['ref_rev'] }, envId: use['env_id'] ?? undefined, issueType: 'said_to_be_wrong', severity: 'normal', attemptAlias: `use-${sha256(use['repeat_of'] ?? use['use_id']).slice(0, 16)}`, evidence: { reproducer_ref: `feedback:${id}` } })
  await heard(ctx, use, 'wrong')
}

/** What somebody who used it says of it. Not of a table or long text that colleagues share: what is wrong there is put right at once. Returns what that changed. A version that a person approved is not touched. */
export async function heard(ctx: Ctx, use: Row, outcome: 'worked' | 'wrong'): Promise<'held' | 'proven' | null> {
  if (use['ref_type'] !== 'asset') return null
  const v = await ctx.tx.one(`SELECT v.author_id, v.status, v.first_use_at, v.proven_at, v.held_at, v.confirmed_by FROM asset_versions v WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND NOT ${IS_DOCUMENT} FOR UPDATE`, [use['ref_id'], use['ref_rev']]), ref = formatRef(use['ref_id'], use['ref_rev'])
  if (!v?.['first_use_at'] || v['status'] !== 'verified') return null
  const set = (sql: string) => ctx.tx.run(`UPDATE asset_versions SET ${sql} WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [use['ref_id'], use['ref_rev'], ctx.now])
  if (outcome === 'wrong') {
    if (v['held_at']) return null
    await set('held_at=$3, proven_at=NULL')
    await ctx.enqueue('impact.rebuild', `${ref}:held:${ctx.requestId}`, { cause: 'version_held', ref })
    await ctx.audit('version.held', ref)
    return 'held'
  }
  // What somebody answers for is not proven by its use.
  if (v['proven_at'] || v['held_at'] || v['confirmed_by']) return null
  // Each person counts once, with the last thing they said, and only what was said since somebody last let it go on. Neither its author nor anybody who has left counts.
  const good = (await ctx.tx.one(`SELECT count(*)::int AS n FROM (SELECT DISTINCT ON (u.user_id) u.user_id, f.outcome FROM feedback f JOIN uses u USING (org_id, use_id) JOIN memberships m ON m.org_id=u.org_id AND m.user_id=u.user_id AND m.status='active'
    WHERE f.org_id=app_org() AND f.outcome IS NOT NULL AND u.ref_type='asset' AND u.ref_id=$1 AND u.ref_rev=$2 AND NOT u.trial AND u.user_id<>$3 AND f.created_at>=$4 ORDER BY u.user_id, f.created_at DESC, f.feedback_id DESC) x WHERE x.outcome='worked'`,
  [use['ref_id'], use['ref_rev'], v['author_id'], v['first_use_at']]))!['n'] as number
  if (good < PROOF) return null
  await set('proven_at=$3')
  await ctx.audit('version.proven', ref, { by: good })
  return 'proven'
}

const goOn = defineOp<{ ref: string; reason: string }, unknown>({
  name: 'resume_held_version', title: '让暂停的方法继续使用', scope: 'org', write: true,
  description: 'Resume a held version. Only when somebody had said that it is wrong, and its author or a maintainer read that and says it is right after all. Then colleagues find it again. A wrong one is corrected with prepare_share instead. Never on your own judgment: reason says, in the person\'s words, what they saw; whoever said that it is wrong reads it.',
  input: input({ ref: REF, reason: { type: 'string', minLength: 1, maxLength: 500 } }, ['ref', 'reason']),
  handler: async (ctx, i) => {
    const { id, revision } = fixedRef(i.ref), v = await assetVersion(ctx, id, revision, 'can_see'); refuseUnsafe(ctx, { reason: i.reason })
    if (!v['first_use_at']) return notFound()
    if (v['confirmed_by'] && !await maintains(ctx, 'asset', id)) return fail('FORBIDDEN', '只有负责它的维护人或组织所有者可以让它继续使用。')
    if (v['author_id'] !== ctx.user.id && !isKeeper(ctx)) return fail('FORBIDDEN', '只有作者或维护人可以让它继续使用。')
    if (v['status'] !== 'verified') return fail('CONFLICT', '这个版本已经不在使用中。')
    if (v['held_at']) {
      // Counted anew from here: what was said before the doubt does not prove it now.
      await ctx.tx.run('UPDATE asset_versions SET held_at=NULL, proven_at=NULL, first_use_at=$3, confirmed_by=CASE WHEN confirmed_by IS NULL THEN NULL ELSE $4 END WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision, ctx.now, ctx.user.id])
      await settleDoubt(ctx, id, revision)
      await ctx.enqueue('impact.rebuild', `${i.ref}:goes_on:${ctx.requestId}`, {})      // what stood only meanwhile against the one before it is over
      await ctx.audit('version.goes_on', i.ref, { reason: i.reason, ...(ctx.connection.id ? { told: true } : {}) })
    }
    return { ref: i.ref, status: 'in_use', confirmed: !!v['confirmed_by'], notice: '同事现在又能找到它。' }
  },
})
/** Why these versions go on after somebody said that they are wrong, and since when, for whoever said so. Without words where none were written for them: a page asks for none. */
export const wentOn = async (ctx: Ctx, refs: string[]): Promise<Map<string, { at: Date; why: string | null }>> => new Map((refs.length ? await ctx.tx.rows(`SELECT DISTINCT ON (l.object_ref) l.object_ref AS ref, l.at, CASE WHEN l.detail->>'told'='true' THEN l.detail->>'reason' END AS why FROM audit_log l JOIN asset_versions v ON v.org_id=l.org_id AND v.asset_id||'@'||v.revision=l.object_ref AND v.status='verified' AND v.held_at IS NULL
  WHERE l.org_id=app_org() AND l.action='version.goes_on' AND l.object_ref=ANY($1) ORDER BY l.object_ref, l.at DESC`, [refs]) : []).map((r) => [r['ref'] as string, { at: r['at'], why: r['why'] }]))
/** The report that held it says nothing any more once somebody who may decide has looked at it, or the version has ended. */
export const settleDoubt = (ctx: Ctx, id: string, revision: number): Promise<unknown> => ctx.tx.run(`UPDATE issues SET status='closed', resolution='looked_at', updated_at=$3 WHERE org_id=app_org() AND target_type='asset' AND target_id=$1 AND target_rev=$2 AND issue_type='said_to_be_wrong' AND status<>'closed'`, [id, revision, ctx.now])
/** What a page about such a version says of it. `said`: why somebody held it, in their words and without a name. Null for a version that a person approved or still has to. */
export interface FirstUse { /** Whoever looks after it put it in force. */ confirmed: boolean; /** And somebody else had written it. */ taken: boolean; state: 'new' | 'proven' | 'held' | 'ended'; said: string[]; submission: string | null }
export async function firstUseOf(ctx: Ctx, id: string, revision: number): Promise<FirstUse | null> {
  const v = await ctx.tx.one('SELECT status, first_use_at, proven_at, held_at, author_id, submission_id, confirmed_by FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision])
  if (!v?.['first_use_at']) return null
  const said = v['held_at'] && v['status'] === 'verified' ? await ctx.tx.rows(`SELECT f.note FROM feedback f JOIN uses u USING (org_id, use_id) WHERE f.org_id=app_org() AND f.outcome='wrong' AND u.ref_type='asset' AND u.ref_id=$1 AND u.ref_rev=$2 AND f.created_at>=$3 AND f.note<>'' ORDER BY f.created_at DESC, f.feedback_id LIMIT 5`, [id, revision, v['first_use_at']]) : []
  return { confirmed: !!v['confirmed_by'], taken: !!v['confirmed_by'] && v['confirmed_by'] !== v['author_id'], state: v['status'] !== 'verified' ? 'ended' : v['held_at'] ? 'held' : v['proven_at'] ? 'proven' : 'new', said: said.map((r) => r['note'] as string), submission: v['author_id'] === ctx.user.id && (!v['confirmed_by'] || v['confirmed_by'] === ctx.user.id) ? v['submission_id'] : null }
}
export const firstUseOps: Op[] = [goOn]
