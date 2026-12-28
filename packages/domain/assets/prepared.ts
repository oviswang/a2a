/**
 * A check and an approval that the person spoke of in the conversation: the agent writes down what they said, and they look once and press once.
 * What an agent hands in here proves nothing and does nothing. It waits for a day as a filled-in form that only the person can press, on a page
 * that works everything out anew with their own rights (act.ts). So nothing about the version goes back to the agent, not even that others objected.
 */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import { DAY, ENDED_NOW } from '#core/execute.ts'
import { fail, notFound } from '#core/errors.ts'
import { doUrl, PREPARED_APPROVAL } from '#core/util.ts'
import { assetVersion, isKeeper } from '../access.ts'
import { authorsOf, nodeRef, unjudged } from '../capabilities/graph.ts'
import { checkText } from '../capabilities/text.ts'
import { fixedRef, input, REF } from './common.ts'

/** What somebody who tried it can say of it beside the result, by the number of the point in the general standard. The other two are the trial itself and what the press says. */
export const MENTIONED = { when_to_use: 1, steps_clear: 2, limits_written: 5 } as const
export interface PreparedApproval { ref: string; tried?: string; saw?: string; verdict?: 'pass' | 'fail'; mentioned?: (keyof typeof MENTIONED)[]; reason?: string }

const prepare = defineOp<PreparedApproval, unknown>({
  name: PREPARED_APPROVAL, title: '检查和批准', scope: 'org', write: true,
  description: 'Use when the person wants to check or approve something that waits. First show them what it says (get_version). Then ask one open question: what did they try it on, and how did it go? Write down only what they answer, in their words: tried is the example, saw what they saw, verdict their conclusion. Never fill in, suggest or guess an answer: without a trial of their own, do not call this, and say that they can try it first or leave it. mentioned lists only points they spoke of themselves. Returns confirm_url: they read it all there and press once, nothing else to fill in. Nothing is recorded or approved until then. For an ordinary method that only has to become usable, start_use is simpler.',
  input: input({
    ref: { ...REF, description: 'The fixed version, such as skill@2.' }, tried: { type: 'string', minLength: 2, maxLength: 100, description: 'What the person tried it on: a short name in their words, without private details of customers.' }, saw: { type: 'string', minLength: 2, maxLength: 2000, description: 'What they say they saw, in their words. The author can read it, without their name.' },
    verdict: { enum: ['pass', 'fail'], description: 'The conclusion they gave.' }, mentioned: { type: 'array', items: { enum: Object.keys(MENTIONED) }, uniqueItems: true, maxItems: 3, description: 'Only what they said themselves is fine: when_to_use (it says when to use it and when not), steps_clear (somebody else can follow it), limits_written (known limits are written down).' },
    reason: { type: 'string', minLength: 2, maxLength: 1000, description: 'Why they approve it, if they gave a reason beside the trial.' },
  }, ['ref']),
  confirm: async (ctx, i) => {
    for (const [k, x] of Object.entries({ tried: i.tried, saw: i.saw, reason: i.reason })) if (x) checkText(x, k)
    const at = fixedRef(i.ref), node = { type: 'asset' as const, ...at }, v = await assetVersion(ctx, at.id, at.revision, 'can_see'), page = doUrl(ctx.env, `version/${i.ref}`)
    if ((await authorsOf(ctx.tx, [node])).has(ctx.user.id)) return fail('FORBIDDEN', '这是本人自己提交的内容，要由另一位维护人检查和批准。')
    if (v['status'] !== 'candidate') return fail('PRECONDITION', '这个版本现在不等检查或批准。')
    const checks = (await unjudged(ctx, [node])).has(nodeRef(node))
    if (!checks && !isKeeper(ctx)) return fail('PRECONDITION', '本人这一步已经完成，接下来由维护人处理。')
    if (checks && !(i.tried && i.saw && i.verdict)) return fail('INVALID', '请先问本人：拿什么试过，结果怎样。没有试过就不要填写。', { missing: (['tried', 'saw', 'verdict'] as const).filter((k) => !i[k]), page })
    // The last word counts: what they said before about the same version waits no longer.
    await ctx.tx.run(`${ENDED_NOW(1)} WHERE user_id=$2 AND org_id=app_org() AND action=$3 AND status='pending' AND payload->>'ref'=$4`, [ctx.now, ctx.user.id, PREPARED_APPROVAL, i.ref])
    return { preview: { ref: i.ref }, ttlMinutes: DAY }
  },
  // The press runs the check and the approval themselves. Whoever comes here did not press.
  handler: async () => fail('CONFIRMATION_REQUIRED', '请本人打开 confirm_url，在页面上按一次。'),
})
export const preparedOps: Op[] = [prepare]
/** Once the person has checked or approved a version, whatever an agent wrote down for it is done with. `only`: the one that was pressed must still wait. */
export async function donePrepared(c: Ctx, ref: string, only?: string): Promise<void> {
  const n = await c.tx.run(`UPDATE confirmations SET status='consumed', consumed_at=$1, payload=NULL, preview=NULL WHERE user_id=$2 AND org_id=app_org() AND action=$3 AND status='pending' AND expires_at>$1 AND payload->>'ref'=$4 AND ($5::text IS NULL OR id=$5)`, [c.now, c.user.id, PREPARED_APPROVAL, ref, only ?? null])
  if (only && !n) notFound()
}
