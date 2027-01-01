/**
 * What an owner decides about people and the whole organization, asked for in the conversation: the agent fills it in, and the owner looks once and
 * presses once. As with an approval (assets/prepared.ts) it proves nothing and does nothing. The page works everything out anew with the owner's own
 * rights (act.ts) and runs the operation itself, so nothing that only a page may show goes back to the agent.
 */
import { defineOp, type Ctx, type Op, type Permission } from '#core/types.ts'
import { admit, DAY, ENDED_NOW, validate } from '#core/execute.ts'
import { goesOn, refuseWhenStopped } from '#core/stop.ts'
import { fail } from '#core/errors.ts'
import { canonical, FILLED_IN, PREPARED_STEP } from '#core/util.ts'
import { documentOps } from '../assets/documents.ts'
import { exportOps } from './exports.ts'
import { identityOps, openFor, openInvitation } from './identity.ts'

export type Prepared = typeof FILLED_IN[number]
export interface PreparedStep { step: Prepared; emails?: string[]; user_id?: string; permissions?: Permission[]; expires_in_hours?: number; type?: 'asset' | 'capability'; id?: string; keep_days?: number; scope?: unknown; invitation_id?: string; ref?: string; replaces?: string }

const opOf = new Map([...identityOps, ...exportOps, ...documentOps].map((o) => [o.name, o])), HOUR = 60, MOST = 20
/** The operation with its own input: once, or for each address. */
export function stepsOf({ step, emails, replaces: _, ...rest }: PreparedStep): { step: Prepared; inputs: Record<string, any>[] } {
  if (step === 'revoke_invite') return { step, inputs: [rest] }
  return { step, inputs: step === 'invite_member' ? [...new Set((emails ?? []).map((x) => x.trim().toLowerCase()))].map((email) => ({ email, ...rest })) : [{ ...rest, ...(emails ? { emails } : {}) }] }
}
/** Whom or what it is about: a later one about the same takes the place of the earlier. */
const about = (i: PreparedStep): string => canonical([i.step, i.step === 'invite_member' ? stepsOf(i).inputs.map((x) => x['email']).sort() : i.step === 'assign_maintainer' ? [i.type, i.id] : i.user_id ?? i.invitation_id ?? i.ref ?? null] as never)

