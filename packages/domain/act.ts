/**
 * What a person does themselves on the trusted pages under /do: decide on a proposal, check and approve a version, invite people. There is no
 * second set of rules: every step is an operation of the registry with its own preview, permission checks, handler and line in the ledger. The
 * page is the person's approval, so it runs what it showed, and only if that is still the same. The caller is a browser session, never a model:
 * nothing in packages/domain/ops may import this file.
 */
import type { Ctx, Env, Op, Permission } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { admit, OWNERS_ONLY, REFUSALS, stillMember, validate } from '#core/execute.ts'
import { AppError, fail, fromDatabase, notFound } from '#core/errors.ts'
import { refuseWhenStopped, goesOn, writesStopped } from '#core/stop.ts'
import { digestOf, formatRef, parseRef, sameName, tail, type Json } from '#core/util.ts'
import { insideOwn, invitationText, openInvites, otherKeepers, ownOrgs, previewAssign, shut } from '#ops/identity.ts'
import { accessParams, assetVersion, isKeeper, maintains, type Node } from './access.ts'
import { unkept, type Unkept } from './keepers.ts'
import { asPerson, CHANGED, NO_CONNECTION } from './connect.ts'
import { getOp } from './registry.ts'
import { bodyFor, nothingUsable, refOf, type Version } from './assets/common.ts'
import { differences } from './assets/find.ts'
import { standingOf } from './assets/submissions.ts'
import { approvalAhead, type Ahead } from './capabilities/approve.ts'
import { authorsOf, nodeRef, requiredNodes, unjudged } from './capabilities/graph.ts'
import { requireRubric, toTest, wasShown } from './capabilities/reviews.ts'
import { requireStandard } from './capabilities/standard.ts'
import { waitingFor, type Waits } from './waiting.ts'

type Obj = Record<string, any>
export interface Place { id: string; name: string }
export { CHANGED }
export const OWN_WORK = '这是你自己提交的内容，要由另一位维护人批准。'
/** The check and the approval of one candidate, pressed as one. */
const BOTH = 'check_and_approve'
/** The operations that have a page here. */
export type Step = 'invite_member' | 'revoke_invite' | 'set_member_permissions' | 'resolve_submission' | 'record_review' | 'approve_version' | 'remove_member' | 'assign_maintainer'
const SOME = 20

/** Names the way a person tells them apart: two organizations may have the same one. */
const placesOf = async (ctx: Ctx): Promise<(Place & { owner: boolean })[]> => {
  const all = await ownOrgs(ctx)
  return all.map((o) => ({ id: o.id, name: all.some((x) => x.id !== o.id && sameName(x.name, o.name)) ? `${o.name}（${tail(o.id)}）` : o.name, owner: o.owner }))
}
const person = <T>(env: Env, userId: string, fn: (ctx: Ctx) => Promise<T>): Promise<T> => asPerson(env, userId, NO_CONNECTION, fn)
/** Inside one's own organization as its operations are. The browser session of the person counts as separate from others, as it does for confirmations. */
const within = <T>(ctx: Ctx, orgId: string, fn: (c: Ctx) => Promise<T>): Promise<T> => insideOwn(ctx, orgId, true, async (c) => (await shut(c) ? fail('UNAVAILABLE', OWNERS_ONLY) : fn(c)))
const op = (name: string): Op => getOp(name)!
/** An answer as clients get it: dates are text. */
const read = async (c: Ctx, name: string, input: Obj): Promise<Obj> => JSON.parse(JSON.stringify(await op(name).handler(c, input)))
/** `undefined` for a refusal with one of these codes. Whatever else goes wrong still surfaces. */
const unless = <T>(codes: string[], found: Promise<T>): Promise<T | undefined> => found.catch((e: unknown) => { if (e instanceof AppError && codes.includes(e.code)) return undefined; throw e })

// ── Doing one step ──────────────────────────────────────────────────────────────────────────

/** For an operation that asks nothing back in a chat and so has no preview: what its page shows. */
const OWN_PREVIEW: Partial<Record<Step, NonNullable<Op['confirm']>>> = { assign_maintainer: previewAssign as NonNullable<Op['confirm']> }
/**
 * What the person is shown before a step, complete but for the words they add themselves. A form carries its digest, and the step runs only while
 * the digest is the same. Null: the step only takes something back, so there is nothing to compare.
 */
