/**
 * Ordinary methods are used first and proven by their use: in force as soon as their author agreed and the checks here passed, and marked as new until
 * two others used it and said that it worked. One word that it is wrong holds it back until its author or a maintainer looked.
 * Nothing here says that a method is right. That is why it is never shown as approved.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef } from '#core/util.ts'
import type { Kind } from '#contracts/kinds.ts'
import { assetVersion, isKeeper } from '../access.ts'
import { accept } from './accept.ts'
import { fixedRef, input, REF } from './common.ts'
import { STOPPED_BY } from './stop.ts'

/** Ways of working and what happened with them. What an organization holds to, such as facts, standards, decisions, results and rights, is for a person to approve. */
const KINDS_USED_FIRST: ReadonlySet<Kind> = new Set<Kind>(['skill', 'workflow', 'success', 'failure'])
/** A failure that speaks against a version here, or a severe one, may stop what others rely on. */
const speaksAgainst = (p: Asked): boolean => p.kind === 'failure' && (p.content.details['severity'] !== 'normal' || /@[1-9]/.test(JSON.stringify([p.content.payload, p.content.details])))
/** So many others have to say that it worked. */
export const PROOF = 2
/** So many methods a day one person may keep by saying yes in the conversation. More than that go to the page. */
export const CHAT_YES_A_DAY = 10
export const NEW_METHOD = '新方法，还没有经过验证，只作参考。用完以后，请告诉 A2A 这次合不合用。'
export const PROVEN = '已验证：至少两位同事用过，都说有效。没有经过逐项检查。'
export const HELD = '有同事说这个方法不对，现在先不要使用。等作者或维护人看过再说。'

