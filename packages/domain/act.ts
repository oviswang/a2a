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
import { digestOf, formatRef, parseRef, sameName, tail } from '#core/util.ts'
import { insideOwn, invitationText, otherKeepers, ownOrgs, shut } from '#ops/identity.ts'
import { accessParams, assetVersion, maintains, type Node } from './access.ts'
import { asPerson, NO_CONNECTION } from './connect.ts'
import { getOp } from './registry.ts'
import { standingOf, WAITING, who } from './assets/submissions.ts'
import { previewApproval } from './capabilities/approve.ts'
import { authorsOf, nodeRef, requiredNodes, unjudged } from './capabilities/graph.ts'
import { requireRubric, toTest } from './capabilities/reviews.ts'

type Obj = Record<string, any>
export interface Place { id: string; name: string }
export const CHANGED = '内容刚刚有变化，还没有执行。请重新核对。'
export const OWN_WORK = '这是你自己提交的内容，要由另一位维护人批准。'
/** The operations that have a page here. */
export type Step = 'invite_member' | 'revoke_invite' | 'set_member_permissions' | 'resolve_submission' | 'record_review' | 'approve_version'
const MANY = 50, SOME = 20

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
  const { preview } = (await op(name).confirm!(c, input))!
  if (name !== 'approve_version') return { preview, digest: digestOf([name, c.org.id, input, preview]) }
  const { 理由: _, ...rest } = preview                       // their own reason is typed on the page that shows the rest
  return { preview: rest, digest: digestOf([name, c.org.id, input['ref'], input['basis'], rest]) }
}

/** What `name` would do with this input, for a page that asks before it is done. */
export const previewStep = (env: Env, userId: string, orgId: string, name: Step, input: Obj): Promise<{ preview: Obj; digest: string }> => person(env, userId, (ctx) => within(ctx, orgId, async (c) => {
  await allowed(c, name, input)
  return (await shownFor(c, name, structuredClone(input))) ?? notFound()
}))
async function allowed(c: Ctx, name: Step, input: Obj): Promise<void> {
  const o = op(name)
  await admit(c.env, c.tx, o, c.org, (await c.tx.one('SELECT access_paused, writes_paused FROM orgs WHERE id=$1', [c.org.id])) as { access_paused: boolean; writes_paused: boolean }, input)
  if (!goesOn(o)) await refuseWhenStopped(c.tx)
  const problems = validate(o.input, input)
  if (problems.length) fail('INVALID', '有一项没有填写，或格式不对。请检查后再试。', { problems })
}

/**
 * One step, in one transaction, with the same checks in the same order as execute(). `seen` is the digest of what the page showed. `once` is new for
 * every form that was drawn: a second tap gets the answer of the first.
 */
