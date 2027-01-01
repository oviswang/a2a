/**
 * What a person does with their own client connections on the trusted pages, over the same functions as the operations
 * in ops/identity.ts. The caller is a browser session, never a model: nothing in packages/domain/ops may import this file.
 */
import type { ClientKind, Ctx, Env, OrgScope } from '#core/types.ts'
import { validate, withOrg } from '#core/execute.ts'
import { AppError, fail, notFound } from '#core/errors.ts'
import { refuseWhenStopped } from '#core/stop.ts'
import { digestOf, newId, sha256, type Json } from '#core/util.ts'
import { BAD_ORG_NAME, beforeLeaving, checkNewOrg, type Closing, closingOf, endConnection, holdProposals, insideOwn, invitedLookup, join, leave, makeOrg, mayCreate, NEW_ORG, noteLookup, openInvites, ownConnections, ownOrgs, removeRestored, shut, stopLookup, stopLookupEverywhere, switchAskColleagues, switchOrgLookup, switchUseFirst } from '#ops/identity.ts'
import { goesWithYou } from './questions.ts'
import { whenLeaving } from './requests.ts'

/** Which organization a new connection uses. `invite` and `new` first make the person a member of it. */
export type Choice = { kind: 'session' } | { kind: 'none' } | { kind: 'org' | 'invite'; id: string } | { kind: 'new'; name: string }
type Connection = Ctx['connection']
export const CHANGED = '内容刚刚有变化，还没有执行。请重新核对。'
/** A page belongs to no client. What is done there stands in the ledger without a connection. */
export const NO_CONNECTION: Connection = { id: '', epoch: 1, clientKind: 'other', mode: 'single_org', autoLookupAt: null, chatYesAt: null, chatStepsAt: null, chatAsksAt: null, chatRulesAt: null }

/** One transaction in which the shared functions see this person as their caller, in no organization yet: insideOwn enters one. */
export const asPerson = <T>(env: Env, userId: string, connection: Connection, fn: (ctx: Ctx) => Promise<T>): Promise<T> => env.db.tx({ user: userId }, async (tx) => {
  const u = await tx.one('SELECT alias, verified_email FROM users WHERE id=$1', [userId])
  if (!u) return notFound()
  await tx.setScope({ user: userId, email: u['verified_email'] })
  return fn(withOrg({ env, tx, now: env.now(), requestId: newId('req'), user: { id: userId, alias: u['alias'], email: u['verified_email'] }, connection }, undefined as unknown as OrgScope))
})

/**
 * When this person agreed to automatic lookup for this very registration of a client, by organization. What they did last counts: nothing is left
 * of it once they switched it off, ended the connection or left the organization. A name proves nothing, so another registration never gets it.
 */
const agreedBefore = async (ctx: Ctx, clientId: string): Promise<Map<string, Date>> => new Map((await ctx.tx.rows(`SELECT DISTINCT ON (c.bound_org) c.bound_org, l.agreed, l.at
  FROM lookup_agreements l JOIN connections c ON c.id=l.connection_id AND c.user_id=l.user_id JOIN memberships m ON m.org_id=c.bound_org AND m.user_id=c.user_id AND m.status='active' AND m.joined_at<=l.at
  WHERE c.user_id=$1 AND c.client_id=$2 ORDER BY c.bound_org, l.at DESC, l.id DESC`, [ctx.user.id, clientId])).filter((l) => l['agreed']).map((l) => [l['bound_org'], l['at']]))

/**
 * What the consent page may offer. `lookup`: whether the organization lets members' agents look things up by themselves. `agreed`: see agreedBefore. `earlier`: the connections
 * this registration has, which the new one takes the place of. `last`: the organization it used last, also in one that has ended. `shared`: another account approved it too,
 * which says something only of a client on somebody's own computer (`local`): a hosted one may register once for everybody. `unsaid`: the names of the other connections that did not say which agent they serve.
 */
