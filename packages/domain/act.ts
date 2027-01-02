/**
 * What a person does themselves on the trusted pages under /do: decide on a proposal, check and approve a version, invite people. There is no
 * second set of rules: every step is an operation of the registry with its own preview, permission checks, handler and line in the ledger. The
 * page is the person's approval, so it runs what it showed, and only if that is still the same. The caller is a browser session, never a model:
 * nothing in packages/domain/ops may import this file.
 */
import type { Ctx, Env, Op, Permission } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { admit, REFUSALS, stillMember, validate } from '#core/execute.ts'
import { AppError, fail, fromDatabase, notFound } from '#core/errors.ts'
import { refuseWhenStopped, goesOn, writesStopped } from '#core/stop.ts'
import { countStored } from '#core/usage.ts'
import { digestOf, doUrl, formatRef, parseRef, plainName, PREPARED_APPROVAL, sameName, PREPARED_STEP, SEND_REPLY, tail, type Json } from '#core/util.ts'
import { followFor, sayStopped } from './attention.ts'
import { type Closing, closingOf, insideOwn, invitationText, openInvitation, openInvites, otherKeepers, ownOrgs, previewAssign, shut } from '#ops/identity.ts'
import { accessParams, assetVersion, maintains, type Node } from './access.ts'
import { orphans, unkept, type Unkept } from './keepers.ts'
import { newerApproved } from './evaluation/learning.ts'
import { asPerson, CHANGED, NO_CONNECTION } from './connect.ts'
import { getOp } from './registry.ts'
import { bodyFor, nothingUsable, refOf, type Version } from './assets/common.ts'
import { differences, seenWaiting, standsNow } from './assets/find.ts'
import { changesOf, mayChange, type Change as TextChange } from './assets/documents.ts'
import { firstUseOf, type FirstUse } from './assets/first-use.ts'
import { recordedInChat } from './assets/in-chat.ts'
import { sidesOf, type Side } from './assets/conflicts.ts'
import { fromWhen, holdsToday, mayStop, startsLater, startsOn, wayBackFrom } from './assets/stop.ts'
import { donePrepared, MENTIONED, type PreparedApproval } from './assets/prepared.ts'
import { stepsOf, type Prepared, type PreparedStep } from '#ops/prepare.ts'
import { endsWith, mayStart } from './assets/start.ts'
import { movedOn } from './assets/accept.ts'
import { governsAll, previewLicense } from './assets/rights.ts'
import { standingOf } from './assets/submissions.ts'
import { approvalAhead, type Ahead } from './capabilities/approve.ts'
import { mayUndo } from './assets/submissions.ts'
import { doneInChat, replyOf, type Lately, type Reply, type ReplyStep } from './ops/reply.ts'
import { previewQuarantine } from './capabilities/defaults.ts'
import { authorsOf, capabilityOf, nodeRef, requiredNodes, unjudged } from './capabilities/graph.ts'
import { saidTo, toldAuthor, type Said, type Told } from './capabilities/outcome.ts'
import { requireRubric, toTest, wasShown } from './capabilities/reviews.ts'
import { pointId, requireStandard, STANDARD } from './capabilities/standard.ts'
import { lookAtOwn, ownQuestions } from './answers.ts'
import { nobodyThere, NOT_OWN, OWN, SEES, seesParams, sharedMethod } from './questions.ts'
import { lookAt, requestsOf, type Asked as Request } from './requests.ts'
import { becameHere, onlyOne, reportsHere, waitingFor, type Outcome, type Report, type Waits } from './waiting.ts'

type Obj = Record<string, any>
/** `closing`: it is being closed, which stands beside its name wherever that heads a page. */
export interface Place { id: string; name: string; closing?: Closing }
export { CHANGED }
export const OWN_WORK = '这是你自己提交的内容，要由另一位维护人批准。'
/** The check and the approval of one candidate, pressed as one. */
const BOTH = 'check_and_approve'
/** The operations that have a page here. */
export type Step = 'invite_member' | 'revoke_invite' | 'set_member_permissions' | 'resolve_submission' | 'record_review' | 'approve_version' | 'remove_member' | 'assign_maintainer'
  | 'leave_question' | 'withdraw_question' | 'handle_question' | 'answer_request' | 'record_follow_up' | 'resolve_conflict'
  | 'undo_return' | 'start_use' | 'resume_held_version' | 'withdraw_submission' | 'suspend_version' | 'erase_document'
  | 'request_org_closure' | 'cancel_org_closure' | 'set_org_controls'
  | 'request_export' | 'cancel_export' | 'manage_license' | 'grant_access' | 'revoke_access' | 'set_default' | 'quarantine_default'
const SOME = 20

/** Names the way a person tells them apart: two organizations may have the same one. */
export const placesOf = async (ctx: Ctx): Promise<(Place & { owner: boolean })[]> => {
  const all = await ownOrgs(ctx)
  return all.map((o) => ({ id: o.id, name: all.some((x) => x.id !== o.id && sameName(x.name, o.name)) ? `${o.name}（${tail(o.id)}）` : o.name, owner: o.owner, ...(o.closing ? { closing: o.closing } : {}) }))
}
export const person = <T>(env: Env, userId: string, fn: (ctx: Ctx) => Promise<T>): Promise<T> => asPerson(env, userId, NO_CONNECTION, fn)
/** Inside one's own organization as its operations are. The browser session of the person counts as separate from others, as it does for confirmations. */
export const within = <T>(ctx: Ctx, orgId: string, fn: (c: Ctx) => Promise<T>): Promise<T> => insideOwn(ctx, orgId, true, async (c) => { const why = await shut(c); return why ? fail('UNAVAILABLE', why) : fn(c) })
const op = (name: string): Op => getOp(name)!
/** Which of these organizations are being closed, for the pages that ask for a yes: they know an organization by its number only. One this person does not belong to is not among them. */
export const viewClosing = (env: Env, userId: string, ids: (string | null)[]): Promise<Map<string, Closing>> => person(env, userId, async (ctx) => {
  const out = new Map<string, Closing>()
  for (const id of new Set(ids)) { const c = id === null ? undefined : await unless(['NOT_FOUND', 'UNAVAILABLE'], within(ctx, id, closingOf)); if (c) out.set(id!, c) }
  return out
})
/** An answer as clients get it: dates are text. */
export const read = async (c: Ctx, name: string, input: Obj): Promise<Obj> => JSON.parse(JSON.stringify(await op(name).handler(c, input)))
/** `undefined` for a refusal with one of these codes. Whatever else goes wrong still surfaces. */
export const unless = <T>(codes: string[], found: Promise<T>): Promise<T | undefined> => found.catch((e: unknown) => { if (e instanceof AppError && codes.includes(e.code)) return undefined; throw e })

