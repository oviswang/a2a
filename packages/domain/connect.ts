/**
 * What a person does with their own client connections on the trusted pages, over the same functions as the operations
 * in ops/identity.ts. The caller is a browser session, never a model: nothing in packages/domain/ops may import this file.
 */
import type { ClientKind, Ctx, Env, OrgScope } from '#core/types.ts'
import { validate, withOrg } from '#core/execute.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { refuseWhenStopped } from '#core/stop.ts'
import { newId, sha256 } from '#core/util.ts'
import { checkNewOrg, endConnection, invitedLookup, join, makeOrg, mayCreate, NEW_ORG, noteLookup, openInvites, ownConnections, ownOrgs, stopLookup, switchOrgLookup } from '#ops/identity.ts'

/** Which organization a new connection uses. `invite` and `new` first make the person a member of it. */
export type Choice = { kind: 'session' } | { kind: 'none' } | { kind: 'org' | 'invite'; id: string } | { kind: 'new'; name: string }
type Connection = Ctx['connection']
const NO_CONNECTION: Connection = { id: '', epoch: 1, clientKind: 'other', mode: 'single_org', autoLookupAt: null }

/** One transaction in which the shared functions see this person as their caller. */
const asPerson = <T>(env: Env, userId: string, connection: Connection, fn: (ctx: Ctx) => Promise<T>): Promise<T> => env.db.tx({ user: userId }, async (tx) => {
  const u = await tx.one('SELECT alias, verified_email FROM users WHERE id=$1', [userId])
  if (!u) return notFound()
  await tx.setScope({ user: userId, email: u['verified_email'] })
  return fn(withOrg({ env, tx, now: env.now(), requestId: newId('req'), user: { id: userId, alias: u['alias'], email: u['verified_email'] }, connection }, undefined as unknown as OrgScope))
})

/** What the consent page may offer. `lookup`: whether the organization lets members' agents look things up by themselves. */
export const viewChoices = (env: Env, userId: string) => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  const orgs = await ownOrgs(ctx), invitations = []
  for (const i of await openInvites(ctx)) invitations.push({ ...i, lookup: await invitedLookup(ctx, i.org_id) })
  return { orgs, invitations, mayCreate: await mayCreate(ctx).then(() => true, (e: unknown) => { if (e instanceof AppError) return false; throw e }) }
})

/**
 * Turns one approved authorization into one connection, and first joins or creates the organization it is for. All of it happens or
 * none, so after a refusal the person can choose again. Returns false when this authorization was already answered.
 */
export function openConnection(env: Env, userId: string, a: { uid: string; clientId: string; clientKind: ClientKind; grantId: string; scopes: string[]; choice: Choice; autoLookup: boolean }): Promise<boolean> {
  const { choice } = a, connection: Connection = { id: newId('conn'), epoch: 1, clientKind: a.clientKind, mode: choice.kind === 'session' ? 'session' : 'single_org', autoLookupAt: a.autoLookup && choice.kind !== 'none' ? env.now() : null }
  return asPerson(env, userId, connection, async (ctx) => {
    // A second submission waits here for the first, and goes on only if that one failed.
    if (!await ctx.tx.run(`INSERT INTO oauth_store(model,id,payload,expires_at) VALUES ('ConsentGiven',$1,'{}',now()+interval '1 hour') ON CONFLICT DO NOTHING`, [sha256(a.uid)])) return false
    const org = await organization(ctx, choice)
    const m = org === null ? undefined : await ctx.tx.one(`SELECT epoch FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active'`, [org, userId])
    if (org !== null && !m) fail('NOT_FOUND', '没有找到可访问的组织。')
    await ctx.tx.run(`INSERT INTO connections(id,user_id,client_id,grant_id,client_kind,mode,bound_org,bound_membership_epoch,scopes,auto_lookup_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [connection.id, userId, a.clientId, a.grantId, connection.clientKind, connection.mode, org, m?.['epoch'] ?? null, a.scopes, connection.autoLookupAt])
    if (connection.autoLookupAt) await noteLookup(ctx, connection.id, true)
    return true
  })
}
async function organization(ctx: Ctx, choice: Choice): Promise<string | null> {
  if (choice.kind === 'org') return choice.id
  if (choice.kind === 'invite' || choice.kind === 'new') await refuseWhenStopped(ctx.tx)
  if (choice.kind === 'invite') return (await join(ctx, choice.id)).org_id
  if (choice.kind !== 'new') return null
  if (validate(NEW_ORG, { name: choice.name }).length) return fail('INVALID', '请填写组织名称：1 到 120 个字，不能只有空格，也不能含有不可见的字符。')
  await checkNewOrg(ctx, choice.name)
  return (await makeOrg(ctx, choice.name, true)).org_id      // the page said that members may switch automatic lookup on
}

export const viewConnections = (env: Env, userId: string) => asPerson(env, userId, NO_CONNECTION, async (ctx) => ({ connections: await ownConnections(ctx), orgs: await ownOrgs(ctx) }))
/** The same switch as set_org_controls. This page is the owner's approval, so it needs no second one, and any client will do. */
export const changeOrgLookup = (env: Env, userId: string, orgId: string, on: boolean): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => switchOrgLookup(ctx, orgId, on))
/** Switching on is only here: it takes the person, on a page that says what is sent. A connection without an organization has nothing to look up. */
export const changeConnection = (env: Env, userId: string, id: string, change: 'on' | 'off' | 'disconnect') => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  if (change === 'disconnect') return void await endConnection(ctx, id)
  if (change === 'off') return void await stopLookup(ctx, id)
  const c = await ctx.tx.one(`SELECT auto_lookup_at FROM connections WHERE id=$1 AND user_id=$2 AND status='active' AND (mode='session' OR bound_org IS NOT NULL) FOR UPDATE`, [id, userId])
  if (!c) return notFound()
  if (c['auto_lookup_at']) return                            // agreed already: it counts from then
  await ctx.tx.run('UPDATE connections SET auto_lookup_at=$2 WHERE id=$1', [id, ctx.now])
  await noteLookup(ctx, id, true)
})