export const viewChoices = (env: Env, userId: string, clientId: string, local = false) => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  const agreed = await agreedBefore(ctx, clientId), all = (await ownConnections(ctx)).filter((c) => c['ready']), earlier = all.filter((c) => c['client_id'] === clientId).map((c) => ({ mode: c['mode'] as Connection['mode'], org: c['org_name'] ? { id: c['bound_org'] as string, name: c['org_name'] as string } : null }))
  const last = (await ctx.tx.one('SELECT bound_org FROM connections WHERE user_id=$1 AND client_id=$2 AND bound_org IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1', [userId, clientId]))?.['bound_org'] as string | undefined
  const shared = local && !!await ctx.tx.one(`SELECT 1 FROM oauth_store WHERE model='Grant' AND payload->>'clientId'=$1 AND payload->>'accountId'<>$2 LIMIT 1`, [clientId, userId])
  const orgs = (await ownOrgs(ctx)).map((o) => ({ ...o, agreed: agreed.get(o.id) })), invitations = []
  for (const i of await openInvites(ctx)) invitations.push({ ...i, lookup: await invitedLookup(ctx, i.org_id) })
  return { email: ctx.user.email, orgs, invitations, earlier, last, shared, unsaid: all.filter((c) => c['client_id'] !== clientId && !c['agent']).map((c) => c['called'] as string | null), mayCreate: await mayCreate(ctx).then(() => true, (e: unknown) => { if (e instanceof AppError) return false; throw e }) }
})

/** The active connections of this client that can act in this organization, or in any if `org` is null: one that chooses per session can act in all of them. */
const thatCanAct = async (ctx: Ctx, clientId: string, org: string | null, only: string): Promise<string[]> => (await ctx.tx.rows(`SELECT id FROM connections WHERE user_id=$1 AND client_id=$2 AND (mode='session' OR $3::text IS NULL OR bound_org=$3) AND status='active' AND ${only} ORDER BY id`, [ctx.user.id, clientId, org])).map((c) => c['id'])

/**
 * Turns one approved authorization into one connection, and first joins or creates the organization it is for. All of it happens or
 * none, so after a refusal the person can choose again. Returns false when this authorization was already answered.
 */
export function openConnection(env: Env, userId: string, a: { uid: string; clientId: string; clientKind: ClientKind; grantId: string; scopes: string[]; choice: Choice; autoLookup: boolean; /** That a yes in the conversation is enough, see CHAT. */ chat: boolean; agent?: string | undefined }): Promise<boolean> {
  const { choice } = a, chat = a.chat && choice.kind !== 'none' ? env.now() : null, connection: Connection = { id: newId('conn'), epoch: 1, clientKind: a.clientKind, mode: choice.kind === 'session' ? 'session' : 'single_org', autoLookupAt: a.autoLookup && choice.kind !== 'none' ? env.now() : null, chatYesAt: chat, chatStepsAt: chat, chatAsksAt: chat, chatRulesAt: chat }
  return asPerson(env, userId, connection, async (ctx) => {
    // A second submission waits here for the first, and goes on only if that one failed.
    if (!await ctx.tx.run(`INSERT INTO oauth_store(model,id,payload,expires_at) VALUES ('ConsentGiven',$1,'{}',now()+interval '1 hour') ON CONFLICT DO NOTHING`, [sha256(a.uid)])) return false
    const org = await organization(ctx, choice)
    const m = org === null ? undefined : await ctx.tx.one(`SELECT epoch FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active'`, [org, userId])
    if (org !== null && !m) fail('NOT_FOUND', '没有找到可访问的组织。')
    await ctx.tx.run(`INSERT INTO connections(id,user_id,client_id,grant_id,client_kind,mode,bound_org,bound_membership_epoch,scopes,auto_lookup_at,agent,${CHAT.join(',')}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$12,$12)`,
      [connection.id, userId, a.clientId, a.grantId, connection.clientKind, connection.mode, org, m?.['epoch'] ?? null, a.scopes, connection.autoLookupAt, a.agent ?? null, chat])
    if (connection.autoLookupAt) await noteLookup(ctx, connection.id, true)
    else if (choice.kind !== 'none') {      // asked again, and this time the answer was no: at once, whether or not anybody collects this sign-in, in every earlier connection of the same client that can act there
      const before = org !== null && (await agreedBefore(ctx, a.clientId)).has(org)
      for (const id of await thatCanAct(ctx, a.clientId, org, 'auto_lookup_at IS NOT NULL')) await stopLookup(ctx, id)
      if (before) await noteLookup(ctx, connection.id, false)
    }
    if (chat) await noteChat(ctx, connection.id, 'connection.chat_on')
    else if (choice.kind !== 'none') for (const id of await thatCanAct(ctx, a.clientId, org, `coalesce(${CHAT.join(',')}) IS NOT NULL`)) await agreeInChat(ctx, id, false, CHAT, 'connection.chat_off')      // without the tick, for the same reason
    return true
  })
}
/**
 * The client has fetched the tokens of this authorization. One registration keeps one token, so an earlier connection of it is no longer anybody's; one that was approved
 * later and not fetched yet may still come. Never by name: that would end the client of another computer.
 */