const alone = async (c: Ctx): Promise<boolean> => (await c.tx.one(`SELECT count(*)::int AS n FROM memberships WHERE org_id=$1 AND status='active'`, [c.org.id]))!['n'] === 1
/** What stands still after an owner changed their mind about closing. */
export const RESUMED = { writes_paused: false, exports_paused: false, connectors_paused: false }
/** For the owner's page about closing: whether nobody else belongs to it, and what of RESUMED is stopped now. */
export const viewEnd = (env: Env, userId: string, orgId?: string): Promise<{ choose: Place[] } | { place: Place; alone: boolean; paused: boolean }> => person(env, userId, async (ctx) => {
  const place = await owned(ctx, orgId, '你在当前组织没有执行此操作的权限。', '你还没有加入任何组织。')
  if ('choose' in place) return place
  return within(ctx, place.id, async (c) => {
    const now = (await c.tx.one('SELECT writes_paused, exports_paused, connectors_paused FROM orgs WHERE id=$1', [place.id]))!
    return { place, alone: await alone(c), paused: Object.values(now).some(Boolean) }
  })
})

// ── Doing one step ──────────────────────────────────────────────────────────────────────────

/** For an operation that asks nothing back in a chat, always or with some inputs, and so has no preview then: what its page shows. */
const OWN_PREVIEW: Partial<Record<Step, NonNullable<Op['confirm']>>> = {
  assign_maintainer: previewAssign as NonNullable<Op['confirm']>,
  manage_license: previewLicense as NonNullable<Op['confirm']>,
  quarantine_default: previewQuarantine as NonNullable<Op['confirm']>,
  // Only the person's own words: whatever a keeper does meanwhile does not keep them from taking it back.
  withdraw_question: async (c, i): Promise<{ preview: Record<string, Json> }> => {
    const asked = (await requestsOf(c, i.question_id))[0]; if (asked?.mine) return { preview: { 发给: asked.with, '请对方决定的事（原文）': asked.text, 说明: '你写的内容和对方的答复都会清除，不能恢复。已经看过的内容无法收回。' } }
    const [own] = await ownQuestions(c, i.question_id); if (!own) return notFound()
    return { preview: { 任务类型: own.task_kind, 你写的内容: own.entries.filter((e) => e.by === 'you' && e.text).map((e) => e.text), 说明: '你写的内容和维护人的答复都会清除，不能恢复。已经有人看过的内容无法收回。' } }
  },
  record_follow_up: async (c, i) => ({ preview: await followedUp(c, i.issue_id) }),
  // A page closes only what nobody else belongs to. The lock keeps it so until it is done.
  request_org_closure: async (c, i) => { await c.tx.lock(`members:${c.org.id}`); if (!await alone(c)) fail('PRECONDITION', '组织里还有其他成员，不能在这里注销。请重新打开这一页。'); return op('request_org_closure').confirm!(c, i) },
}
/**
 * What the person is shown before a step, complete but for the words they add themselves. A form carries its digest, and the step runs only while
 * the digest is the same. Null: nothing to compare, because the step only takes something back, or because the operation itself compares the version
 * that the form was drawn with, as taking a question and giving it back do.
 */
async function shownFor(c: Ctx, name: Step, input: Obj): Promise<{ preview: Obj; digest: string } | null> {
  if (['undo_return', 'start_use', 'resume_held_version', 'withdraw_submission', 'revoke_invite', 'cancel_export', 'revoke_access', 'cancel_org_closure', 'resolve_conflict'].includes(name)) return null
  if (name === 'resolve_submission') {
    if ((await standingOf(c, input['submission_id'])).own) fail('FORBIDDEN', OWN_WORK)
    const preview = await read(c, 'get_submission', { submission_id: input['submission_id'] })
    return { preview, digest: digestOf([name, c.org.id, preview]) }
  }
  const found = await (OWN_PREVIEW[name] ?? op(name).confirm!)(c, input)
  if (!found) return null
  const { preview } = found
  if (name === 'record_follow_up') return { preview, digest: digestOf([name, c.org.id, preview]) }      // the result is chosen on the page that shows the rest
  // Adding something to a question that was answered meanwhile would open it again.
  if (name === 'leave_question') return { preview, digest: digestOf([name, c.org.id, input, preview, readSoFar((await ownQuestions(c, input['question_id']))[0])]) }
  if (name !== 'approve_version') return { preview, digest: digestOf([name, c.org.id, input, preview]) }
  const { 理由: _, ...rest } = preview                       // their own reason is typed on the page that shows the rest
  return { preview: rest, digest: digestOf([name, c.org.id, input['ref'], input['basis'], rest]) }
}

/** Several of one kind that are shown together and done together, or not at all. */
/** Only for one that an agent filled in: on the page of the invitations the button stands beside it. */
const takenBack = async (c: Ctx, i: Obj) => { const { preview } = await openInvitation(c, i['invitation_id']); return { preview, digest: digestOf(['revoke_invite', c.org.id, i, preview] as Json) } }
async function shownForAll(c: Ctx, name: Step, inputs: Obj[]): Promise<{ previews: Obj[]; digest: string }> {
  const all = []; for (const i of inputs) all.push((name === 'revoke_invite' ? await takenBack(c, i) : await shownFor(c, name, i)) ?? notFound())
  return { previews: all.map((x) => x.preview), digest: digestOf(all.map((x) => x.digest)) }
}
/** What `name` would do with this input, for a page that asks before it is done. */
export const previewStep = (env: Env, userId: string, orgId: string, name: Step, input: Obj): Promise<{ preview: Obj; digest: string }> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  await allowed(c, name, input)
  return (await shownFor(c, name, structuredClone(input))) ?? notFound()
}))
export const previewSteps = (env: Env, userId: string, orgId: string, name: Step, inputs: Obj[]): Promise<{ previews: Obj[]; digest: string }> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  for (const i of inputs) await allowed(c, name, i)
  return shownForAll(c, name, structuredClone(inputs))
}))
/** The same for a list in which some may be wrong in themselves: those are named with the reason, by their place in it, and the rest goes on without them. */
export const previewGood = (env: Env, userId: string, orgId: string, name: Step, inputs: Obj[]): Promise<{ good: number[]; bad: Map<number, AppError>; previews: Obj[]; digest: string }> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  const good: number[] = [], bad = new Map<number, AppError>()
  for (const [n, i] of inputs.entries()) try { await allowed(c, name, i); good.push(n) } catch (e) { if (!(e instanceof AppError) || e.code !== 'INVALID') throw e; bad.set(n, e) }
  return { good, bad, ...await shownForAll(c, name, structuredClone(good.map((n) => inputs[n]!))) }
}))
async function allowed(c: Ctx, name: Step, input: Obj): Promise<void> {
  const o = op(name)
  await admit(c.env, c.tx, o, c.org, (await c.tx.one('SELECT access_paused, writes_paused FROM orgs WHERE id=$1', [c.org.id])) as { access_paused: boolean; writes_paused: boolean }, input)
  if (!goesOn(o)) await refuseWhenStopped(c.tx)
  const problems = validate(o.input, input)
  if (problems.some((p) => p.startsWith('/email '))) fail('INVALID', '请核对对方的邮箱：写得不完整，或者里面有不支持的字符。', { problems })
  if (problems.length) fail('INVALID', '有一项没有填写，或格式不对。请检查后再试。', { problems })
}

/** Refuses what an agent could no longer carry out in this organization, before a page keeps the person's yes to a text of theirs. Nothing of it is changed. */
export const stillPossible = (env: Env, userId: string, orgId: string, name: string, intentId: string): Promise<void> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  const o = op(name), stored = (await c.tx.one(`SELECT payload FROM confirmations WHERE id=$1 AND user_id=$2 AND status='pending'`, [intentId, userId]))?.['payload']
  if (!stored) return
  await admit(c.env, c.tx, o, c.org, (await c.tx.one('SELECT access_paused, writes_paused FROM orgs WHERE id=$1', [orgId])) as { access_paused: boolean; writes_paused: boolean }, stored)
  await o.stillPossible?.(c, stored)
}))

