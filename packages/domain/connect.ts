/**
 * What a person does with their own client connections on the trusted pages, over the same functions as the operations
 * in ops/identity.ts. The caller is a browser session, never a model: nothing in packages/domain/ops may import this file.
 */
import type { ClientKind, Ctx, Env, OrgScope } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { validate, withOrg } from '#core/execute.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { newId, sha256 } from '#core/util.ts'
import { checkNewOrg, endConnection, join, makeOrg, mayCreate, NEW_ORG, openInvites, ownConnections, stopLookup } from '#ops/identity.ts'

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

/** What the consent page may offer besides the person's organizations. */
export const newcomerChoices = (env: Env, userId: string) => asPerson(env, userId, NO_CONNECTION, async (ctx) => ({
  invitations: await openInvites(ctx),
  mayCreate: await mayCreate(ctx).then(() => true, (e: unknown) => { if (e instanceof AppError) return false; throw e }),
}))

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
    return true
  })
}
async function organization(ctx: Ctx, choice: Choice): Promise<string | null> {
  if (choice.kind === 'org') return choice.id
  if (choice.kind === 'invite') return (await join(ctx, choice.id)).org_id
  if (choice.kind !== 'new') return null
  if (validate(NEW_ORG, { name: choice.name }).length) return fail('INVALID', '请填写组织名称：1 到 120 个字，不能只有空格，也不能含有不可见的字符。')
  await checkNewOrg(ctx, choice.name)
  return (await makeOrg(ctx, choice.name, true)).org_id      // the page said that members may switch automatic lookup on
}

export const viewConnections = (env: Env, userId: string): Promise<Row[]> => asPerson(env, userId, NO_CONNECTION, ownConnections)
/** Switching on is only here: it takes the person, on a page that says what is sent. A connection without an organization has nothing to look up. */
export const changeConnection = (env: Env, userId: string, id: string, change: 'on' | 'off' | 'disconnect') => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  if (change === 'disconnect') return void await endConnection(ctx, id)
  if (change === 'off') return void await stopLookup(ctx, id)
  if (!await ctx.tx.run(`UPDATE connections SET auto_lookup_at=coalesce(auto_lookup_at,$3) WHERE id=$1 AND user_id=$2 AND status='active' AND (mode='session' OR bound_org IS NOT NULL)`, [id, userId, ctx.now])) notFound()
})
