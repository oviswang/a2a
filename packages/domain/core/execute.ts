import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import type { Ctx, Env, Op, OrgScope, Permission, Principal, Result } from './types.ts'
import type { Tx } from './db.ts'
import { refuseWhenOver } from './closing.ts'
import { AppError, fail, fromDatabase } from './errors.ts'
import { tooLong } from './bounds.ts'
import { goesOn, paused, refuseNewLearning, refuseWhenStopped } from './stop.ts'
import { leftOver, LEFT_OVER, NEWER, placed, takePlace, type Placed } from './place.ts'
import { countStored, isFull } from './usage.ts'
import { digestOf, doUrl, insteadOf, isPrepared, newId, sha256, UNTRUSTED, type Json } from './util.ts'

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true })
;(addFormats as unknown as (a: Ajv2020) => void)(ajv)
const validators = new WeakMap<object, ValidateFunction>()
export function validate(schema: Record<string, unknown>, value: unknown): string[] {
  const long = tooLong(schema, value)
  if (long.length) return long.map((l) => `${l.path || '/'} ${l.rule}`)
  let v = validators.get(schema)
  if (!v) { v = ajv.compile(schema); validators.set(schema, v) }
  // Names and rules only: echoing rejected values could leak them into logs.
  return v(value) ? [] : (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.keyword}${e.keyword === 'required' ? ':' + e.params['missingProperty'] : e.keyword === 'additionalProperties' ? ':' + e.params['additionalProperty'] : ''}`.slice(0, 200))
}
/** Enough to repair a call with. The rest is only counted: an answer must not grow with what was wrong. */
const MOST_PROBLEMS = 20

export interface CallOptions { idempotencyKey?: string | undefined; intentId?: string | undefined; requestId?: string | undefined; /** When it has to be over, as Date.now() gives it. Left out: see `lookup` of the operation. */ until?: number | undefined }
/** What a lookup ends with that nobody answered: too late, too much, or the database is gone. It never says that there is no method. Undefined for any other operation. */
export function unanswered(op: Op, input: unknown, why?: AppError): AppError | undefined {
  const l = op.lookup?.((input ?? {}) as Record<string, unknown>)
  return l && new AppError('UNAVAILABLE', l.unanswered, { retryable: false, details: { ...why?.details, reason: 'lookup_not_answered' } })
}

/** Said to an agent about something only the person may do: the page for it, or the Companion where there is none yet. */
function notByAgent(env: Env, op: Op, input: unknown): never {
  const page = op.page?.((input ?? {}) as Record<string, unknown>)
  if (page === undefined) return fail('UNTRUSTED_SESSION', UNTRUSTED)
  const url = doUrl(env, page)
  return fail('UNTRUSTED_SESSION', insteadOf(op.name, url).zh, { page: url })
}
/**
 * What has to hold in an organization before an operation runs there, for a call by an agent and for the person's own page alike. The caller
 * has proved the membership and read the two pauses. `input` is not checked yet. `approved`: what a person
 * approved before is to run, so whether it is new work is asked of that and not of what comes along with the call.
 */
export async function admit(env: Env, tx: Tx, op: Op, org: Pick<OrgScope, 'id' | 'permissions' | 'trusted'>, shut: { access_paused: boolean; writes_paused: boolean }, input?: unknown, approved = false): Promise<void> {
  if (shut.access_paused && !org.permissions.has('owner')) fail('UNAVAILABLE', OWNERS_ONLY)
  // One that is being closed has its writes paused for as long as that lasts, so nobody else is asked for this.
  if (shut.writes_paused && op.name !== 'cancel_org_closure') await refuseWhenOver(tx, org.id, env.now())
  if (!(op.allow ?? ['member']).some((x) => org.permissions.has(x))) fail('FORBIDDEN', op.allow?.join() === 'owner' ? `这件事只有组织所有者可以做：${await ownersOf(tx, org.id)}。` : '你在当前组织没有执行此操作的权限。')
  refuseNewLearning(env, op, approved ? undefined : input)
  if (op.sensitive && !org.trusted) notByAgent(env, op, input)
  const writes = op.write && (approved || !op.reads?.((input ?? {}) as Record<string, unknown>))
  if (writes && shut.writes_paused && !op.allowWhenPaused) throw paused()
  if (writes && !op.allowWhenPaused && await isFull(env, tx, org.id))
    throw new AppError('QUOTA', '组织的存储额度已用完，暂时不能新增内容。读取不受影响。', { retryable: false })
}

/** Whoever hears that only an owner may do something would ask next who that is, and every member can see it anyway. */
const ownersOf = async (tx: Tx, org: string): Promise<string> => (await tx.rows(`SELECT alias FROM memberships WHERE org_id=$1 AND status='active' AND 'owner'=ANY(permissions) ORDER BY alias LIMIT 5`, [org])).map((m) => m['alias']).join('、')
/** Resolves who is calling and which org this one session is bound to. Never guesses an org. `seen.org` is set as soon as that org is known, for the log. */
async function authorize(env: Env, tx: Tx, p: Principal, op: Op, input: unknown, requestId: string, seen: { org: string | null }, approved: boolean): Promise<Ctx> {
  const now = env.now()
  const conn = await tx.one('SELECT * FROM connections WHERE id=$1 AND user_id=$2', [p.connectionId, p.userId])
  if (!conn || conn['status'] !== 'active') return fail('UNAUTHENTICATED', '此连接已撤销，请重新授权。')
  const user = await tx.one('SELECT id, alias, verified_email FROM users WHERE id=$1', [p.userId])
  if (!user) return fail('UNAUTHENTICATED', '账号不存在。')

  const base = {
    env, tx, now, requestId,
    user: { id: user['id'], alias: user['alias'], email: user['verified_email'] },
    connection: { id: conn['id'], epoch: conn['epoch'], clientKind: conn['client_kind'], mode: conn['mode'], autoLookupAt: conn['auto_lookup_at'], chatYesAt: conn['chat_yes_at'], chatStepsAt: conn['chat_steps_at'], chatAsksAt: conn['chat_asks_at'], chatRulesAt: conn['chat_rules_at'] },
  }
  if (op.scope === 'user') {
    await tx.setScope({ user: p.userId, email: user['verified_email'] })
    return { ...withOrg(base, undefined as unknown as OrgScope), session: await liveSession(tx, p, conn, now) }
  }

  let orgId: string, membershipEpoch: number, contextId: string | null = null, trusted = false
  if (conn['mode'] === 'single_org') {
    if (!conn['bound_org']) return fail('ORG_NOT_SELECTED', '这个连接还没有绑定组织。请重新授权并在页面上选择一个组织。')
    orgId = conn['bound_org']; membershipEpoch = conn['bound_membership_epoch']
  } else {
    if (!p.contextToken) return fail('ORG_NOT_SELECTED', '请先选择这次会话使用哪个组织。')
    const c = await tx.one('SELECT * FROM contexts WHERE token_hash=$1 AND user_id=$2 AND connection_id=$3', [sha256(p.contextToken), p.userId, p.connectionId])
    if (!c || c['closed_at'] || c['expires_at'] <= now || c['connection_epoch'] !== conn['epoch']) return fail('ORG_NOT_SELECTED',
      // Ending a membership closes its sessions. Whoever lost it reads the same here as in any other connection.
      c && !await tx.one(`SELECT 1 FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active' AND epoch=$3`, [c['org_id'], p.userId, c['membership_epoch']]) ? ENDED : '这次会话的组织绑定已失效，请新开会话重新选择。')
    orgId = c['org_id']; membershipEpoch = c['membership_epoch']; contextId = c['id']; trusted = true
  }
  seen.org = orgId
  await tx.setScope({ user: p.userId, org: orgId, email: user['verified_email'] })
  const m = await tx.one(
    `SELECT m.*, o.name AS org_name, o.rights_epoch, o.writes_paused, o.access_paused FROM memberships m JOIN orgs o ON o.id = m.org_id
     WHERE m.org_id=$1 AND m.user_id=$2`, [orgId, p.userId])
  if (!m || m['status'] !== 'active' || m['epoch'] !== membershipEpoch) return fail('ORG_NOT_SELECTED', ENDED)
  const permissions = new Set<Permission>(m['permissions'])
  // The one door besides a trusted session, and for this question alone: the scope below keeps the real answer.
  await admit(env, tx, op, { id: orgId, permissions, trusted: trusted || op.byYes === true && !!conn['chat_rules_at'] }, { access_paused: m['access_paused'], writes_paused: m['writes_paused'] }, input, approved)
  return withOrg(base, { id: orgId, name: m['org_name'], alias: m['alias'], permissions, membershipEpoch, rightsEpoch: m['rights_epoch'], trusted, contextId })
}