/**
 * One step, in one transaction, with the same checks in the same order as execute(). `seen` is the digest of what the page showed. `once` is new for
 * every form that was drawn: a second tap gets the answer of the first. A list is done together or not at all.
 */
export async function takeStep(env: Env, userId: string, orgId: string, name: Step, given: Obj | Obj[], { seen, once, prepared }: { seen: string; once: string; /** Pressed on what an agent filled in, which must still wait. */ prepared?: string }): Promise<Obj> {
  let requestId = ''
  try {
    return await person(env, userId, (ctx) => { requestId = ctx.requestId; return within(ctx, orgId, async (c) => {
      const input = structuredClone(given), several = Array.isArray(input)
      for (const i of several ? input : [input]) await allowed(c, name, i)
      return onceOnly(c, name, once, input, async () => {
        const shown = several ? await shownForAll(c, name, input) : await shownFor(c, name, input)
        if (shown && shown.digest !== seen) fail('CONFLICT', CHANGED)
        if (prepared) await (name === 'approve_version' || name === 'record_review' ? donePrepared(c, String((input as Obj)['ref'] ?? (input as Obj)['target']).replace(/^asset:/, ''), prepared) : doneFilledIn(c, prepared))
        if (!several) return carryOut(c, name, input)
        const done = []; for (const i of input) done.push(await carryOut(c, name, i))
        return { done }
      })
    }) })
  } catch (e) {
    const err = e instanceof AppError ? e : fromDatabase(e)
    env.log('op.failed', { op: name, code: err?.code ?? 'INTERNAL', request_id: requestId, ...(err && REFUSALS.has(err.code) ? { connection_id: null, org_id: orgId } : {}) })
    throw err ?? e
  }
}