export const takeOver = (env: Env, userId: string, grantId: string): Promise<void> => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  const c = await ctx.tx.one(`SELECT id, client_id FROM connections WHERE grant_id=$1 AND user_id=$2`, [grantId, userId]); if (!c) return
  await ctx.tx.lock(`connect:${userId}:${c['client_id']}`)
  for (const o of await ctx.tx.rows(`SELECT o.id FROM connections c JOIN connections o ON o.user_id=c.user_id AND o.client_id=c.client_id AND o.mode=c.mode AND o.id<>c.id AND o.status='active' WHERE c.id=$1 AND c.status='active'
    AND (o.created_at<=c.created_at OR EXISTS (SELECT 1 FROM oauth_store t WHERE t.grant_id=o.grant_id AND t.model IN ('AccessToken','RefreshToken'))) ORDER BY o.id`, [c['id']])) await endConnection(ctx, o['id'], false)
})
async function organization(ctx: Ctx, choice: Choice): Promise<string | null> {
  if (choice.kind === 'org') return choice.id
  if (choice.kind === 'invite' || choice.kind === 'new') await refuseWhenStopped(ctx.tx)
  if (choice.kind === 'invite') return (await join(ctx, choice.id)).org_id
  if (choice.kind !== 'new') return null
  if (validate(NEW_ORG, { name: choice.name }).length) return fail('INVALID', BAD_ORG_NAME)
  await checkNewOrg(ctx, choice.name)
  return (await makeOrg(ctx, choice.name, true)).org_id      // the page said that members may switch automatic lookup on
}

export const viewConnections = (env: Env, userId: string) => asPerson(env, userId, NO_CONNECTION, async (ctx) => ({ connections: await ownConnections(ctx), orgs: await ownOrgs(ctx) }))
/** The same switch as set_org_controls. This page is the owner's approval, so it needs no second one, and any client will do. */
export const changeOrgLookup = (env: Env, userId: string, orgId: string, on: boolean): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => switchOrgLookup(ctx, orgId, on))
/** Whether ordinary methods work before anybody approved them. */
export const changeUseFirst = (env: Env, userId: string, orgId: string, on: boolean): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => switchUseFirst(ctx, orgId, on))
/** Whether members may ask one colleague to decide something. Off until an owner switches it on; what was sent before can still be answered and taken back afterwards. */
export const changeAskColleagues = (env: Env, userId: string, orgId: string, on: boolean): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => switchAskColleagues(ctx, orgId, on))
export const stopEverywhere = (env: Env, userId: string): Promise<void> => asPerson(env, userId, NO_CONNECTION, stopLookupEverywhere)
/** What one agreement covers: that the person's yes in the conversation is enough for ordinary methods, for answering and sending back, for asking a colleague and answering one, and for facts and rules. */
export const CHAT = ['chat_yes_at', 'chat_steps_at', 'chat_asks_at', 'chat_rules_at'] as const
/** Three of these were agreed to one by one before. A page that was open then still sends one of them, and then means that one and no more: it said that prices and rules are confirmed on a page. */
const PART = { chat: ['chat_yes_at', 'chat_yes'], replies: ['chat_steps_at', 'chat_replies'], asks: ['chat_asks_at', 'chat_asks'] } as const
type Part = keyof typeof PART
/** Goes to the ledger of each organization in which this connection can act, since it is there that an agent passes on a yes. */
async function noteChat(ctx: Ctx, id: string, action: string): Promise<void> {
  for (const m of await ctx.tx.rows(`SELECT m.org_id FROM connections c JOIN memberships m ON m.user_id=c.user_id AND m.status='active' AND (m.org_id=c.bound_org OR c.mode='session') WHERE c.id=$1 AND c.user_id=$2 ORDER BY m.org_id`, [id, ctx.user.id]))
    await insideOwn(ctx, m['org_id'], true, (c) => c.audit(action, `connection:${id}`, action === 'connection.chat_on' && ctx.env.keepDocuments ? { documents: true } : undefined))
}
/** Only here, too: a client cannot give itself the right to say yes for somebody. What they agreed to before counts from then on. */
async function agreeInChat(ctx: Ctx, id: string, on: boolean, columns: readonly string[], action: string): Promise<void> {
  const whole = on && columns.length > 1      // without an organization there is nothing to say yes to
  if (!await ctx.tx.run(`UPDATE connections SET ${columns.map((c) => `${c}=CASE WHEN $3 THEN coalesce(${c},$4) END`).join(', ')} WHERE id=$1 AND user_id=$2 AND status='active'${whole ? ` AND (mode='session' OR bound_org IS NOT NULL)` : ''}`, [id, ctx.user.id, on, ctx.now])) return notFound()
  await noteChat(ctx, id, action)
}
/** Switching on is only here: it takes the person, on a page that says what is sent. A connection without an organization has nothing to look up. */
export const changeConnection = (env: Env, userId: string, id: string, change: 'on' | 'off' | 'disconnect' | `agree_${'on' | 'off'}` | `${Part}_${'on' | 'off'}`) => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  if (change === 'disconnect') return void await endConnection(ctx, id)
  if (change === 'off') return void await stopLookup(ctx, id)
  if (change !== 'on') {
    const on = change.endsWith('_on'), what = change.slice(0, change.indexOf('_')) as 'agree' | Part, [columns, name] = what === 'agree' ? [CHAT, 'chat'] as const : [[PART[what][0]], PART[what][1]] as const
    return agreeInChat(ctx, id, on, columns, `connection.${name}_${on ? 'on' : 'off'}`)
  }
  const c = await ctx.tx.one(`SELECT auto_lookup_at FROM connections WHERE id=$1 AND user_id=$2 AND status='active' AND (mode='session' OR bound_org IS NOT NULL) FOR UPDATE`, [id, userId])
  if (!c) return notFound()
  if (c['auto_lookup_at']) return                            // agreed already: it counts from then
  await ctx.tx.run('UPDATE connections SET auto_lookup_at=$2 WHERE id=$1', [id, ctx.now])
  await noteLookup(ctx, id, true)
})

