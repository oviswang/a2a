/**
 * What the page behind an invitation shows and does (apps/service/pages/join.ts). Joining there makes somebody a member and nothing else: no client is
 * connected, and automatic lookup stays off. The caller is a browser session, never a model: nothing in packages/domain/ops may import this file.
 */
import type { Env, Permission } from '#core/types.ts'
import { refuseWhenStopped } from '#core/stop.ts'
import { plainName } from '#core/util.ts'
import { decline, join, looksItself, ownConnections, ownOrgs, toldApart } from '#ops/identity.ts'
import { asPerson, NO_CONNECTION } from './connect.ts'

/** One of this person's clients. `uses`: the organization it always uses, null if none, undefined where it asks for each session. `looks`: it looks things up there by itself. */
export interface Client { kind: string; called: string | null; agent: string | null; uses?: string | null; looks?: boolean }
/** `unknown` is all that somebody else learns, whether the invitation exists or not. `over`: expired, withdrawn, declined, or used by somebody who has left since. */
export type Joining = { state: 'unknown'; email: string | null } | { state: 'over'; org: string; inviter: string; declined: boolean }
  | { state: 'open'; org: string; inviter: string; address: string | null; permissions: Permission[]; expires: Date } | { state: 'member'; org: string; here: Client[]; others: Client[] }

export const viewJoining = (env: Env, userId: string, id: string): Promise<Joining> => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  const i = await ctx.tx.one('SELECT org_id, org_name, inviter_alias, inviter_email, permissions, expires_at, status FROM invitations WHERE invitation_id=$1 AND (target_user=$2 OR target_email=$3)', [id, userId, ctx.user.email])
  if (!i) return { state: 'unknown', email: ctx.user.email }
  const mine = (await ownOrgs(ctx)).find((o) => o.id === i['org_id']), org = await toldApart(ctx, i['org_id'], plainName(mine?.name ?? i['org_name'])), inviter = plainName(i['inviter_alias'])
  if (!mine) return i['status'] === 'pending' && i['expires_at'] > ctx.now ? { state: 'open', org, inviter, address: i['inviter_email'], permissions: i['permissions'], expires: i['expires_at'] } : { state: 'over', org, inviter, declined: i['status'] === 'declined' }
  const here: Client[] = [], others: Client[] = []
  for (const c of (await ownConnections(ctx)).filter((c) => c['ready'])) {
    const client = { kind: c['client_kind'], called: c['called'], agent: c['agent'] }
    if (c['mode'] === 'session') others.push(client)
    else if (c['org_name'] && c['bound_org'] === i['org_id']) here.push({ ...client, looks: looksItself(env, c) })
    else others.push({ ...client, uses: c['org_name'] && await toldApart(ctx, c['bound_org'], plainName(c['org_name'])) })
  }
  return { state: 'member', org, here, others }
})
export const answerJoining = (env: Env, userId: string, id: string, answer: 'join' | 'decline'): Promise<unknown> => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  if (answer === 'decline') return decline(ctx, id)
  await refuseWhenStopped(ctx.tx)
  return join(ctx, id)
})