const prepare = defineOp<PreparedStep, unknown>({
  name: PREPARED_STEP, title: '替所有者填好一件事', scope: 'org', allow: ['owner'], write: true, allowWhenPaused: true,
  description: 'Use when an owner asks in the conversation to invite people, change what a member may do, remove a member, choose who looks after an item, take back an open invitation, export the organization\'s content or close the organization. Fill in only what they said; ask for whatever is missing and never guess whom they mean (list_members gives user_id). Returns confirm_url: they look at it there and press once, nothing to fill in. Nothing happens until then. Needed by step: invite_member emails; set_member_permissions user_id, permissions; remove_member user_id; assign_maintainer type, id, user_id; request_export nothing (scope if they want only a part); request_org_closure keep_days, which the owner has to choose; revoke_invite the one address in emails.',
  input: { type: 'object', additionalProperties: false, required: ['step'], properties: {
    step: { enum: [...FILLED_IN] },
    emails: { type: 'array', minItems: 1, maxItems: MOST, uniqueItems: true, items: { type: 'string', maxLength: 200 }, description: 'For invite_member: the address each of them signs in with. Several only for ordinary members. For revoke_invite: the one address that was invited.' },
    user_id: { type: 'string', minLength: 1, maxLength: 200, description: 'The member it is about, or who looks after the item from now on.' },
    permissions: { type: 'array', items: { enum: ['member', 'maintainer', 'owner'] }, uniqueItems: true, maxItems: 3, description: 'invite_member: default member. set_member_permissions: the complete new set. maintainer looks after content; owner manages members and exports.' },
    expires_in_hours: { type: 'integer', minimum: 1, maximum: 720, description: 'For invite_member. Default 72.' },
    type: { enum: ['asset', 'capability'], description: 'For assign_maintainer.' }, id: { type: 'string', minLength: 1, maxLength: 200, description: 'For assign_maintainer: the id of the item, without a version.' },
    ref: { type: 'string', minLength: 1, maxLength: 100, description: 'For erase_document: the kept one, such as doc@1.' },
    keep_days: { type: 'integer', minimum: 0, maximum: 3650, description: 'For request_org_closure: how many days the content is kept. No default; ask.' },
    scope: { ...((opOf.get('request_export')!.input as any).properties.scope as object), description: 'For request_export. Default "all".' },
    replaces: { type: 'string', maxLength: 100, description: 'The intent_id of an earlier one that was filled in wrongly. It can no longer be pressed then.' },
  } },
  confirm: async (ctx, i) => {
    // Which one it is was found here, by the address: an agent is not told what is open. The page asks about exactly this one.
    if (i.step === 'revoke_invite') {
      if (i.emails?.length !== 1) fail('INVALID', '请写一个邮箱：要撤回发给谁的邀请。', { missing: ['emails'] })
      i.invitation_id = await openFor(ctx, i.emails![0]!); delete i.emails
    }
    const op = opOf.get(i.step)!, { inputs } = stepsOf(i)
    // Role, pauses and form first, as the page will ask for them. Only the trust in the session is left out: it is the page that has it.
    const shut = (await ctx.tx.one('SELECT access_paused, writes_paused FROM orgs WHERE id=$1', [ctx.org.id])) as { access_paused: boolean; writes_paused: boolean }
    if (!inputs.length) fail('INVALID', '请先问本人要邀请谁，再填对方登录用的邮箱。', { missing: ['emails'] })
    for (const input of inputs) {
      await admit(ctx.env, ctx.tx, op, { ...ctx.org, trusted: true }, shut, input)
      const problems = validate(op.input, input)
      if (problems.length) fail('INVALID', '输入格式不正确。', { problems })
    }
    if (!goesOn(op)) await refuseWhenStopped(ctx.tx)
    const more = (i.permissions ?? []).some((p) => p !== 'member')
    if (inputs.length > 1 && more) fail('INVALID', '维护人和所有者要一个一个邀请。')
    if (i.step === 'request_org_closure' && (await ctx.tx.one(`SELECT count(*)::int AS n FROM memberships WHERE org_id=$1 AND status='active'`, [ctx.org.id]))!['n'] > 1) fail('PRECONDITION', '组织里还有其他成员，不能这样注销。请先移除其他成员。')
    // What is wrong already is said now and not to the person later. What the preview would show stays here. An export is counted only on the page.
    if (i.step !== 'request_export') for (const input of inputs) await (op.confirm ? op.confirm(ctx, structuredClone(input)) : openInvitation(ctx, input['invitation_id']))
    await endEarlier(ctx, i)
    return { preview: { step: i.step }, ttlMinutes: i.permissions?.includes('owner') || ['remove_member', 'request_export', 'request_org_closure', 'erase_document'].includes(i.step) ? HOUR : DAY }
  },
  handler: async () => fail('CONFIRMATION_REQUIRED', '请本人打开 confirm_url，在页面上按一次。'),
})
export const prepareOps: Op[] = [prepare]

async function endEarlier(ctx: Ctx, i: PreparedStep): Promise<void> {
  const open = await ctx.tx.rows(`SELECT id, payload FROM confirmations WHERE user_id=$1 AND org_id=$2 AND action=$3 AND status='pending' AND expires_at>$4 FOR UPDATE`, [ctx.user.id, ctx.org.id, PREPARED_STEP, ctx.now])
  const ends = open.filter((c) => c['id'] === i.replaces || about(c['payload']) === about(i)).map((c) => c['id'] as string)
  if (open.length - ends.length >= MOST) fail('PRECONDITION', `已经有 ${MOST} 件在等本人处理。请先把这个地址给他：${ctx.env.appOrigin}/confirm`)
  if (ends.length) await ctx.tx.run(`${ENDED_NOW(2)} WHERE id=ANY($1)`, [ends, ctx.now])
}