async function shownFor(c: Ctx, name: Step, input: Obj): Promise<{ preview: Obj; digest: string } | null> {
  if (name === 'revoke_invite') return null
  if (name === 'resolve_submission') {
    if ((await standingOf(c, input['submission_id'])).own) fail('FORBIDDEN', OWN_WORK)
    const preview = await read(c, 'get_submission', { submission_id: input['submission_id'] })
    return { preview, digest: digestOf([name, c.org.id, preview]) }
  }
  const { preview } = (await (op(name).confirm ?? OWN_PREVIEW[name]!)(c, input))!
  if (name !== 'approve_version') return { preview, digest: digestOf([name, c.org.id, input, preview]) }
  const { 理由: _, ...rest } = preview                       // their own reason is typed on the page that shows the rest
  return { preview: rest, digest: digestOf([name, c.org.id, input['ref'], input['basis'], rest]) }
}

/** Several of one kind that are shown together and done together, or not at all. */
async function shownForAll(c: Ctx, name: Step, inputs: Obj[]): Promise<{ previews: Obj[]; digest: string }> {
  const all = []; for (const i of inputs) all.push((await shownFor(c, name, i)) ?? notFound())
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
async function allowed(c: Ctx, name: Step, input: Obj): Promise<void> {
  const o = op(name)
  await admit(c.env, c.tx, o, c.org, (await c.tx.one('SELECT access_paused, writes_paused FROM orgs WHERE id=$1', [c.org.id])) as { access_paused: boolean; writes_paused: boolean }, input)
  if (!goesOn(o)) await refuseWhenStopped(c.tx)
  const problems = validate(o.input, input)
  if (problems.some((p) => p.startsWith('/email '))) fail('INVALID', '请核对对方的邮箱：写得不完整，或者里面有不支持的字符。', { problems })
  if (problems.length) fail('INVALID', '有一项没有填写，或格式不对。请检查后再试。', { problems })
}

/**
 * One step, in one transaction, with the same checks in the same order as execute(). `seen` is the digest of what the page showed. `once` is new for
 * every form that was drawn: a second tap gets the answer of the first. A list is done together or not at all.
 */
export async function takeStep(env: Env, userId: string, orgId: string, name: Step, given: Obj | Obj[], { seen, once }: { seen: string; once: string }): Promise<Obj> {
  let requestId = ''
  try {
    return await person(env, userId, (ctx) => { requestId = ctx.requestId; return within(ctx, orgId, async (c) => {
      const input = structuredClone(given), several = Array.isArray(input)
      for (const i of several ? input : [input]) await allowed(c, name, i)
      return onceOnly(c, name, once, input, async () => {
        const shown = several ? await shownForAll(c, name, input) : await shownFor(c, name, input)
        if (shown && shown.digest !== seen) fail('CONFLICT', CHANGED)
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

/** As in execute(): a second copy waits here until the first is done, then reads its answer. No client can use the key, for a page has none. */
async function onceOnly(c: Ctx, name: string, once: string, input: Obj, act: () => Promise<Obj>): Promise<Obj> {
  if (!/^[\w-]{10,80}$/.test(once)) fail('INVALID', '页面已失效，请刷新后重试。')
  const key = [c.org.id, c.user.id, '', name, once], digest = digestOf(input)
  if (!await c.tx.run('INSERT INTO idempotency(org_id,actor,client,operation,key,digest) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [...key, digest])) {
    const prior = await c.tx.one('SELECT digest, response FROM idempotency WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', key)
    return prior?.['digest'] === digest ? prior['response'] as Obj : fail('CONFLICT', '这一步刚才已经完成。请重新打开这一页查看。')
  }
  const out = await act()
  await c.tx.run('UPDATE idempotency SET response=$6 WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', [...key, JSON.stringify(out)])
  await stillMember(c)
  return out
}
/** The operation itself, after its preview was compared: `input` holds what the preview added to it. */
async function carryOut(c: Ctx, name: Step, input: Obj): Promise<Obj> {
  c.confirmed = !!op(name).confirm
  const out = JSON.parse(JSON.stringify(await op(name).handler(c, input))) as Obj
  await c.audit(name, null)
  return out
}

/**
 * A maintainer's own check and the approval that rests on it, in one transaction: the same two operations with their own checks, previews and lines in the
 * ledger. Refused for anything the page could have said beforehand, neither happens. What others objected may not show before one's own opinion, not even as a
 * refusal, because the opinion could then be changed. So if something of that kind stands in the way, the check is recorded as given and the approval waits;
 * the page says so next to the button.
 */
export async function checkAndApprove(env: Env, userId: string, orgId: string, given: { check: Obj; reason: string }, { seen, once }: { seen: string; once: string }): Promise<{ approved: boolean }> {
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

// ── What waits ──────────────────────────────────────────────────────────────────────────────

export interface Waiting extends Waits { place: Place; owner: boolean; closed: boolean; alone: boolean; empty: boolean }      // empty: nothing to use here yet, and nothing on its way that this person knows of
/** How many versions the page looks at closely that somebody could perhaps approve, before they ask for all. */
const LOOKED = 50
/** Everything that waits for this person, in each of their organizations or in one, by the rule that the notices count by. */
export const viewWaiting = (env: Env, userId: string, orgId?: string): Promise<{ stopped: boolean; orgs: Waiting[]; invitations: Awaited<ReturnType<typeof openInvites>> }> => person(env, userId, async (ctx) => {
  const orgs: Waiting[] = []
  for (const { owner, ...place } of await placesOf(ctx)) if (orgId === undefined || place.id === orgId) orgs.push(await insideOwn(ctx, place.id, true, async (c) => (await shut(c) ? { place, owner, closed: true, alone: false, empty: false, proposals: [], checks: [], approvals: [], later: 0, own: [] }
    : await waitingFor(c, orgId ? Infinity : LOOKED).then(async (w) => ({ place, owner, closed: false, ...w, alone: !await otherKeepers(c), empty: ![w.proposals, w.checks, w.approvals, w.own].some((x) => x.length) && await nothingUsable(c) })))))
  if (orgId !== undefined && !orgs.length) return notFound()
  return { stopped: await writesStopped(ctx.tx), orgs, invitations: await openInvites(ctx) }
})

// ── Inviting, and who may decide ────────────────────────────────────────────────────────────

export interface Invitation { id: string; recipient: string; email: string | null; permissions: Permission[]; expires: Date; text: { zh: string; en: string } }
export type InviteView = { choose: Place[] } | { place: Place; alone: boolean; more: boolean; members: { id: string; alias: string; permissions: Permission[] }[]; invitations: Invitation[] }
/** The organization of an owner's page. Without `orgId` the only one they own, or they choose. `refusal`: for its other members; `none`: for somebody who belongs nowhere. */
async function owned(ctx: Ctx, orgId: string | undefined, refusal: string, none: string): Promise<Place | { choose: Place[] }> {
  const all = await placesOf(ctx), own = all.filter((o) => o.owner).map(({ id, name }) => ({ id, name }))
  if (orgId === undefined) return own.length === 1 ? own[0]! : own.length ? { choose: own } : fail('FORBIDDEN', all.length ? refusal : none)
  return own.find((o) => o.id === orgId) ?? (all.some((o) => o.id === orgId) ? fail('FORBIDDEN', refusal) : notFound())
}
export const viewInvite = (env: Env, userId: string, orgId?: string): Promise<InviteView> => person(env, userId, async (ctx) => {
  const place = await owned(ctx, orgId, '只有组织的所有者可以邀请成员和调整权限。', '你还没有加入任何组织，所以还不能邀请别人。请先在你的智能体里连接 A2A.FUN，并在授权页面创建组织。')
  if ('choose' in place) return place
  return within(ctx, place.id, async (c) => {
    const list = await read(c, 'list_members', { limit: 100 }) as { members: { user_id: string; alias: string; permissions: Permission[] }[] }
    const invitations = await c.tx.rows(`SELECT invitation_id, org_name, inviter_alias, target_user, target_email, permissions, expires_at FROM invitations WHERE org_id=app_org() AND status='pending' AND expires_at>$1 ORDER BY expires_at, invitation_id LIMIT 100`, [c.now])
    return {
      place, alone: !await otherKeepers(c), more: 'next_cursor' in list, members: list.members.filter((m) => m.user_id !== userId).map((m) => ({ id: m.user_id, alias: m.alias, permissions: m.permissions })),
      invitations: invitations.map((i) => ({ id: i['invitation_id'], recipient: i['target_email'] ?? i['target_user'], email: i['target_email'], permissions: i['permissions'], expires: i['expires_at'],
        text: invitationText(c.env, { id: i['invitation_id'], inviter: i['inviter_alias'], org: i['org_name'], email: i['target_email'], expires: i['expires_at'] }) })),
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

/** `chosen`: who gets to read it once it is accepted, and who was asked to decide, where only some people may see it. */
export interface ProposalView { place: Place; proposal: Obj; digest: string; chosen: { readers: string[]; reviewer: string | null } | null; own: boolean; decides: boolean; alone: boolean; owner: boolean }
async function chosenFor(c: Ctx, p: Obj): Promise<ProposalView['chosen']> {
  if (p['audience'] !== 'restricted' || !p['content']) return null
  const ids = p['content']['reader_ids'] as string[], names = new Map((await c.tx.rows(`SELECT user_id, alias FROM memberships WHERE org_id=app_org() AND status='active'
    AND (user_id=ANY($1) OR user_id=(SELECT reviewer_id FROM submissions WHERE org_id=app_org() AND submission_id=$2))`, [ids, p['submission_id']])).map((m) => [m['user_id'] as string, m['alias'] as string]))
  return { readers: ids.map((id) => names.get(id)).filter((x) => x !== undefined), reviewer: [...names].find(([id]) => !ids.includes(id))?.[1] ?? null }
}
/** Its number is known to nobody outside, and only one's own organizations are looked through. */
export const viewProposal = (env: Env, userId: string, id: string): Promise<ProposalView> => person(env, userId, async (ctx) => {
  for (const { owner, ...place } of await placesOf(ctx)) {
    const found = await insideOwn(ctx, place.id, true, async (c) => {
      const at = await unless(['NOT_FOUND'], standingOf(c, id))
      if (!at) return undefined
      if (await shut(c)) return fail('UNAVAILABLE', OWNERS_ONLY)
      const proposal = await read(c, 'get_submission', { submission_id: id })
      return { place, owner, proposal, digest: digestOf(['resolve_submission', c.org.id, proposal]), chosen: await chosenFor(c, proposal), ...at, alone: !await otherKeepers(c) }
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
  const s = await c.tx.one(`SELECT content->'change' AS why FROM submissions WHERE org_id=app_org() AND asset_id=$1 AND result_revision=$2 AND status='accepted'`, [node.id, node.revision])
  return { base: b ? refOf(b) : null, diff: b ? differences(of(b), of(v)) : [], why: s?.['why'] ?? null }
}
/** `did`: this person recorded a check of it. `shown`: they read what others said before they gave an opinion of their own, so a check of theirs counts for reference only. `named`: they are ever told who wrote it. */
export type VersionView = { choose: Place[] } | { place: Place; version: Obj; own: boolean; did: boolean; shown: boolean; keeper: boolean; named: boolean; owner: boolean; alone: boolean; change: Change | null; check: Check | null; approval: Approval; both: (Ahead & { digest: string }) | null }
/**
 * One fixed version with everything this person may do about it. Numbers are per organization, so where several of theirs have this one, they choose.
 * `asked`: to approve without a check of their own. Until then nothing is worked out that would show what others said, because reading that is kept.
 */
export const viewVersion = (env: Env, userId: string, ref: string, orgId?: string, asked = false): Promise<VersionView> => person(env, userId, async (ctx) => {
  const at = parseRef(ref) ?? notFound(), node: Node = { type: 'asset', ...at }, all = await placesOf(ctx), found: (Place & { owner: boolean })[] = []
  for (const p of all) if ((orgId === undefined || p.id === orgId) && await insideOwn(ctx, p.id, true, (c) => unless(['NOT_FOUND'], assetVersion(c, at.id, at.revision, 'can_see')))) found.push(p)
  if (!found.length) return notFound()
  if (found.length > 1) return { choose: found.map(({ id, name }) => ({ id, name })) }
  const { owner, ...place } = found[0]!
  return within(ctx, place.id, async (c) => {
    const version = await read(c, 'get_version', { ref }), own = (await authorsOf(c.tx, [node])).has(userId), check = own ? null : await checkOf(c, node), keeper = await maintains(c, 'asset', node.id)
    const shown = !!check && await wasShown(c, await requiredNodes(c.tx, [node])), ahead = check && keeper && !shown ? await approvalAhead(c, node) : null
    const did = !!await c.tx.one(`SELECT 1 FROM reviews WHERE org_id=app_org() AND target_type='asset' AND target_id=$1 AND target_rev=$2 AND reviewer_id=$3 LIMIT 1`, [node.id, node.revision, userId])
    return { place, version, own, did, shown, keeper, named: isKeeper(c), owner, alone: !await otherKeepers(c), change: await changeOf(c, node, own), check, approval: own || ahead && !asked ? null : await approvalOf(c, ref), both: check && ahead ? { ...ahead, digest: bothDigest(c, version, check, ahead) } : null }
  })
})