/** What an agent filled in for an owner is used up by the press, and has to wait still. */
async function doneFilledIn(c: Ctx, id: string): Promise<void> {
  if (!await c.tx.run(`UPDATE confirmations SET status='consumed', consumed_at=$1, payload=NULL, preview=NULL WHERE id=$2 AND user_id=$3 AND org_id=app_org() AND action=ANY($4) AND status='pending' AND expires_at>$1`, [c.now, id, c.user.id, [PREPARED_STEP, SEND_REPLY]])) notFound()
}
/** As in execute(): a second copy waits here until the first is done, then reads its answer. No client can use the key, for a page has none. */
async function onceOnly(c: Ctx, name: string, once: string, input: Obj, act: () => Promise<Obj>): Promise<Obj> {
  if (!/^[\w-]{10,80}$/.test(once)) fail('INVALID', '页面已失效，请重新打开后再试。')
  const key = [c.org.id, c.user.id, '', name, once], digest = digestOf(input)
  if (!await c.tx.run('INSERT INTO idempotency(org_id,actor,client,operation,key,digest) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [...key, digest])) {
    const prior = await c.tx.one('SELECT digest, response FROM idempotency WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', key)
    return prior?.['digest'] === digest ? prior['response'] as Obj : fail('CONFLICT', '这一步刚才已经完成。请重新打开这一页查看。')
  }
  const out = await act()
  await c.tx.run('UPDATE idempotency SET response=$6 WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', [...key, JSON.stringify(out)])
  await stillMember(c)
  await countStored(c.env, c.tx, c.org.id)
  return out
}
/** The operation itself, after its preview was compared: `input` holds what the preview added to it. */
async function carryOut(c: Ctx, name: Step, input: Obj): Promise<Obj> {
  c.confirmed = !!op(name).confirm
  const out = JSON.parse(JSON.stringify(await op(name).handler(c, input))) as Obj
  await c.audit(name, null)
  if (name === 'record_review' || name === 'approve_version') await donePrepared(c, String(input['ref'] ?? input['target']).replace(/^asset:/, ''))
  return out
}

/**
 * A maintainer's own check and the approval that rests on it, in one transaction: the same two operations with their own checks, previews and lines in the
 * ledger. Refused for anything the page could have said beforehand, neither happens. What others objected may not show before one's own opinion, not even as a
 * refusal, because the opinion could then be changed. So if something of that kind stands in the way, the check is recorded as given and the approval waits;
 * the page says so next to the button.
 */
export async function checkAndApprove(env: Env, userId: string, orgId: string, given: { check: Obj; reason: string }, { seen, once, prepared }: { seen: string; once: string; prepared?: string }): Promise<{ approved: boolean }> {
  let requestId = ''
  try {
    return await person(env, userId, (ctx) => { requestId = ctx.requestId; return within(ctx, orgId, async (c) => {
      const review = structuredClone(given.check), target = /^asset:(.+)$/.exec(String(review['target']))?.[1] ?? notFound(), approval: Obj = { ref: target, reason: given.reason }
      await allowed(c, 'record_review', review); await allowed(c, 'approve_version', approval)
      return onceOnly(c, BOTH, once, { review, approval }, async () => {
        const node: Node = { type: 'asset', ...parseRef(target) ?? notFound() }, version = await read(c, 'get_version', { ref: target }), check = await checkOf(c, node), ahead = check && await approvalAhead(c, node)
        if (!check || !ahead || await wasShown(c, await requiredNodes(c.tx, [node]))) return fail('CONFLICT', CHANGED)
        if (bothDigest(c, version, check, ahead) !== seen) fail('CONFLICT', CHANGED)
        if (ahead.missing.length) fail('NOT_READY', '还不能批准。', { reasons: ahead.missing })
        if (review['verdict'] !== 'pass') fail('INVALID', '只有检查通过，才能同时批准。没有通过的话，请选“只登记我的检查”。')
        if (prepared) await donePrepared(c, target, prepared)
        await shownFor(c, 'record_review', review); await carryOut(c, 'record_review', review)
        const found = await unless(['NOT_READY'], shownFor(c, 'approve_version', approval)), said = (found?.preview['注意'] ?? []) as string[]
        if (!found || said.some((x) => !ahead.notices.includes(x))) return { approved: false }
        await carryOut(c, 'approve_version', approval)
        return { approved: true }
      })
    }) }) as { approved: boolean }
  } catch (e) {
    const err = e instanceof AppError ? e : fromDatabase(e)
    env.log('op.failed', { op: BOTH, code: err?.code ?? 'INTERNAL', request_id: requestId, ...(err && REFUSALS.has(err.code) ? { connection_id: null, org_id: orgId } : {}) })
    throw err ?? e
  }
}
/** Everything the page shows before both are pressed. Opinions of others are not in it, so it does not change with them. */
const bothDigest = (c: Ctx, v: Obj, check: Check, ahead: Ahead): string => digestOf([BOTH, c.org.id, v['ref'], v['title'], v['kind'], v['payload'], v['details'], v['applicability'], v['digest'], v['scope'], v['license'], check, ahead] as Json)

const waitsHere = async (ctx: Ctx, id: string, action: string): Promise<Row | undefined> => ctx.tx.one(`SELECT c.org_id, c.digest, c.payload, c.connection_id FROM confirmations c JOIN connections k ON k.id=c.connection_id AND k.status='active' AND k.epoch=c.connection_epoch WHERE c.id=$1 AND c.user_id=$2 AND c.action=$3 AND c.status='pending' AND c.expires_at>$4`, [id, ctx.user.id, action, ctx.now])
/** What an agent filled in for this person: where it belongs, what they said, and the digest by which it is refused. Null once it no longer waits. */
export const viewPrepared = (env: Env, userId: string, id: string): Promise<{ org: string; digest: string; said: PreparedApproval } | null> => person(env, userId, async (ctx) => {
  const c = await waitsHere(ctx, id, PREPARED_APPROVAL)
  return c ? { org: c['org_id'], digest: c['digest'], said: c['payload'] } : null
})
/** The same for what an owner decides, see ops/prepare.ts: the operation, once for each of its inputs. */
export const viewFilledIn = (env: Env, userId: string, id: string): Promise<{ place: Place; digest: string; step: Prepared; inputs: Obj[] } | null> => person(env, userId, async (ctx) => {
  const c = await waitsHere(ctx, id, PREPARED_STEP), place = c && (await placesOf(ctx)).find((p) => p.id === c['org_id'])
  return place ? { place: { id: place.id, name: place.name, ...(place.closing ? { closing: place.closing } : {}) }, digest: c['digest'], ...stepsOf(c['payload'] as PreparedStep) } : null
})
/** The same for a reply that a maintainer dictated, see ops/reply.ts. `connection`: the one it was filled in on, and whether it may take a yes in the conversation from now on. */
export const viewReply = (env: Env, userId: string, id: string): Promise<{ place: Place; digest: string; step: ReplyStep; input: Obj; connection: string } | null> => person(env, userId, async (ctx) => {
  const c = await waitsHere(ctx, id, SEND_REPLY), place = c && (await placesOf(ctx)).find((p) => p.id === c['org_id'])
  if (!place) return null
  const { step, inputs } = replyOf(c['payload'] as Reply)
  return { place: { id: place.id, name: place.name, ...(place.closing ? { closing: place.closing } : {}) }, digest: c['digest'], step, input: inputs[0]!, connection: c['connection_id'] }
})
/** The check in the person's words. By pressing they say that they read it all and that nothing private is in it. What they did not speak of is not made up for them. */
export const checkSaid = (s: PreparedApproval, rubric: string, sample: (name: string) => string): Obj => ({
  target: `asset:${s.ref}`, sample_digest: sample(s.tried!), rubric_ref: rubric, verdict: s.verdict, hard_failure: false, blind: false, holdout: false, reasons: s.saw,
  cases: [{ id: s.tried!.trim(), result: s.verdict }, ...(rubric === STANDARD.ref ? [...(s.mentioned ?? []).map((m) => MENTIONED[m]), ...(s.verdict === 'pass' ? [3, 4] : [])].map((n) => ({ id: pointId(n), result: 'pass' })) : [])],
})

// ── What waits ──────────────────────────────────────────────────────────────────────────────

export interface Waiting extends Waits { /** What their agents recorded for them in conversations. */ lately: Lately[]; place: Place; owner: boolean; closed: boolean; alone: boolean; /** Only where they are alone: maintainers they invited who have not joined yet. */ invited: number; empty: boolean; follow: { id: string; changed: string | null }[]; reports: Report[]; unkept: number; became: Outcome[] }      // empty: nothing to use here yet, and nothing on its way that this person knows of
/** How many versions the page looks at closely that somebody could perhaps approve, before they ask for all. */
const LOOKED = 50
const invitedKeepers = async (c: Ctx): Promise<number> => (await c.tx.one(`SELECT count(*)::int AS n FROM invitations WHERE org_id=app_org() AND status='pending' AND expires_at>$1 AND permissions && ARRAY['maintainer','owner']`, [c.now]))!['n']
/** Everything that waits for this person, in each of their organizations or in one, by the rule that the notices count by. */
export const viewWaiting = (env: Env, userId: string, orgId?: string): Promise<{ stopped: boolean; orgs: Waiting[]; invitations: Awaited<ReturnType<typeof openInvites>> }> => person(env, userId, async (ctx) => {
  const orgs: Waiting[] = []
  for (const { owner, ...place } of await placesOf(ctx)) if (orgId === undefined || place.id === orgId) orgs.push(await insideOwn(ctx, place.id, true, async (c) => (await shut(c) ? { place, owner, closed: true, alone: false, invited: 0, empty: false, proposals: [], checks: [], approvals: [], later: 0, own: [], mine: [], failed: [], held: [], corrected: [], undecided: [], questions: [], pending: [], asked: [], requests: [], sent: [], follow: [], reports: [], unkept: 0, became: [], lately: [] }
    : await waitingFor(c, orgId ? Infinity : LOOKED).then(async (w) => ({ place, owner, closed: false, ...w, follow: (await followFor(c)).map((f) => ({ id: f.issue_id, changed: f.changed })), reports: await reportsHere(c), became: await becameHere(c), lately: await doneInChat(c), unkept: await orphans(c), ...await otherKeepers(c).then(async (others) => ({ alone: !others, invited: others || !owner ? 0 : await invitedKeepers(c) })), empty: ![w.proposals, w.checks, w.approvals, w.own, w.mine, w.failed, w.undecided].some((x) => x.length) && await nothingUsable(c) })))))
  if (orgId !== undefined && !orgs.length) return notFound()
  return { stopped: await writesStopped(ctx.tx), orgs, invitations: await openInvites(ctx) }
})

/** The next one that this person can decide on, check or approve in this organization, by the rule of that list, and how many there are. Null when there is none. */
export const viewNext = (env: Env, userId: string, orgId: string): Promise<{ page: string; title: string; kind: string; step: 'decide' | 'check' | 'approve' | 'settle' | 'unready'; /** Said in place of the step: why it is theirs alone. */ why?: string; count: number } | null> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  const w = await waitingFor(c, LOOKED), long = w.checks.filter((v) => v.waited), at = (step: 'check' | 'approve' | 'settle' | 'unready') => (v: { ref: string; title: string; kind: string }) => ({ page: `version/${v.ref}/${orgId}`, title: v.title, kind: v.kind, step })
  const all = [...w.mine.map((p) => ({ page: `proposal/${p.id}`, title: p.title, kind: p.kind, step: 'decide' as const, why: onlyOne(p.against) })), ...long.map(at('check')), ...w.proposals.map((p) => ({ page: `proposal/${p.id}`, title: p.title, kind: p.kind, step: 'decide' as const })), ...w.checks.filter((v) => !v.waited).map(at('check')), ...w.approvals.map(at('approve')), ...w.undecided.map((v) => at(v.open ? 'settle' : 'unready')(v))]
  return all[0] ? { ...all[0], count: all.length } : null
}))

// ── Inviting, and who may decide ────────────────────────────────────────────────────────────