interface Asked { kind: Kind; audience: string; asset_id: string; base_revision: number; reviewer_id: string | null; review_first?: true; stops_base?: { why: string }; content: { payload: Record<string, any>; details: Record<string, any> } }
/** Whether this one may work before anybody approved it. `copy`, `runs`: found by the preview, which stops the same text twice and commands that run a program unasked. */
export async function usedFirst(ctx: Ctx, p: Asked, { ready, copy, runs }: { ready: boolean; copy: boolean; runs: boolean }): Promise<boolean> {
  if (!ready || copy || runs || p.review_first || p.reviewer_id || p.audience !== 'org' || !KINDS_USED_FIRST.has(p.kind) || speaksAgainst(p)) return false
  if (!(await ctx.tx.one('SELECT use_first FROM orgs WHERE id=$1', [ctx.org.id]))!['use_first']) return false
  if (!p.base_revision) return true
  // One's own that nobody approved may be bettered in the same way, also after one stopped it oneself, or while stopping it as wrong. Whatever a person approved, a colleague wrote or a colleague stopped is not replaced by one person's word.
  return !!await ctx.tx.one(`SELECT 1 FROM asset_versions v WHERE v.org_id=app_org() AND v.asset_id=$1 AND v.revision=$2 AND v.author_id=$3 AND v.first_use_at IS NOT NULL AND (v.status='verified' AND (v.proven_at IS NULL OR $4) OR ${STOPPED_BY('$3')}) AND NOT EXISTS (SELECT 1 FROM asset_versions w WHERE w.org_id=v.org_id AND w.asset_id=v.asset_id AND w.verified_at IS NOT NULL AND w.first_use_at IS NULL)`, [p.asset_id, p.base_revision, ctx.user.id, !!p.stops_base])
}
/** Puts a submitted proposal in force. Nobody decided on it, so nobody is written down as having done so. */
export async function startUse(ctx: Ctx, s: Row): Promise<Row> {
  const { alias } = (await ctx.tx.one('SELECT alias FROM memberships WHERE org_id=$1 AND user_id=$2', [ctx.org.id, s['submitter_id']]))!
  const { revision } = await accept(ctx, { ...s, submitter: alias }), ref = formatRef(s['asset_id'], revision), change = s['content'].change
  await ctx.tx.run(`UPDATE asset_versions SET status='verified', verified_at=$3, first_use_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [s['asset_id'], revision, ctx.now])
  const kept = change ? JSON.stringify({ title: s['content'].title, change }) : null
  const done = await ctx.tx.one(`UPDATE submissions SET status='accepted', content=$3, result_revision=$4, version=version+1, resolved_at=$5 WHERE org_id=$1 AND submission_id=$2 RETURNING *`, [ctx.org.id, s['submission_id'], kept, revision, ctx.now])
  await ctx.audit('version.used_first', ref, { submission: s['submission_id'], by_chat: s['by_chat'] })
  return done!
}

/** What somebody who used it says of it. Returns what that changed. A version that a person approved is not touched. */
export async function heard(ctx: Ctx, use: Row, outcome: 'worked' | 'wrong'): Promise<'held' | 'proven' | null> {
  if (use['ref_type'] !== 'asset') return null
  const v = await ctx.tx.one('SELECT author_id, status, first_use_at, proven_at, held_at FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2 FOR UPDATE', [use['ref_id'], use['ref_rev']]), ref = formatRef(use['ref_id'], use['ref_rev'])
  if (!v?.['first_use_at'] || v['status'] !== 'verified') return null
  const set = (sql: string) => ctx.tx.run(`UPDATE asset_versions SET ${sql} WHERE org_id=app_org() AND asset_id=$1 AND revision=$2`, [use['ref_id'], use['ref_rev'], ctx.now])
  if (outcome === 'wrong') {
    if (v['held_at']) return null
    await set('held_at=$3, proven_at=NULL')
    await ctx.enqueue('impact.rebuild', `${ref}:held:${ctx.requestId}`, { cause: 'version_held', ref })
    await ctx.audit('version.held', ref)
    return 'held'
  }
  if (v['proven_at'] || v['held_at']) return null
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
  description: 'Resume a held version. Only when somebody had said that it is wrong, and its author or a maintainer read that and says it is right after all. Then colleagues find it again, as new and not yet proven. A wrong one is corrected with prepare_share instead. Never on your own judgment: reason says, in the person\'s words, what they saw.',
  input: input({ ref: REF, reason: { type: 'string', minLength: 1, maxLength: 500 } }, ['ref', 'reason']),
  handler: async (ctx, i) => {
    const { id, revision } = fixedRef(i.ref), v = await assetVersion(ctx, id, revision, 'can_see')
    if (v['author_id'] !== ctx.user.id && !isKeeper(ctx)) return fail('FORBIDDEN', '只有作者或维护人可以让它继续使用。')
    if (!v['first_use_at']) return notFound()
    if (v['status'] !== 'verified') return fail('CONFLICT', '这个版本已经不在使用中。')
    if (v['held_at']) {
      // Counted anew from here: what was said before the doubt does not prove it now.
      await ctx.tx.run('UPDATE asset_versions SET held_at=NULL, proven_at=NULL, first_use_at=$3 WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision, ctx.now])
      await settleDoubt(ctx, id, revision)
      await ctx.audit('version.goes_on', i.ref, { reason: i.reason })
    }
    return { ref: i.ref, status: 'in_use', notice: '同事现在又能找到它。它仍然标为新方法，要重新验证。' }
  },
})
/** The report that held it says nothing any more once somebody who may decide has looked at it, or the version has ended. */
export const settleDoubt = (ctx: Ctx, id: string, revision: number): Promise<unknown> => ctx.tx.run(`UPDATE issues SET status='closed', resolution='looked_at', updated_at=$3 WHERE org_id=app_org() AND target_type='asset' AND target_id=$1 AND target_rev=$2 AND issue_type='said_to_be_wrong' AND status<>'closed'`, [id, revision, ctx.now])
/** What a page about such a version says of it. `said`: why somebody held it, in their words and without a name. Null for a version that a person approved or still has to. */
export interface FirstUse { state: 'new' | 'proven' | 'held' | 'ended'; said: string[]; submission: string | null }
export async function firstUseOf(ctx: Ctx, id: string, revision: number): Promise<FirstUse | null> {
  const v = await ctx.tx.one('SELECT status, first_use_at, proven_at, held_at, author_id, submission_id FROM asset_versions WHERE org_id=app_org() AND asset_id=$1 AND revision=$2', [id, revision])
  if (!v?.['first_use_at']) return null
  const said = v['held_at'] && v['status'] === 'verified' ? await ctx.tx.rows(`SELECT f.note FROM feedback f JOIN uses u USING (org_id, use_id) WHERE f.org_id=app_org() AND f.outcome='wrong' AND u.ref_type='asset' AND u.ref_id=$1 AND u.ref_rev=$2 AND f.created_at>=$3 AND f.note<>'' ORDER BY f.created_at DESC, f.feedback_id LIMIT 5`, [id, revision, v['first_use_at']]) : []
  return { state: v['status'] !== 'verified' ? 'ended' : v['held_at'] ? 'held' : v['proven_at'] ? 'proven' : 'new', said: said.map((r) => r['note'] as string), submission: v['author_id'] === ctx.user.id ? v['submission_id'] : null }
}
export const firstUseOps: Op[] = [goOn]