/**
 * The last statement of every write. The caller may have been removed, demoted or disconnected while the
 * operation waited for a lock. NOWAIT, so this never joins a deadlock: a change that is still under way
 * makes the caller try again. A row this very transaction changed is its own doing (demoting oneself).
 */
async function stillAllowed(ctx: Ctx): Promise<void> {
  const { tx, connection, user, org } = ctx
  if (!await tx.one(live('connections', 'id=$1 AND user_id=$2'), [connection.id, user.id, connection.epoch])) fail('UNAUTHENTICATED', '此连接已撤销，请重新授权。')
  if (org) await stillMember(ctx)
}
const live = (table: string, key: string) => `SELECT 1 FROM ${table} WHERE ${key} AND (status='active' AND epoch=$3 OR xmin=pg_current_xact_id()::xid) FOR SHARE NOWAIT`
/** The part of it that also holds for a page, which belongs to no connection. */
export async function stillMember({ tx, user, org }: Ctx): Promise<void> {
  if (!await tx.one(live('memberships', 'org_id=$1 AND user_id=$2'), [org.id, user.id, org.membershipEpoch])) fail('ORG_NOT_SELECTED', ENDED)
}
/** Whether the person's yes in the conversation is still enough on this connection: for rules, or for ordinary methods. They may have taken that back while the operation waited. */
export const stillAgreedTo = async (ctx: Ctx, rules: boolean): Promise<boolean> => !!(await ctx.tx.one('SELECT CASE WHEN $2 THEN chat_rules_at ELSE chat_yes_at END AS at FROM connections WHERE id=$1', [ctx.connection.id, rules]))?.['at']
const ENDED = '你在该组织的访问已结束，请新开会话重新选择。如果这个连接固定使用一个组织，请在这个智能体里断开 A2A.FUN 后重新连接。'
export const OWNERS_ONLY = '组织正在核对成员和授权，暂时只有所有者可以进入。'