/** `text`: as it is passed on in Chinese or English, `who`, `org` and `link`: what a page in another language puts it together from. */
export interface Invitation { id: string; recipient: string; email: string | null; permissions: Permission[]; expires: Date; text: { zh: string; en: string }; who: string; org: string; link: string }
export type InviteView = { choose: Place[] } | { place: Place; alone: boolean; more: boolean; members: { id: string; alias: string; permissions: Permission[] }[]; invitations: Invitation[] }
/** The organization of an owner's page. Without `orgId` the only one they own, or they choose. `refusal`: for its other members; `none`: for somebody who belongs nowhere. */
export async function owned(ctx: Ctx, orgId: string | undefined, refusal: string, none: string): Promise<Place | { choose: Place[] }> {
  const all = await placesOf(ctx), own = all.filter((o) => o.owner).map(({ owner: _, ...place }): Place => place)
  if (orgId === undefined) return own.length === 1 ? own[0]! : own.length ? { choose: own } : fail('FORBIDDEN', all.length ? refusal : none)
  return own.find((o) => o.id === orgId) ?? (all.some((o) => o.id === orgId) ? fail('FORBIDDEN', refusal) : notFound())
}
/** The open ones, or those of them with these numbers, in the order of the numbers. */
const invitationsOf = async (c: Ctx, only: string[] | null): Promise<Invitation[]> => (await c.tx.rows(`SELECT invitation_id, org_name, inviter_alias, target_user, target_email, permissions, expires_at FROM invitations WHERE org_id=app_org() AND status='pending' AND expires_at>$1
  AND ($2::text[] IS NULL OR invitation_id=ANY($2)) ORDER BY array_position($2, invitation_id), expires_at, invitation_id LIMIT 100`, [c.now, only])).map((i) => ({
  id: i['invitation_id'], recipient: i['target_email'] ?? i['target_user'], email: i['target_email'], permissions: i['permissions'], expires: i['expires_at'], who: plainName(i['inviter_alias']), org: plainName(i['org_name']), link: doUrl(c.env, `join/${i['invitation_id']}`),
  text: invitationText(c.env, { id: i['invitation_id'], inviter: i['inviter_alias'], org: i['org_name'], email: i['target_email'], expires: i['expires_at'] }) }))
export const viewInvitations = (env: Env, userId: string, orgId: string, ids: string[]): Promise<Invitation[]> => person(env, userId, (ctx) => within(ctx, orgId, (c) => invitationsOf(c, ids)))
export const viewInvite = (env: Env, userId: string, orgId?: string): Promise<InviteView> => person(env, userId, async (ctx) => {
  const place = await owned(ctx, orgId, '只有组织的所有者可以邀请成员和调整权限。', '你还没有加入任何组织，所以还不能邀请别人。请先在你的智能体里连接 A2A.FUN，并在授权页面创建组织。')
  if ('choose' in place) return place
  return within(ctx, place.id, async (c) => {
    const list = await read(c, 'list_members', { limit: 100 }) as { members: { user_id: string; alias: string; permissions: Permission[] }[] }
    return {
      place, alone: !await otherKeepers(c), more: 'next_cursor' in list, members: list.members.filter((m) => m.user_id !== userId).map((m) => ({ id: m.user_id, alias: m.alias, permissions: m.permissions })), invitations: await invitationsOf(c, null),
    }
  })
})

// ── Members, and what nobody looks after ────────────────────────────────────────────────────

/** `needs`: what an owner can hand to one of `keepers` here. `rewrite`: resources that name somebody who is gone, which takes a new version. `hidden`: what has nobody either, and this owner may not see. */
export type PeopleView = { choose: Place[] } | { place: Place; members: { id: string; alias: string; permissions: Permission[] }[]; more: boolean; keepers: Place[]; needs: Unkept[]; rewrite: string[]; hidden: number }
export const viewPeople = (env: Env, userId: string, orgId?: string): Promise<PeopleView> => person(env, userId, async (ctx) => {
  const place = await owned(ctx, orgId, '只有组织的所有者可以移除成员和选择内容由谁维护。', '你还没有加入任何组织。')
  if ('choose' in place) return place
  return within(ctx, place.id, async (c) => {
    const list = await read(c, 'list_members', { limit: 100 }) as { members: { user_id: string; alias: string; permissions: Permission[] }[] }, open = await unkept(c), named = open.filter((x) => x.title !== null)
    const keepers = await c.tx.rows(`SELECT user_id AS id, alias AS name FROM memberships WHERE org_id=app_org() AND status='active' AND permissions && '{maintainer,owner}' ORDER BY user_id=$1, alias`, [userId])
    return { place, members: list.members.filter((m) => m.user_id !== userId).map((m) => ({ id: m.user_id, alias: m.alias, permissions: m.permissions })), more: 'next_cursor' in list, keepers: keepers as unknown as Place[],
      needs: named.filter((x) => x.why === 'maintainer'), rewrite: named.filter((x) => x.why === 'custodian').map((x) => x.title!), hidden: open.length - named.length }
  })
})

// ── One proposal ────────────────────────────────────────────────────────────────────────────

/** `chosen`: who gets to read it once it is accepted, and who was asked to decide, where only some people may see it. `standing`: whoever has access to all versions and so gets this one too, by name for somebody who decides on access, else only that there is somebody. */
/** `became`: how the version that came of it stands now, null while there is none or when this person may not see it. `usable` is false only for an approved one. `nobody`: it is their own, and nobody has it on their list. */
export interface ProposalView { place: Place; proposal: Obj; /** A whole table or long text came of it, which has a page of its own. */ table: boolean; /** Colleagues who look up the one in use are shown it already, as not confirmed yet. */ early: boolean; became: Awaited<ReturnType<typeof standsNow>> | null; digest: string; chosen: { readers: string[]; standing: string[]; unnamed: boolean; reviewer: string | null } | null; own: boolean; decides: boolean; nobody: boolean; alone: boolean; owner: boolean; /** Their press puts it in use without anybody's approval. */ start: 'first' | 'confirm' | false; /** What ends with that press: of their own, another rule of theirs; of a change, what was planned for a later day. */ ends?: Awaited<ReturnType<typeof endsWith>>; /** A newer version is in force than the one that it changes, so nobody can take it in any more. */ moved?: string | undefined; /** A fact that holds only from a later day. */ later: boolean; /** They sent it back themselves, and can still take that back. */ undo: boolean }
async function chosenFor(c: Ctx, p: Obj): Promise<ProposalView['chosen']> {
  if (p['audience'] !== 'restricted' || !p['content']) return null
  const ids = p['content']['reader_ids'] as string[], names = new Map((await c.tx.rows(`SELECT user_id, alias FROM memberships WHERE org_id=app_org() AND status='active'
    AND (user_id=ANY($1) OR user_id=(SELECT reviewer_id FROM submissions WHERE org_id=app_org() AND submission_id=$2))`, [ids, p['submission_id']])).map((m) => [m['user_id'] as string, m['alias'] as string]))
  const standing = (await c.tx.rows(`SELECT m.alias FROM memberships m JOIN submissions s ON s.org_id=m.org_id AND s.submission_id=$2 WHERE m.org_id=app_org() AND m.status='active' AND m.user_id<>ALL($1) AND m.user_id<>s.submitter_id AND m.user_id IS DISTINCT FROM s.reviewer_id
    AND EXISTS (SELECT 1 FROM grants g WHERE g.org_id=m.org_id AND g.asset_id=s.asset_id AND g.user_id=m.user_id AND g.revision IS NULL AND g.status='active' AND g.actions && '{read,review}' AND (g.valid_until IS NULL OR g.valid_until>$3)) ORDER BY m.alias, m.user_id`, [ids, p['submission_id'], c.now])).map((m) => m['alias'] as string)
  const named = !!standing.length && await governsAll(c, p['asset_id'])
  return { readers: ids.map((id) => names.get(id)).filter((x) => x !== undefined), standing: named ? standing : [], unnamed: !!standing.length && !named, reviewer: [...names].find(([id]) => !ids.includes(id))?.[1] ?? null }
}
/** For its author, what a check came to stands in place of `candidate`. */
const CHECKED = new Set<Told['status']>(['passed', 'failed', 'disputed', 'more_needed'])
/** Its number is known to nobody outside, and only one's own organizations are looked through. */
export const viewProposal = (env: Env, userId: string, id: string): Promise<ProposalView> => person(env, userId, async (ctx) => {
  for (const { owner, ...place } of await placesOf(ctx)) {
    const found = await insideOwn(ctx, place.id, true, async (c) => {
      const at = await unless(['NOT_FOUND'], standingOf(c, id))
      if (!at) return undefined
      const why = await shut(c); if (why) return fail('UNAVAILABLE', why)
      const proposal = await read(c, 'get_submission', { submission_id: id })
      const became = proposal['result_ref'] ? await unless(['NOT_FOUND'], standsNow(c, proposal['result_ref'])) ?? null : null, checked = became?.status === 'candidate' && at.own && (await toldAuthor(c, [{ type: 'asset', ...parseRef(proposal['result_ref'])! }])).values().next().value
      return { place, owner, proposal, table: !!became && !!await c.tx.one('SELECT 1 FROM asset_texts WHERE org_id=app_org() AND asset_id=$1', [parseRef(proposal['result_ref'])!.id]), became: checked && CHECKED.has(checked.status) ? { ...became!, status: checked.left ? 'check_so_far' : `check_${checked.status}` } : became, digest: digestOf(['resolve_submission', c.org.id, proposal]), chosen: await chosenFor(c, proposal), start: proposal['status'] === 'submitted' && await mayStart(c, { submission: id }), ends: proposal['status'] === 'submitted' ? await endsWith(c, id) : undefined, moved: await movedOn(c, id), later: !!proposal['content']?.payload && startsLater(c, proposal['kind'], proposal['content'].payload), undo: await mayUndo(c, id), early: proposal['status'] === 'submitted' && await seenWaiting(c, (await c.tx.one('SELECT * FROM submissions WHERE org_id=app_org() AND submission_id=$1', [id]))!), ...at, alone: !await otherKeepers(c) }
    })
    if (found) return found
  }
  return notFound()
})