export async function takeStep(env: Env, userId: string, orgId: string, name: Step, given: Obj, { seen, once }: { seen: string; once: string }): Promise<Obj> {
  let requestId = ''
  try {
    return await person(env, userId, (ctx) => { requestId = ctx.requestId; return within(ctx, orgId, async (c) => {
      const input = structuredClone(given)
      await allowed(c, name, input)
      if (!/^[\w-]{10,80}$/.test(once)) fail('INVALID', '页面已失效，请刷新后重试。')
      // As in execute(): a second copy waits here until the first is done, then reads its answer. No client can use the key, for a page has none.
      const key = [c.org.id, userId, '', name, once], digest = digestOf(input)
      if (!await c.tx.run('INSERT INTO idempotency(org_id,actor,client,operation,key,digest) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [...key, digest])) {
        const prior = await c.tx.one('SELECT digest, response FROM idempotency WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', key)
        return prior?.['digest'] === digest ? prior['response'] as Obj : fail('CONFLICT', '这一步刚才已经完成。请重新打开这一页查看。')
      }
      const shown = await shownFor(c, name, input)
      if (shown && shown.digest !== seen) fail('CONFLICT', CHANGED)
      c.confirmed = !!op(name).confirm
      const out = JSON.parse(JSON.stringify(await op(name).handler(c, input))) as Obj
      await c.audit(name, null)
      await c.tx.run('UPDATE idempotency SET response=$6 WHERE org_id=$1 AND actor=$2 AND client=$3 AND operation=$4 AND key=$5', [...key, JSON.stringify(out)])
      await stillMember(c)
      return out
    }) })
  } catch (e) {
    const err = e instanceof AppError ? e : fromDatabase(e)
    env.log('op.failed', { op: name, code: err?.code ?? 'INTERNAL', request_id: requestId, ...(err && REFUSALS.has(err.code) ? { connection_id: null, org_id: orgId } : {}) })
    throw err ?? e
  }
}

// ── What waits ──────────────────────────────────────────────────────────────────────────────

export interface Waiting { place: Place; owner: boolean; closed: boolean; alone: boolean
  proposals: { id: string; title: string; kind: string; change: boolean }[]; checks: Item[]; approvals: Item[]; own: { title: string; id?: string; ref?: string }[] }
interface Item { ref: string; title: string; kind: string }
/** Everything that waits for this person, in each of their organizations. What waits for their own check is listed whether or not others have checked it. */
export const viewWaiting = (env: Env, userId: string): Promise<{ stopped: boolean; orgs: Waiting[] }> => person(env, userId, async (ctx) => {
  const orgs: Waiting[] = []
  for (const { owner, ...place } of await placesOf(ctx)) orgs.push(await insideOwn(ctx, place.id, true, async (c) => {
    const found: Waiting = { place, owner, closed: await shut(c), alone: false, proposals: [], checks: [], approvals: [], own: [] }
    if (found.closed) return found
    found.proposals = (await c.tx.rows(`SELECT s.submission_id, s.content->>'title' AS title, s.kind, s.purpose FROM submissions s WHERE ${WAITING} ORDER BY s.submitted_at, s.submission_id LIMIT ${MANY}`, who(c)))
      .map((s) => ({ id: s['submission_id'], title: s['title'] ?? '', kind: s['kind'], change: s['purpose'] === 'change' }))
    const versions = await c.tx.rows(`SELECT v.asset_id, v.revision, v.title, v.kind FROM asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision
      WHERE v.status='candidate' AND a.can_read ORDER BY v.created_at, v.asset_id, v.revision LIMIT ${MANY}`, accessParams(c))
    for (const v of versions) {
      const node: Node = { type: 'asset', id: v['asset_id'], revision: v['revision'] }, item: Item = { ref: formatRef(node.id, node.revision), title: v['title'], kind: v['kind'] }
      if ((await authorsOf(c.tx, [node])).has(userId)) found.own.push({ title: item.title, ref: item.ref })
      else if ((await unjudged(c, [node])).size) found.checks.push(item)
      else if (await maintains(c, 'asset', node.id) && await approvalOf(c, item.ref).then((a) => a && 'digest' in a)) found.approvals.push(item)
    }
    found.own.unshift(...(await c.tx.rows(`SELECT submission_id, content->>'title' AS title FROM submissions WHERE org_id=app_org() AND submitter_id=$1 AND status='submitted' ORDER BY submitted_at, submission_id LIMIT ${MANY}`, [userId])).map((s) => ({ title: s['title'] ?? '', id: s['submission_id'] })))
    found.alone = !await otherKeepers(c)
    return found
  }))
  return { stopped: await writesStopped(ctx.tx), orgs }
})

// ── Inviting, and who may decide ────────────────────────────────────────────────────────────

export interface Invitation { id: string; recipient: string; email: string | null; permissions: Permission[]; expires: Date; text: { zh: string; en: string } }
export type InviteView = { choose: Place[] } | { place: Place; alone: boolean; more: boolean; members: { id: string; alias: string; permissions: Permission[] }[]; invitations: Invitation[] }
/** For owners. Without `orgId` it opens the only organization they own, or lets them choose. */
export const viewInvite = (env: Env, userId: string, orgId?: string): Promise<InviteView> => person(env, userId, async (ctx) => {
  const own = (await placesOf(ctx)).filter((o) => o.owner).map(({ id, name }) => ({ id, name })), place = orgId === undefined ? own.length === 1 ? own[0] : undefined : own.find((o) => o.id === orgId)
  if (!place) return orgId === undefined ? own.length ? { choose: own } : fail('FORBIDDEN', '只有组织的所有者可以邀请成员和调整权限。') : (await ctx.tx.one(`SELECT 1 FROM memberships WHERE org_id=$1 AND user_id=$2 AND status='active'`, [orgId, userId])) ? fail('FORBIDDEN', '只有组织的所有者可以邀请成员和调整权限。') : notFound()
  return within(ctx, place.id, async (c) => {
    const list = await read(c, 'list_members', { limit: 100 }) as { members: { user_id: string; alias: string; permissions: Permission[] }[] }
    const invitations = await c.tx.rows(`SELECT invitation_id, org_name, inviter_alias, target_user, target_email, permissions, expires_at FROM invitations WHERE org_id=app_org() AND status='pending' AND expires_at>$1 ORDER BY expires_at, invitation_id LIMIT 100`, [c.now])
    return {
      place, alone: !await otherKeepers(c), more: 'next_cursor' in list, members: list.members.filter((m) => m.user_id !== userId).map((m) => ({ id: m.user_id, alias: m.alias, permissions: m.permissions })),
      invitations: invitations.map((i) => ({ id: i['invitation_id'], recipient: i['target_email'] ?? i['target_user'], email: i['target_email'], permissions: i['permissions'], expires: i['expires_at'],
        text: invitationText({ inviter: i['inviter_alias'], org: i['org_name'], email: i['target_email'], expires: i['expires_at'] }) })),
    }
  })
})

// ── One proposal ────────────────────────────────────────────────────────────────────────────

export interface ProposalView { place: Place; proposal: Obj; digest: string; own: boolean; decides: boolean; alone: boolean; owner: boolean }
/** Its number is known to nobody outside, and only one's own organizations are looked through. */
export const viewProposal = (env: Env, userId: string, id: string): Promise<ProposalView> => person(env, userId, async (ctx) => {
  for (const { owner, ...place } of await placesOf(ctx)) {
    const found = await insideOwn(ctx, place.id, true, async (c) => {
      const at = await unless(['NOT_FOUND'], standingOf(c, id))
      if (!at) return undefined
      if (await shut(c)) return fail('UNAVAILABLE', OWNERS_ONLY)
      const proposal = await read(c, 'get_submission', { submission_id: id })
      return { place, owner, proposal, digest: digestOf(['resolve_submission', c.org.id, proposal]), ...at, alone: !await otherKeepers(c) }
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
/** Checking, for someone who still has to. `open`: cases that must pass and that they have not run, by sample. `known`: failures it has to be shown to handle. */
export interface Check { rubrics: { ref: string; title: string; content: Obj }[]; known: { ref: string; title: string }[]; open: { sample: string; ids: string[] }[] }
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
  for (const ref of await toTest(c, await requiredNodes(c.tx, [node]))) { const at = parseRef(ref)!, v: Row | undefined = await unless(['NOT_FOUND'], assetVersion(c, at.id, at.revision, 'can_see')); known.push({ ref, title: v?.['title'] ?? ref }) }
  if (left.length) for (const o of await c.tx.rows('SELECT sample, id FROM open_cases($1,$2,$3,$4)', [c.user.id, node.type, node.id, node.revision])) open.set(o['sample'], [...open.get(o['sample']) ?? [], o['id']])
  return { rubrics, known, open: [...open].map(([sample, ids]) => ({ sample, ids })) }
}
export type VersionView = { choose: Place[] } | { place: Place; version: Obj; own: boolean; keeper: boolean; owner: boolean; alone: boolean; check: Check | null; approval: Approval }
/** One fixed version with everything this person may do about it. Numbers are per organization, so where several of theirs have this one, they choose. */
export const viewVersion = (env: Env, userId: string, ref: string, orgId?: string): Promise<VersionView> => person(env, userId, async (ctx) => {
  const at = parseRef(ref) ?? notFound(), node: Node = { type: 'asset', ...at }, all = await placesOf(ctx), found: (Place & { owner: boolean })[] = []
  for (const p of all) if ((orgId === undefined || p.id === orgId) && await insideOwn(ctx, p.id, true, (c) => unless(['NOT_FOUND'], assetVersion(c, at.id, at.revision, 'can_see')))) found.push(p)
  if (!found.length) return notFound()
  if (found.length > 1) return { choose: found.map(({ id, name }) => ({ id, name })) }
  const { owner, ...place } = found[0]!
  return within(ctx, place.id, async (c) => {
    const version = await read(c, 'get_version', { ref }), own = (await authorsOf(c.tx, [node])).has(userId), check = own ? null : await checkOf(c, node), keeper = await maintains(c, 'asset', node.id)
    return { place, version, own, keeper, owner, alone: !await otherKeepers(c), check, approval: own ? null : await approvalOf(c, ref) }
  })
})