/** A dead or foreign handle is simply no session here; org-scoped operations refuse it above. */
async function liveSession(tx: Tx, p: Principal, conn: Record<string, any>, now: Date): Promise<Ctx['session']> {
  if (!p.contextToken || conn['mode'] !== 'session') return undefined
  const c = await tx.one(`SELECT c.id, c.org_id, o.name FROM contexts c JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.user_id AND m.status='active' AND m.epoch=c.membership_epoch JOIN orgs o ON o.id=c.org_id
    WHERE c.token_hash=$1 AND c.user_id=$2 AND c.connection_id=$3 AND c.closed_at IS NULL AND c.expires_at>$4 AND c.connection_epoch=$5`, [sha256(p.contextToken), p.userId, p.connectionId, now, conn['epoch']])
  return c && { contextId: c['id'], orgId: c['org_id'], orgName: c['name'] }
}

/** Gives a context its org together with that org's ledger and queue. */
export function withOrg(base: Omit<Ctx, 'org' | 'audit' | 'enqueue' | 'confirmed'> & { confirmed?: boolean }, org: OrgScope): Ctx {
  const { tx, requestId } = base
  return {
    ...base, org, confirmed: base.confirmed ?? false,
    audit: async (action, ref, detail = {}) => {
      if (!org) return                                   // personal actions have no org ledger
      await tx.run('INSERT INTO audit_log(org_id,actor,connection_id,action,object_ref,request_id,detail) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [org.id, base.user.id, base.connection.id, action, ref, requestId, detail])
    },
    enqueue: async (topic, key, payload = {}) => {
      await tx.run('INSERT INTO outbox(org_id,topic,event_key,payload) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [org.id, topic, key, payload])
    },
  }
}

/** Creates a pending confirmation bound to person, connection, org, both epochs and exact content. */
export async function openConfirmation(ctx: Ctx, action: string, payload: unknown, preview: Record<string, Json>, ttlMinutes = ctx.env.ttl.confirmMinutes) {
  const id = newId('intent')
  const expires = new Date(ctx.now.getTime() + ttlMinutes * 60_000)
  const digest = digestOf({ action, org: ctx.org?.id ?? null, payload })
  await ctx.tx.run(`INSERT INTO confirmations(id,org_id,user_id,connection_id,connection_epoch,membership_epoch,action,payload,preview,digest,expires_at,context_id,rights_epoch)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, ctx.org?.id ?? null, ctx.user.id, ctx.connection.id, ctx.connection.epoch, ctx.org?.membershipEpoch ?? null, action, JSON.stringify(payload), JSON.stringify(preview), digest, expires, ctx.org?.contextId ?? null, ctx.org?.rightsEpoch ?? null])
  return { status: 'confirmation_required' as const, intent_id: id, digest, confirm_url: `${ctx.env.appOrigin}/confirm/${id}`, expires_at: expires.toISOString(), org: ctx.org?.name ?? null, preview }
}
/** Where the yes on the page does it, the agent is told so. A share has its own words for it. */
/** `more`: others wait too, so this is not all. */
const doesIt = (more: boolean): string => (more ? '请本人打开 confirm_url，核对全部内容。在那里确认就会直接执行。之后带 intent_id 再调用一次，只会得到同一份结果。'
  : '请本人打开 confirm_url，核对全部内容。在那里确认就会直接执行，不用再做别的。之后带 intent_id 再调用一次，只会得到同一份结果。')
/** The key under which the trusted page itself carries out what was confirmed there, on a connection fixed to one organization. */
export const pageKey = (intentId: string): string => `page:${intentId}`

/** How long a text of the person's own waits for them, in minutes: prepared before they go home, it is still there the next day. What changes the rights of others or takes data away keeps the short time. */
export const DAY = 24 * 60
/** What this connection prepared here and a page could still take, except for one. `texts`: only those of the person's own, which wait for a day. */
const waiting = async (ctx: Ctx, except: string | null, texts = false): Promise<number> => (await ctx.tx.one(`SELECT count(*)::int AS n FROM confirmations WHERE user_id=$1 AND connection_id=$2 AND org_id IS NOT DISTINCT FROM $3 AND id IS DISTINCT FROM $4 AND status='pending' AND expires_at>$5
  AND rights_epoch IS NOT DISTINCT FROM $6 AND (NOT $7 OR action=ANY($8))`, [ctx.user.id, ctx.connection.id, ctx.org?.id ?? null, except, ctx.now, ctx.org?.rightsEpoch ?? null, texts, OWN_TEXTS]))!['n']
/** The confirmations by which a person hands in something they wrote. */
export const OWN_TEXTS = ['commit_share', 'leave_question', 'send_platform_feedback']
/** What the agent hears where the one it means was handed in already: how to take that back. */
export const SENT: Record<string, string> = { leave_question: '前一个问题已经留给组织，保持不变。要收回它，请用 withdraw_question。', send_platform_feedback: '反馈已经发给 A2A.FUN 团队。要收回它，请用 withdraw_platform_feedback。' }
/** Those of them that go to the person's own organization. Only these stand on one page with a tick each. */
export const TICKED = ['commit_share', 'leave_question']
/**
 * Erases confirmations and leaves a mark why: `consumed_at` is when somebody ended it on purpose. Where rights or the connection changed instead, its time ends with it
 * (`changed`), which `lapsed` tells the person. What only ran out has no mark. Goes before WHERE. `now`: the number of that parameter.
 */
export const ENDED_NOW = (now: number, changed = false): string => `UPDATE confirmations SET status='cancelled', payload=NULL, preview=NULL, ${changed ? `consumed_at=CASE WHEN expires_at>$${now} THEN $${now}::timestamptz END, expires_at=least(expires_at,$${now})` : `consumed_at=$${now}`}`
/**
 * Erases what these people have open and what names something that is gone: `which`, with those ids as $3. Previews are visible to their own person only. One that is being used right now is passed over, for whoever uses it
 * waits for us. It is refused then, but would keep every word, so it is erased as soon as it is free. The scope is set anew by whoever calls this.
 */
export async function endOpen(ctx: Ctx, people: string[], which: string, ids: string[]): Promise<void> {
  const org = ctx.org!.id, open = `SELECT id FROM confirmations WHERE user_id=$1 AND org_id=$2 AND status IN ('pending','confirmed') AND (${which})`, end = (tx: Tx, user: string, busy = ''): Promise<number> => tx.run(`${ENDED_NOW(4)} WHERE id IN (${open} FOR UPDATE${busy})`, [user, org, ids, ctx.now])
  for (const user of people) {
    await ctx.tx.setScope({ user, org }); await end(ctx.tx, user, ' SKIP LOCKED')
    if (await ctx.tx.one(`${open} LIMIT 1`, [user, org, ids])) ctx.tx.afterwards({ user, org }, async (tx) => { await tx.run(`SET LOCAL lock_timeout='5s'`); await end(tx, user) })
  }
}
/** Why one of status cancelled ended: by a change of rights, because its time ran out although the person had agreed, only because it ran out, or `taken`, on purpose. */
export const ENDED_BY = `CASE WHEN c.status='cancelled' THEN CASE WHEN c.consumed_at=c.expires_at THEN 'changed' WHEN c.consumed_at IS NOT NULL THEN 'taken' WHEN c.confirmed_at IS NOT NULL THEN 'agreed' ELSE 'late' END END`
/** For so many days the pages say that a text of the person's own ended without being handed in. */
const TOLD_DAYS = 7
export interface Lapsed { org: string; name: string; /** Which operation would have handed it in, and so to whom. */ action: string; /** `late`: they did not confirm it in time. `agreed`: they did, and no agent handed it in. `changed`: their rights or the connection changed. */ why: 'late' | 'agreed' | 'changed'; at: Date }
/** The rows behind `lapsed`, for a statement that counts them as well. */
export const LAPSED = `FROM confirmations c JOIN orgs o ON o.id=c.org_id JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.user_id AND m.status='active'
    WHERE c.user_id=$1 AND c.action=ANY($2) AND c.expires_at<=$3 AND c.expires_at>$4 AND (c.status IN ('pending','confirmed') OR c.status='cancelled' AND (c.consumed_at IS NULL OR c.consumed_at=c.expires_at))
      -- Before texts waited for a day they had a few minutes, and nothing was noted about how those ended.
      AND NOT c.expires_at-c.created_at BETWEEN interval '0' AND interval '15 minutes'`
export const lapsedParams = (userId: string, now: Date): unknown[] => [userId, OWN_TEXTS, now, new Date(now.getTime() - TOLD_DAYS * DAY * 60_000)]
/** Texts of this person's own that ended by themselves, the last one first, without anything of what they said. Nobody ended these on purpose, so somebody may still believe that they were sent. */
export async function lapsed(tx: Tx, userId: string, now: Date): Promise<Lapsed[]> {
  return (await tx.rows(`SELECT c.org_id AS org, o.name, c.action, c.expires_at AS at, CASE WHEN c.consumed_at IS NOT NULL THEN 'changed' WHEN c.confirmed_at IS NOT NULL THEN 'agreed' ELSE 'late' END AS why
    ${LAPSED} ORDER BY c.expires_at DESC, c.id LIMIT 50`, lapsedParams(userId, now))) as Lapsed[]
}
/** So many texts stand in one group of the page. More than that nobody reads. Other approvals are not limited here: they end after some minutes. */
export const MOST_TEXTS = 20
export async function roomForText(ctx: Ctx): Promise<void> {
  if (await waiting(ctx, null, true) >= MOST_TEXTS) fail('PRECONDITION', `已经有 ${MOST_TEXTS} 份在等本人确认，这一份没有保存。请先把这个地址给他，处理完那些再准备新的：${ctx.env.appOrigin}/confirm`)
}
/** Said to the agent when more of what it prepared waits here: one address shows all of it. */
export async function alsoWaiting(ctx: Ctx, intentId: string): Promise<string> {
  const n = await waiting(ctx, intentId)
  return n ? `还有 ${n} 份也在等本人确认。不用给他几个 confirm_url，只给这一个地址，全部都在那里：${ctx.env.appOrigin}/confirm` : ''
}
/** Said first, however late it is: a no is not an approval that ran out. */
export const REFUSED = '本人拒绝了这一份，没有执行，内容已清除。除非本人自己再提出，不要重新准备。'
/** Said of one that somebody ended on purpose, where a newer one has its place: where to go on. Nothing if there is none, or none any more. */
export async function newerOne(ctx: Ctx, intentId: string): Promise<{ message: string; confirm_url: string } | null> {
  const id = (await ctx.tx.one(`SELECT ${NEWER} AS id FROM confirmations c WHERE c.id=$1 AND c.user_id=$2 AND c.status='cancelled'`, [intentId, ctx.user.id]))?.['id']
  return id ? { message: '这一份已由更新的一份代替，没有提交。请改用更新的那一份，它需要本人自己的确认。', confirm_url: `${ctx.env.appOrigin}/confirm/${id}` } : null
}
/** What an approval that the person gave already is answered with, when the very same text is prepared again: that one, and no second. */
export const stillAgreed = <T>(ctx: Ctx, c: { id: string; digest: string; expires_at: Date }, preview: T) => (
  { status: 'confirmation_required' as const, intent_id: c.id, digest: c.digest, confirm_url: `${ctx.env.appOrigin}/confirm/${c.id}`, expires_at: c.expires_at.toISOString(), org: ctx.org?.name ?? null, preview })

export const PREPARE_AGAIN = '授权已变化，请重新预览并确认。'
/**
 * What this person prepared in another connection of theirs can only go on there. They get the address of its page and not "not found", but nothing of where it belongs:
 * an agent that works in one organization is not told of another. Between the windows of one connection nothing is said, as before.
 * Returns true if it can no longer be finished there either, as when the client signed in again meanwhile: then it is to be prepared again.
 */
export async function preparedElsewhere(ctx: Ctx, intentId: string): Promise<boolean> {
  const c = await ctx.tx.one('SELECT status, expires_at FROM confirmations WHERE id=$1 AND user_id=$2 AND connection_id<>$3', [intentId, ctx.user.id, ctx.connection.id])
  if (!c) return false
  if (c['status'] !== 'consumed' && (!['pending', 'confirmed'].includes(c['status']) || c['expires_at'] <= ctx.now)) return true
  return fail('PRECONDITION', '这是在本人的另一个连接里准备的，这里不能完成。请把 confirm_url 给本人核对，再回到准备它的智能体继续。', { confirm_url: `${ctx.env.appOrigin}/confirm/${intentId}` })
}
/** Atomically uses up a confirmation the person gave on the trusted page. */
export async function consumeConfirmation(ctx: Ctx, action: string, intentId: string): Promise<{ id: string; payload: any; digest: string }> {
  const c = await ctx.tx.one('SELECT * FROM confirmations WHERE id=$1 AND user_id=$2 FOR UPDATE', [intentId, ctx.user.id])
  if (!c || c['action'] !== action || c['connection_id'] !== ctx.connection.id || c['org_id'] !== (ctx.org?.id ?? null)) return await preparedElsewhere(ctx, intentId) ? fail('CONFIRMATION_REQUIRED', PREPARE_AGAIN) : fail('NOT_FOUND', '没有找到这次确认。')
  if (c['connection_epoch'] !== ctx.connection.epoch || c['membership_epoch'] !== (ctx.org?.membershipEpoch ?? null)) return fail('CONFIRMATION_REQUIRED', PREPARE_AGAIN)
  if (c['status'] === 'consumed') return fail('CONFLICT', isPrepared(action) ? '本人已经在网页上处理好了，不用再做别的。' : '这次确认已经使用过。')
  if (c['status'] === 'denied') return fail('CONFLICT', REFUSED)
  if (c['expires_at'] <= ctx.now && !(c['status'] === 'cancelled' && c['consumed_at'])) return fail('CONFIRMATION_REQUIRED', '确认已过期，请重新预览。')
  // The page shows nothing and takes no yes any more, so nobody is sent there.
  if (c['status'] === 'pending' && !isPrepared(action) && c['rights_epoch'] !== (ctx.org?.rightsEpoch ?? null)) return fail('CONFIRMATION_REQUIRED', PREPARE_AGAIN)
  if (c['status'] === 'pending') return fail('CONFIRMATION_REQUIRED', '请先在安全页面核对并确认。', { confirm_url: `${ctx.env.appOrigin}/confirm/${intentId}` })
  if (c['status'] !== 'confirmed') { const newer = await newerOne(ctx, intentId); return newer ? fail('CONFLICT', newer.message, { confirm_url: newer.confirm_url }) : fail('CONFLICT', '这次操作已取消。') }
  if (c['digest'] !== digestOf({ action, org: ctx.org?.id ?? null, payload: c['payload'] })) return fail('CONFLICT', '确认内容不一致。')
  await ctx.tx.run(`UPDATE confirmations SET status='consumed', consumed_at=$2, payload=NULL, preview=NULL WHERE id=$1`, [intentId, ctx.now])
  return { id: intentId, payload: c['payload'], digest: c['digest'] }
}

/** The only way any transport runs an operation: authorize → validate → once-only → act → audit, in one transaction. */
export async function execute<T = any>(env: Env, principal: Principal, op: Op, input: unknown, opts: CallOptions = {}): Promise<Result<T>> {
  const requestId = opts.requestId ?? newId('req'), seen: { org: string | null } = { org: null }, most = op.lookup?.((input ?? {}) as Record<string, unknown>), ms = most?.all ?? most?.work, until = opts.until ?? (ms && Date.now() + ms)
  let began = false
  input = structuredClone(input)                             // previews add what they showed; the caller's object stays as it was
  try {
    const data = await env.db.tx({ user: principal.userId }, async (tx) => {
      began = true
      const intentId = op.confirm ? opts.intentId : undefined
      const ctx = await authorize(env, tx, principal, op, input, requestId, seen, intentId !== undefined)
      const reads = intentId === undefined && !!op.reads?.((input ?? {}) as Record<string, unknown>)
      if (!reads && !goesOn(op)) await refuseWhenStopped(tx)
      if (intentId === undefined) {
        const problems = validate(op.input, input)
        if (problems.length) fail('INVALID', '输入格式不正确。', { problems: problems.slice(0, MOST_PROBLEMS), ...(problems.length > MOST_PROBLEMS ? { more_problems: problems.length - MOST_PROBLEMS } : {}) })
      }
      if (!op.write || reads || op.explains?.(input)) return op.handler(ctx, input)
      if (op.repeatable) {
        const out = await op.handler(ctx, input)
        await ctx.audit(op.name, null)
        await stillAllowed(ctx)
        if (ctx.org) await countStored(env, tx, ctx.org.id)
        return JSON.parse(JSON.stringify(out ?? null))
      }
      if (!opts.idempotencyKey) return fail('INVALID', '写操作需要 Idempotency-Key。')
      if (opts.idempotencyKey.length > 200) return fail('INVALID', 'Idempotency-Key 过长。')

      // Asking and running after approval are two requests, and so is the call that brings the person's yes along. Told to "repeat the call", clients keep the key, so each has its own keys.
      const said = (input as { person_said_yes?: unknown } | null)?.person_said_yes === true
      const scopeKey = [ctx.org?.id ?? '', ctx.user.id, ctx.connection.id, intentId !== undefined ? `${op.name}:approved` : said ? saidBy(op.name) : op.name, opts.idempotencyKey]
      const digest = callDigest(intentId === undefined ? input : null, intentId)
      // A concurrent duplicate blocks here until the first commits, then reads its response.
      let fresh = await tx.run('INSERT INTO idempotency(org_id,actor,client,operation,key,digest) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [...scopeKey, digest])
      if (!fresh) {
        const prior = await tx.one('SELECT digest, response FROM idempotency WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5 FOR UPDATE', scopeKey)
        if (prior?.['digest'] !== digest) return fail('IDEMPOTENCY_CONFLICT', '同一个幂等键对应了不同内容。')
        // The stored copy of a pending confirmation never holds the preview nor a title, so cancelling erases it everywhere. The same where the yes is given in the conversation.
        if (PENDING.has(prior['response']?.status)) {
          // It also stays hidden once any right in the org has narrowed: it may show what the person can no longer read.
          const c = await tx.one('SELECT status, preview, expires_at<=$3 AS late, rights_epoch IS NOT DISTINCT FROM $2 AS same FROM confirmations WHERE id=$1', [prior['response'].intent_id, ctx.org?.rightsEpoch ?? null, ctx.now])
          if (c?.['status'] === 'denied') return fail('CONFLICT', REFUSED)
          // Out of time, the old address leads nowhere, so it is prepared anew. One that was used or taken back in time is not: a late retry must not bring back what somebody erased.
          if (!c?.['late'] || c['status'] === 'consumed') {
            const { [APART]: apart, ...preview } = (c?.['same'] && c['preview']) || {}
            return { ...prior['response'], preview: c?.['same'] && c['preview'] ? preview : null, ...apart, ...(c?.['status'] === 'cancelled' ? { next: '这一份已经取消，或者已由更新的一份代替，不能再确认。不要再把它的 confirm_url 给本人。' } : {}) }
          }
          fresh = 1
        } else if (prior['response']?.[ANEW.again]) fresh = 1
        else if (op.answersAnew) {
          const out = await op.handler(ctx, input)
          await stillAllowed(ctx)
          return JSON.parse(JSON.stringify(out))
        } else return prior['response']
      }
      let out: unknown
      const place = op.place && intentId === undefined ? await takePlace(ctx, op.name, op.place(input)) : null
      const ask = op.confirm && intentId === undefined && !place?.still ? await op.confirm(ctx, input, place) : null
      // Clients rely on that mark to know when they must show the person the text themselves.
      if (op.confirm && intentId === undefined && !ask && !place?.still && !op.confirmSometimes) throw new Error(`${op.name}: confirm returned null without confirmSometimes`)
      const more = leftOver(place), notice = place ? `${placed(place, false)}${place.named === 'sent' ? SENT[op.name] : ''}` : ''
      if (place?.still) out = { ...stillAgreed(ctx, place.still, place.still.preview), ...(notice ? { notice } : {}), ...more, next: `本人已经确认过内容完全相同的这一份，不用再确认。请带 intent_id 再调用一次。${place.left.length ? LEFT_OVER : ''}` }
      else if (ask) {
        const took = place?.took.length ? { took: place.took } : {}, shown = place?.replaces.length ? { ...ask.preview, replaces: place.replaces as unknown as Json } : ask.preview
        const opened = await openConfirmation(ctx, op.name, { ...input as object, ...took }, shown, ask.ttlMinutes), others = await alsoWaiting(ctx, opened.intent_id), left = place?.left.length ? LEFT_OVER : ''
        const next = `${ctx.connection.mode === 'single_org' ? doesIt(!!others) : left && '请本人打开 confirm_url，核对全部内容并确认。确认后带 intent_id 再调用一次。'}${others}${left}`
        out = { ...opened, ...ask.beside, ...(notice ? { notice } : {}), ...more, ...(next ? { next } : {}) }
      } else {
        // The trusted page did it already, or is at it: once its row is free, this call gets the same answer. So does the page when the agent was faster.
        const used = intentId !== undefined && (await tx.one('SELECT status FROM confirmations WHERE id=$1 AND user_id=$2 FOR UPDATE', [intentId, ctx.user.id]))?.['status'] === 'consumed'
        const done = used && await tx.one('SELECT response FROM idempotency WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND digest=$5 AND response IS NOT NULL AND $6 IN (key,$7) LIMIT 1', [...scopeKey.slice(0, 4), digest, pageKey(intentId), opts.idempotencyKey])
        if (done) out = done['response']
        else {
          const args = intentId === undefined ? input : (await consumeConfirmation(ctx, op.name, intentId)).payload
          refuseNewLearning(env, op, args)
          ctx.confirmed = intentId !== undefined
          out = await op.handler(ctx, args)
          // A yes in the conversation: what else was agreed to and not handed in is told here as well.
          if (place?.left.length && (out as { status?: string } | null)?.status === 'yes_in_chat') out = { ...out as { next: string }, ...more, next: `${(out as { next: string }).next}${LEFT_OVER}` }
          await ctx.audit(op.name, null)
        }
      }
      await keepApart(tx, out as Record<string, unknown> | null, op.notKept)
      await tx.run('UPDATE idempotency SET response=$6 WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', [...scopeKey, JSON.stringify(op.nothingDone?.includes(String((out as Record<string, unknown> | null)?.['status'])) ? ANEW : forReplay(out, op.notKept))])
      await stillAllowed(ctx)
      if (ctx.org) await countStored(env, tx, ctx.org.id)
      return JSON.parse(JSON.stringify(out ?? null))
    }, until ? { until, each: most?.each } : undefined)
    if (data && typeof data === 'object' && 'next_cursor' in data) {
      const { next_cursor, ...rest } = data as Record<string, unknown>
      return { data: rest as T, request_id: requestId, ...(next_cursor ? { next_cursor: String(next_cursor) } : {}) }
    }
    return { data: data as T, request_id: requestId }
  } catch (e) {
    const err = e instanceof AppError ? e : fromDatabase(e) ?? unexpected(e)
    // Not answered is no refusal: whether it waited for a connection or ran out of time at work tells the operator which of the two is short.
    const late: { phase?: string } = e !== err && err.code === 'UNAVAILABLE' ? { phase: began ? 'work' : 'connection' } : {}
    // Refused access is attributable, by identifiers only, so that repeated attempts can be noticed.
    env.log('op.failed', { op: op.name, code: err.code, request_id: requestId, ...(late.phase ? { phase: late.phase } : {}), ...(REFUSALS.has(err.code) ? { connection_id: principal.connectionId, org_id: seen.org } : {}) })
    throw e !== err && (err.code === 'UNAVAILABLE' || err.code === 'INTERNAL') ? unanswered(op, input, err) ?? err : err
  }
}

/** The keys of calls that brought the person's yes along, and what stands for the whole input of a call: by both, an operation finds that the very same was asked before, under whatever key. */
export const saidBy = (op: string): string => `${op}:said`, callDigest = (input: unknown, intent?: string): string => digestOf({ input: input as Json, intent: intent ?? null })
/** Where a confirmation has what its answer showed besides the preview. */
export const APART = 'shown_beside'
/** What an answer that waits for a yes tells in the person's words is kept with the preview, which every way of ending erases, and not with the answer: so a repeat after a lost one still shows what `next` speaks of. */
async function keepApart(tx: Tx, out: Record<string, unknown> | null, notKept: readonly string[] = []): Promise<void> {
  const apart = out && PENDING.has(out['status']) ? Object.fromEntries(notKept.flatMap((k) => (out[k] === undefined ? [] : [[k, out[k]]]))) : {}
  if (Object.keys(apart).length) await tx.run(`UPDATE confirmations SET preview=preview||$2::jsonb WHERE id=$1 AND preview IS NOT NULL`, [out!['intent_id'], JSON.stringify({ [APART]: { ...apart, ...(out!['preview'] === null ? { preview: null } : {}) } })])
}

/** Answers that show what still waits for a yes. */
const PENDING: ReadonlySet<unknown> = new Set(['confirmation_required', 'yes_in_chat'])
/** Kept instead of an answer after which nothing had happened, see `nothingDone`: whoever repeats that call has it done anew. */
const ANEW = { again: 'nothing_done', nothing_done: true } as const
function forReplay(out: unknown, notKept: readonly string[] = []): unknown {
  const o = out as Record<string, unknown> | null | undefined
  if (!o) return null
  const kept = notKept.length ? Object.fromEntries(Object.entries(o).filter(([k]) => !notKept.includes(k))) : o
  if (!PENDING.has(o['status'])) return kept
  const left = o['agreed_not_submitted'] as Placed['left'] | undefined
  return { ...kept, preview: null, ...(left ? { agreed_not_submitted: left.map((x) => ({ ...x, title: null })) } : {}) }
}

export const REFUSALS: ReadonlySet<string> = new Set(['FORBIDDEN', 'NOT_FOUND', 'UNTRUSTED_SESSION'])
const unexpected = (e: unknown): AppError => new AppError('INTERNAL', '服务暂时出错。', process.env['NODE_ENV'] === 'test' ? { details: { cause: String((e as Error)?.stack ?? e) } } : {})