// ── One question ────────────────────────────────────────────────────────────────────────────

type Own = Awaited<ReturnType<typeof ownQuestions>>[number]
/** What was said to the person until now. That somebody took it, or gave it back, is not among it. */
const readSoFar = (own: Own | undefined): Json => (own ? [own.status === 'answered', own.entries] as unknown as Json : null)
/** `off`: the operator has switched new work off. `named`: titles of the versions named in it, as this person may know them. */
interface Asked { place: Place; owner: boolean; alone: boolean; off: boolean; named: Record<string, string> }
/** For the person who asked: `state` is what they had read, `nobody` that there is no one who could answer. For keepers: what list_questions says of it, those dealt with together, those that may be the same, and `methods` that an answer can name. */
export type QuestionView = Asked & ({ own: Own; state: string; nobody: boolean } | { own: null; question: Obj; group: Obj[]; alike: Obj[]; methods: { ref: string; title: string }[]; more: boolean })
const METHODS = 100
export const viewQuestion = (env: Env, userId: string, id: string): Promise<QuestionView> => person(env, userId, async (ctx) => {
  for (const { owner, ...place } of await placesOf(ctx)) {
    const found = await insideOwn(ctx, place.id, true, async (c): Promise<QuestionView | undefined> => {
      const q = await c.tx.one(`SELECT q.task_kind, q.settled, q.audience, ${OWN} AS mine FROM questions q WHERE ${SEES} AND (${OWN} OR ${NOT_OWN}) AND q.question_id=$4`, [...seesParams(c), id])
      if (!q) return undefined
      const why = await shut(c); if (why) return fail('UNAVAILABLE', why)
      const named: Record<string, string> = {}, base: Asked = { place, owner, alone: !await otherKeepers(c), off: env.orgLearning === 'off', named }
      const name = async (refs: unknown[]) => { for (const ref of new Set(refs)) { const m = typeof ref === 'string' && await sharedMethod(c, ref); if (m) named[m.ref] = m.title } }
      if (q['mine']) {
        const own = (await lookAtOwn(c, id))[0]!; await name([own.about_ref, own.ref, own.instead?.ref])
        return { ...base, own, state: digestOf(readSoFar(own)), nobody: await nobodyThere(c, q['audience']) }
      }
      const all: Obj[] = []
      for (let cursor: string | undefined; ;) { const page = await read(c, 'list_questions', { status: q['settled'] ? 'answered' : 'open', task_kind: q['task_kind'], ...(cursor ? { cursor } : {}) }); all.push(...page['questions']); if (!(cursor = page['next_cursor'])) break }
      const question = all.find((x) => x['question_id'] === id) ?? fail('CONFLICT', CHANGED), of = (ids: string[]) => all.filter((x) => ids.includes(x['question_id'])); await name([question['about_ref'], ...question['entries'].map((e: Obj) => e['ref'])])
      const methods = await c.tx.rows(`SELECT v.asset_id||'@'||v.revision AS ref, v.title FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE a.usable AND a.can_see AND v.scope='org' AND v.verified_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id=v.org_id AND n.asset_id=v.asset_id AND n.revision>v.revision AND n.status='verified') ORDER BY coalesce(jsonb_exists(v.applicability->'task_kinds',$4),false) DESC, v.title, v.asset_id LIMIT ${METHODS + 1}`, [...accessParams(c), q['task_kind']]) as { ref: string; title: string }[]
      return { ...base, own: null, question, group: of(question['together_with']), alike: of(question['same_kind']), methods: methods.slice(0, METHODS), more: methods.length > METHODS }
    })
    if (found) return found
  }
  return notFound()
})

// ── A request between two people ───────────────────────────────────────────────────────────

/** `off`: the operator has switched new work off, so nothing can be answered. */
export interface RequestView { place: Place; you: 'asked' | 'were_asked'; off: boolean; request: Request }
/** For the two of them alone. Whoever was asked has it before them from now on, and for whoever asked it is no news any more. */
export const viewRequest = (env: Env, userId: string, id: string): Promise<RequestView> => person(env, userId, async (ctx) => {
  for (const { owner: _, ...place } of await placesOf(ctx)) {
    const found = await insideOwn(ctx, place.id, true, async (c): Promise<RequestView | undefined> => {
      if (!(await requestsOf(c, id)).length) return undefined
      const why = await shut(c); if (why) return fail('UNAVAILABLE', why)
      const request = (await lookAt(c, id))[0]!
      return { place, you: request.mine ? 'asked' : 'were_asked', off: env.orgLearning === 'off', request }
    })
    if (found) return found
  }
  return notFound()
})

// ── One report about a method ───────────────────────────────────────────────────────────────