/** The ones that the page listed. What is gone since then stays gone, and somebody else's is left alone without a word. */
export async function disconnectAll(env: Env, userId: string, ids: string[]): Promise<void> {
  for (const id of new Set(ids)) try { await changeConnection(env, userId, id, 'disconnect') } catch (e) { if (!(e instanceof AppError) || e.code !== 'NOT_FOUND') throw e }
}

/** `questions`: how each question starts that this person left for the organization. They are taken back with them. Not while the organization is closed to them, like everything else there. */
export interface Leaving { org: { id: string; name: string; closing?: Closing }; last: boolean; alone: boolean; preview: Record<string, Json>; digest: string; questions: string[]; /** What they asked one colleague to decide, in the same way. */ requests: string[] }
const leaving = (ctx: Ctx, orgId: string): Promise<Leaving> => insideOwn(ctx, orgId, true, async (c) => { const { last, alone, preview } = await beforeLeaving(c), open = !await shut(c), asked = open ? await goesWithYou(c) : [], requests = open ? (await whenLeaving(c)).asked : [], closing = await closingOf(c); return { org: { id: orgId, name: c.org.name, ...(closing ? { closing } : {}) }, last, alone, preview, digest: digestOf(['leave_org', orgId, preview, [...asked, ...requests].map((q) => [q.id, q.text])]), questions: asked.map((q) => q.text), requests: requests.map((r) => r.text) } })
/** Null: they belonged to it and do not any more, so there is nothing left to leave. An organization they never were in is not found. */
const stillIn = async (ctx: Ctx, orgId: string): Promise<boolean> => ((await ctx.tx.one('SELECT status FROM memberships WHERE org_id=$1 AND user_id=$2', [orgId, ctx.user.id])) ?? notFound())['status'] === 'active'
export const viewLeaving = (env: Env, userId: string, orgId: string): Promise<Leaving | null> => asPerson(env, userId, NO_CONNECTION, async (ctx) => (await stillIn(ctx, orgId) ? leaving(ctx, orgId) : null))
/** Only for scripts/after-restore.ts, which the operator runs before any service uses the restored database. */
export const removeOwnerRestored = (env: Env, userId: string, orgId: string, next: string | null, stays = false): Promise<void> => asPerson(env, userId, NO_CONNECTION, (ctx) => insideOwn(ctx, orgId, true, (c) => removeRestored(c, next, stays)))
/** Leaves with everything the page showed, or not at all. A second press finds them gone already, which is what they wanted. */
export const leaveHere = (env: Env, userId: string, orgId: string, seen: string): Promise<{ org_name: string } | null> => asPerson(env, userId, NO_CONNECTION, async (ctx) => {
  if (!await stillIn(ctx, orgId)) return null
  await insideOwn(ctx, orgId, true, (c) => holdProposals(c, userId))
  await ctx.tx.lock(`members:${orgId}`)
  if (!await stillIn(ctx, orgId)) return null
  const now = await leaving(ctx, orgId)
  if (!now.last && now.digest !== seen) fail('CONFLICT', CHANGED)
  return insideOwn(ctx, orgId, true, leave)
})