const issueHere = (c: Ctx, id: string): Promise<Row | undefined> => c.tx.one(`SELECT i.* FROM issues i WHERE i.org_id=app_org() AND i.issue_id=$4 AND EXISTS (SELECT 1 FROM visible_targets($1,$2,$3) v WHERE v.node_type=i.target_type AND v.node_id=i.target_id AND v.revision=i.target_rev)`, [...accessParams(c), id])
/** What a follow-up is about: closed how, and until when it was watched. */
const followedUp = async (c: Ctx, id: string): Promise<Obj> => { const i = await issueHere(c, id) ?? notFound(); return { issue: id, status: i['status'], changed: i['resolution'], until: i['watch_until']?.toISOString() ?? null } }
/** `said`: what people wrote with it, for whoever maintains it; never who. `due`: this person may say now how it went. `newer`: the newest approved version after the one it is about, whether or not it mends this. */
export interface ReportView { place: Place; /** They own the organization. */ owner: boolean; issue: Obj; title: string | null; keeper: boolean; said: Obj[]; due: boolean; newer: string | null; digest: string; /** Only of an open contradiction that this person can read. */ sides?: (Side & { later: string | null })[] | undefined }
/** Of a fact that holds only from a later day: whether another one goes on until then, and both in words. */
const fromLater = async (c: Ctx, v: Version): Promise<{ old: boolean; says: string } | null> => { const on = startsOn(c, v['kind'], v['payload']), old = on !== null && !!(await holdsToday(c, v))?.access.usable; return on === null ? null : { old, says: fromWhen(on, old) } }
/** For whoever maintains what it is about, and for the member who agreed to look again. Nobody else learns that it has a page. */
export const viewReport = (env: Env, userId: string, id: string): Promise<ReportView> => person(env, userId, async (ctx) => {
  for (const { owner, ...place } of await placesOf(ctx)) {
    const found = await insideOwn(ctx, place.id, true, async (c): Promise<ReportView | undefined> => {
      const row = await issueHere(c, id); if (!row) return undefined
      const at: Node = { type: row['target_type'], id: row['target_id'], revision: row['target_rev'] }, of = at.type === 'delivery' ? await capabilityOf(c, at) : at, keeper = await maintains(c, of.type === 'asset' ? 'asset' : 'capability', of.id)
      if (!keeper && row['follow_up_by'] !== c.org.alias) return undefined
      const why = await shut(c); if (why) return fail('UNAVAILABLE', why)
      let issue: Obj | undefined
      for (let cursor: string | undefined; !issue;) { const page = await read(c, 'list_issues', { target: nodeRef(at), ...(cursor ? { cursor } : {}) }); issue = page['issues'].find((x: Obj) => x['issue_id'] === id); if (!(cursor = page['next_cursor'])) break }
      if (!issue) return fail('CONFLICT', CHANGED)
      const said: Obj[] = []; if (keeper) for (const e of (issue['attempts'] as Obj[]).filter((e) => e['source'] === 'feedback').slice(-SOME)) said.push(...(await read(c, 'list_feedback', { feedback_id: e['event_id'] }))['feedback'])
      const v = at.type === 'delivery' ? undefined : await c.tx.one(`SELECT title FROM ${at.type}_versions WHERE org_id=app_org() AND ${at.type}_id=$1 AND revision=$2`, [at.id, at.revision])
      const both = keeper && row['issue_type'] === 'conflict' && row['status'] !== 'closed' ? await sidesOf(c, id) : undefined
      const sides: ReportView['sides'] = both && []; for (const x of both ?? []) { const s = parseRef(x.ref)!; sides!.push({ ...x, later: (await fromLater(c, await assetVersion(c, s.id, s.revision, 'can_see')))?.says ?? null }) }
      return { place, issue, sides, owner, title: v?.['title'] ?? null, keeper, said, newer: await newerApproved(c, at), due: row['status'] === 'closed' && !row['follow_up_result'] && !!row['watch_until'] && row['watch_until'] <= c.now, digest: digestOf(['record_follow_up', c.org.id, await followedUp(c, id)]) }
    })
    if (found) return found
  }
  return notFound()
})

// ── One version ─────────────────────────────────────────────────────────────────────────────

/** Approving, as far as this person may: ready with what it would do, or what is still missing. Null: it is not theirs to approve, or nothing is left to approve. */
export type Approval = { preview: Obj; digest: string } | { missing: { code: string; text: string }[] } | null
async function approvalOf(c: Ctx, ref: string): Promise<Approval> {
  try { return await shownFor(c, 'approve_version', { ref, reason: '核对后批准' }) } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_READY') return { missing: (e.details as Obj)['reasons'] }
    if (e instanceof AppError && ['FORBIDDEN', 'PRECONDITION', 'NOT_FOUND'].includes(e.code)) return null
    throw e
  }
}
/** Checking, for someone who still has to. `general`: by the general standard of the service, while the organization has none that fits. `why`: by nothing, and the reason. `open`: cases that must pass and that they have not run, by sample. `known`: failures it has to be shown to handle. */
export interface Check { rubrics: { ref: string; title: string; content: Obj }[]; general: boolean; why: string | null; known: { ref: string; title: string }[]; open: { sample: string; ids: string[] }[] }
async function checkOf(c: Ctx, node: Node): Promise<Check | null> {
  const left = (await unjudged(c, [node])).get(nodeRef(node))
  if (!left) return null
  const rubrics: Check['rubrics'] = [], known: Check['known'] = [], open = new Map<string, string[]>()
  const rules = await c.tx.rows(`SELECT v.asset_id, v.revision FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
    WHERE v.kind='judgment' AND a.can_read AND (a.usable OR v.asset_id=$4 AND v.revision=$5) ORDER BY v.asset_id=$4 AND v.revision=$5 DESC, v.title, v.asset_id, v.revision DESC LIMIT ${SOME}`, [...accessParams(c), node.id, node.revision])
  for (const r of rules) {
    const v = await assetVersion(c, r['asset_id'], r['revision'])
    if (await unless(['PRECONDITION'], requireRubric(c, v, node).then(() => true))) rubrics.push({ ref: formatRef(v['asset_id'], v['revision']), title: v['title'], content: { ...v['payload'], ...(v['details']?.reasons ? { reasons: v['details'].reasons } : {}) } })
  }
  const why = rubrics.length ? null : await requireStandard(c, node).then(() => null, (e: unknown) => { if (e instanceof AppError && e.code === 'PRECONDITION') return e.message; throw e })
  for (const ref of await toTest(c, await requiredNodes(c.tx, [node]))) { const at = parseRef(ref)!, v: Row | undefined = await unless(['NOT_FOUND'], assetVersion(c, at.id, at.revision, 'can_see')); known.push({ ref, title: v?.['title'] ?? ref }) }
  if (left.length) for (const o of await c.tx.rows('SELECT sample, id FROM open_cases($1,$2,$3,$4)', [c.user.id, node.type, node.id, node.revision])) open.set(o['sample'], [...open.get(o['sample']) ?? [], o['id']])
  return { rubrics, general: !rubrics.length && !why, why, known, open: [...open].map(([sample, ids]) => ({ sample, ids })) }
}
/** What a version alters in the one it was made from, and why, as its proposal said. For whoever checks, approves or wrote it: `why` was written for them. A version before it that they may not read is not named. */
export interface Change { base: string | null; diff: Obj[]; why: Obj | null }
async function changeOf(c: Ctx, node: Node, own: boolean): Promise<Change | null> {
  const v = await assetVersion(c, node.id, node.revision, 'can_see')
  if (!v['base_revision'] || !v.access.can_read || !own && !v.access.can_review) return null
  const b = await unless(['NOT_FOUND'], assetVersion(c, node.id, v['base_revision'])), of = (x: Version) => ({ title: x['title'], ...bodyFor(c, x), applicability: x['applicability'] })
  const s = await c.tx.one(`SELECT content->'change' AS why FROM submissions WHERE org_id=app_org() AND asset_id=$1 AND result_revision=$2 AND status='accepted' AND content->'change' IS NOT NULL ORDER BY submitted_at`, [node.id, node.revision])
  return { base: b ? refOf(b) : null, diff: b ? differences(of(b), of(v)) : [], why: s?.['why'] ?? null }
}
/** `told` and `said`: for whoever wrote it, how its check stands and, once they may read it, what was said. `did`: this person recorded a check of it. `shown`: they read what others said before they gave an opinion of their own, so a check of theirs counts for reference only. */
export type VersionView = { choose: Place[] } | { place: Place; version: Obj; own: boolean; did: boolean; shown: boolean; keeper: boolean; owner: boolean; alone: boolean; told: Told | null; said: Said[]; /** Their press puts it in use without an approval. */ start: 'first' | 'confirm' | false; /** A fact that holds only from a later day. */ later: boolean; /** Such a one once it is agreed to. `old`: another one goes on until that day. `starts`: both in words, null where something else stands in its way. */ plan: { starts: string | null; old: boolean } | null; /** An agent put it down as the person's word. */ inChat: boolean; change: Change | null; check: Check | null; approval: Approval; both: (Ahead & { digest: string }) | null; /** One that works without an approval, and what stopping it for good would show. */ first: FirstUse | null; stop: string | null; /** Another one says something else, and which one stays is not decided yet. `issue`: where this person could decide it. */ dispute: { issue: string | null } | null; /** The version before it, where everybody could go back to that one. `seen`: for a keeper, what doing so would show. */ back: { ref: string; title: string; seen: string } | null }
/**
 * One fixed version with everything this person may do about it. Numbers are per organization, so where several of theirs have this one, they choose.
 * `asked`: to approve without a check of their own. Until then nothing is worked out that would show what others said, because reading that is kept.
 */
export const viewVersion = (env: Env, userId: string, ref: string, orgId?: string, asked = false): Promise<VersionView> => person(env, userId, async (ctx) => {
  const at = parseRef(ref) ?? notFound(), node: Node = { type: 'asset', ...at }, all = await placesOf(ctx), found: (Place & { owner: boolean })[] = []
  for (const p of all) if ((orgId === undefined || p.id === orgId) && await insideOwn(ctx, p.id, true, (c) => unless(['NOT_FOUND'], assetVersion(c, at.id, at.revision, 'can_see')))) found.push(p)
  // Whoever could open it before reads what became of it, as their agent does. Nobody is told to look for another account.
  if (!found.length) for (const p of all) if (orgId === undefined || p.id === orgId) await unless(['NOT_FOUND', 'UNAVAILABLE'], within(ctx, p.id, (c) => sayStopped(c, node, assetVersion(c, at.id, at.revision, 'can_see'))))
  if (!found.length) return notFound()
  if (found.length > 1) return { choose: found.map(({ id, name }) => ({ id, name })) }
  const { owner, ...place } = found[0]!
  return within(ctx, place.id, async (c) => {
    const version = await read(c, 'get_version', { ref }), own = (await authorsOf(c.tx, [node])).has(userId), check = own ? null : await checkOf(c, node), keeper = await maintains(c, 'asset', node.id)
    const shown = !!check && await wasShown(c, await requiredNodes(c.tx, [node])), ahead = check && !shown ? await approvalAhead(c, node) : null
    const did = !!await c.tx.one(`SELECT 1 FROM reviews WHERE org_id=app_org() AND target_type='asset' AND target_id=$1 AND target_rev=$2 AND reviewer_id=$3 LIMIT 1`, [node.id, node.revision, userId])
    const told = own ? (await toldAuthor(c, [node])).get(nodeRef(node)) ?? null : null, said = own && told?.status !== 'being_checked' ? (await saidTo(c, [ref])).get(ref) ?? [] : []
    const first = await firstUseOf(c, node.id, node.revision), stop = first?.state === 'held' && !own && keeper ? (await shownFor(c, 'suspend_version', { ref, reason: 'wrong_content' }))?.digest ?? null : null
    const row = first && first.state !== 'ended' && (own || keeper) ? await assetVersion(c, node.id, node.revision, 'can_see') : null, way = row && await wayBackFrom(c, row)
    const back = way && { ...way, seen: (await shownFor(c, 'suspend_version', { ref, reason: 'wrong_content', go_back_to: way.ref }))?.digest ?? '' }
    // Whoever has yet to check a new one that they do not look after is told nothing of it, as before.
    const later = startsLater(c, String(version['kind']), (version['payload'] ?? {}) as Row), planned = later && version['status'] === 'verified' ? await assetVersion(c, node.id, node.revision, 'can_see') : null, on = planned && await fromLater(c, planned)
    const plan = on && { old: on.old, starts: planned!.access.reason === 'not_effective_yet' ? on.says : null }
    const open = keeper || version['status'] !== 'candidate' ? await c.tx.one(`SELECT issue_id FROM issues WHERE org_id=app_org() AND target_type='asset' AND target_id=$1 AND target_rev=$2 AND issue_type='conflict' AND status<>'closed' ORDER BY created_at, issue_id LIMIT 1`, [node.id, node.revision]) : undefined
    return { place, version, dispute: open && ['verified', 'candidate'].includes(version['status']) ? { issue: keeper ? open['issue_id'] : null } : null, first, stop, back, own, did, shown, keeper, owner, told, said, start: await mayStart(c, node), later, plan, inChat: await recordedInChat(c, node.id, node.revision), alone: !await otherKeepers(c), change: await changeOf(c, node, own), check, approval: own || ahead && !asked ? null : await approvalOf(c, ref), both: check && ahead ? { ...ahead, digest: bothDigest(c, version, check, ahead) } : null }
  })
})

/** What the page of a shared table or long text says besides. `changes`: the latest `most`, and one more where there are more. `stop`: for whoever may stop it now, what doing so would show. `may`: they could change it now. */
export const viewDocument = (env: Env, userId: string, orgId: string, ref: string, most: number | null): Promise<{ changes: TextChange[]; /** Nothing in it was changed since it was kept. */ asKept: boolean; stop: string | null; may: boolean }> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  const { id, revision } = parseRef(ref) ?? notFound(), v = await assetVersion(c, id, revision, 'can_see') as Version
  return { changes: await changesOf(c, v, most && most + 1), asKept: !await c.tx.one('SELECT 1 FROM asset_text_changes WHERE org_id=app_org() AND asset_id=$1 AND change>1 AND count>0', [id]), may: await mayChange(c, v), stop: v['status'] === 'verified' && mayStop(c, v) ? (await shownFor(c, 'suspend_version', { ref, reason: 'other' }))?.digest ?? '' : null }
}))
