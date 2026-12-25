/** The review box: only the submitter and its reviewers see a proposal, and only acceptance makes a version. */
import { defineOp, type Ctx, type Op } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail, notFound } from '#core/errors.ts'
import { formatRef, newId, parseRef } from '#core/util.ts'
import { restsOn, type Kind } from '#contracts/kinds.ts'
import { authorHidden, isKeeper, maintains, type Node } from '../access.ts'
import { addLink, ifVisible, lockGraph, visibleNode } from '../capabilities/graph.ts'
import { refuseUnsafe } from './checks.ts'
import { activeLicense, bodyFor, holdMembers, input, latestVisible, readCursor, refOf, text, writeCursor, type Obj } from './common.ts'
import { contradicting, openConflictIssues } from './conflicts.ts'
import { differences } from './find.ts'
import { FREE_CHOICE, KIND, OWN_WORK, affectedFailures, passOn, readiness, versionDigest, type Content, type Held } from './share.ts'

/** The designated reviewer still has the membership they were named under. Someone who left and came back does not. */
const REVIEWER = `EXISTS (SELECT 1 FROM memberships r WHERE r.org_id=s.org_id AND r.user_id=s.reviewer_id AND r.status='active' AND r.joined_at=(s.member_since->>r.user_id)::timestamptz)`
/** The caller's own access to the revision a proposal builds on. */
const BASE = (right: 'can_see' | 'can_review') => `(s.asset_id,s.base_revision) IN (SELECT asset_id, revision FROM asset_access($1,$3,$4) WHERE ${right})`
/**
 * Submitter; the designated reviewer, who must still be allowed to review somebody else's restricted
 * revision it rests on; and maintainers. A restricted proposal, and one that would open a restricted
 * revision to everyone though its submitter may no longer decide that, shows only to the maintainer
 * of that asset, and, when no reviewer is left, to the others unless it rests on somebody else's
 * restricted revision that they cannot see. Restricted ones never show in untrusted sessions.
 */
const VISIBLE = `s.org_id=app_org() AND ($3 OR s.audience='org') AND (s.submitter_id=$1 OR (s.reviewer_id=$1 AND ${REVIEWER} AND (${FREE_CHOICE} OR ${BASE('can_review')})) OR ($2 AND ((s.audience<>'restricted' AND ${FREE_CHOICE})
  OR EXISTS (SELECT 1 FROM assets a WHERE a.org_id=s.org_id AND a.asset_id=s.asset_id AND a.maintainer_id=$1 AND s.base_revision>0)
  OR (NOT ${REVIEWER} AND (${OWN_WORK} OR ${BASE('can_see')})))))`
export const who = (ctx: Ctx): unknown[] => [ctx.user.id, isKeeper(ctx), ctx.org.trusted, ctx.now]
/** Accepted as a version that the caller still has to judge, or not yet one: its author stays unnamed here too. */
const BLIND = `(s.status IN ('submitted','returned') AND s.submitter_id<>$1 OR EXISTS (SELECT 1 FROM asset_access($1,$3,$4) a JOIN asset_versions v ON v.org_id=s.org_id AND v.asset_id=a.asset_id AND v.revision=a.revision WHERE a.asset_id=s.asset_id AND a.revision=s.result_revision AND ${authorHidden('$1')})) AS blind`
async function load(ctx: Ctx, id: string, lock = false): Promise<Row> {
  return (await ctx.tx.one(`SELECT s.*, m.alias AS submitter, ${BLIND}, s.reviewer_id=$1 AND ${REVIEWER} AS designated FROM submissions s JOIN memberships m ON m.org_id=s.org_id AND m.user_id=s.submitter_id WHERE ${VISIBLE} AND s.submission_id=$5 ${lock ? 'FOR UPDATE OF s' : ''}`, [...who(ctx), id])) ?? notFound()
}
const head = (s: Row) => ({
  submission_id: s['submission_id'], purpose: s['purpose'], kind: s['kind'], title: s['content']?.title ?? null, asset_id: s['asset_id'], base_revision: s['base_revision'], submitter: s['blind'] ? null : s['submitter'], audience: s['audience'],
  status: s['status'], version: s['version'], flags: s['flags'], submitted_at: s['submitted_at'], result_ref: s['result_revision'] ? formatRef(s['asset_id'], s['result_revision']) : null,
})

const STATUS = ['submitted', 'accepted', 'returned', 'rejected', 'withdrawn']
/** A submitted proposal of somebody else that this person is expected to decide: named as its reviewer, maintaining its asset, or a new one that names nobody. Takes who(ctx) as $1-$4. */
export const WAITING = `${VISIBLE} AND s.status='submitted' AND s.submitter_id<>$1 AND ((s.reviewer_id=$1 AND ${REVIEWER}) OR EXISTS (SELECT 1 FROM assets a WHERE a.org_id=s.org_id AND a.asset_id=s.asset_id AND a.maintainer_id=$1 AND s.base_revision>0) OR ($2 AND s.base_revision=0 AND NOT ${REVIEWER}))`
const list = defineOp<{ status?: string; waiting_for_me?: boolean; cursor?: string; limit?: number }, unknown>({
  name: 'list_submissions', title: '查看提案', scope: 'org', write: false,
  description: 'Use to see proposals the person submitted or may review. Returns headings and status only; get_submission has the content. With waiting_for_me only those that wait for this person to decide: they are the named reviewer, maintain the asset, or may take a new one that names no reviewer. A proposal is not an organization version and must not be used or recommended.',
  input: input({ status: { enum: STATUS }, waiting_for_me: { type: 'boolean' }, cursor: text(2000), limit: { type: 'integer', minimum: 1, maximum: 50 } }),
  handler: async (ctx, { cursor, limit = 20, ...query }) => {
    const at = readCursor(ctx, ['submissions', query], cursor, 2)
    const rows = await ctx.tx.rows(`SELECT s.*, m.alias AS submitter, ${BLIND}, s.submitted_at::text AS at_text FROM submissions s JOIN memberships m ON m.org_id=s.org_id AND m.user_id=s.submitter_id
      WHERE ${query.waiting_for_me ? WAITING : VISIBLE} AND ($5::text IS NULL OR s.status=$5) AND ($6::timestamptz IS NULL OR (s.submitted_at,s.submission_id)<($6,$7)) ORDER BY s.submitted_at DESC, s.submission_id DESC LIMIT $8`, [...who(ctx), query.status ?? null, ...(at ?? [null, null]), limit + 1])
    const page = rows.slice(0, limit), last = page.at(-1)
    return { items: page.map(head), ...(rows.length > limit && last ? { next_cursor: writeCursor(ctx, ['submissions', query], [last['at_text'], last['submission_id']]) } : {}) }
  },
})

const get = defineOp<{ submission_id: string }, unknown>({
  name: 'get_submission', title: '查看一条提案', scope: 'org', write: false,
  description: 'Use before reviewing or following up one proposal. Returns its content, the difference from its base, what is still missing, and flags a person must check by hand (origin_unknown: may come from another organization; unverified: cannot be reproduced yet). Content of rejected and withdrawn proposals has been erased.',
  input: input({ submission_id: text(80) }, ['submission_id']),
  handler: async (ctx, { submission_id }) => {
    const s = await load(ctx, submission_id), c = s['content'] as Content | null
    const more: Obj = {}
    if (c?.payload) {
      const base = s['base_revision'] ? await latestVisible(ctx, s['asset_id']) : undefined
      more['diff'] = differences(base ? { title: base['title'], ...bodyFor(ctx, base), applicability: base['applicability'] } : null, { title: c.title, payload: c.payload, details: c.details, applicability: c.applicability })
      more['compared_with'] = base ? refOf(base) : null
      more['not_ready'] = (await readiness(ctx, { kind: s['kind'], content: c })).problems
      if (s['base_revision']) more['missing_regression_refs'] = (await affectedFailures(ctx, formatRef(s['asset_id'], s['base_revision']))).filter((r) => !s['regression_refs'].includes(r))
      if (s['kind'] === 'knowledge') more['contradicts'] = await contradicting(ctx, { asset_id: s['asset_id'], ...c })
    }
    return { ...head(s), content: c, license_id: s['license_id'], export_allowed: s['export_allowed'], digest: s['digest'], source_ref: s['source_ref'], regression_refs: s['regression_refs'], rollback_ref: s['rollback_ref'], reason: s['reason'], corrected_kind: s['corrected_kind'], ...more }
  },
})

const withdraw = defineOp<{ submission_id: string; expected_version?: number; reason?: 'shared_by_mistake' }, unknown>({
  name: 'withdraw_submission', title: '撤回提案', scope: 'org', write: true, allowWhenPaused: true,
  description: 'Use when the submitter no longer wants an unaccepted proposal reviewed. Erases its content. Set reason to shared_by_mistake only when the person says that they never meant to share it: it is counted, without a name, in correction_summary. A version that was already accepted stays with the organization and is not affected.',
  input: input({ submission_id: text(80), expected_version: { type: 'integer', minimum: 1 }, reason: { enum: ['shared_by_mistake'] } }, ['submission_id']),
  handler: async (ctx, i) => {
    const s = await load(ctx, i.submission_id, true)
    if (s['submitter_id'] !== ctx.user.id) return fail('FORBIDDEN', '只有提交人可以撤回。')
    if (s['status'] === 'withdrawn') return { submission_id: i.submission_id, status: 'withdrawn' }
    if (i.expected_version !== undefined && i.expected_version !== s['version']) return fail('CONFLICT', '提案已有变化，请重新查看。')
    if (!['submitted', 'returned'].includes(s['status'])) return fail('CONFLICT', '提案已经处理完，不能撤回。')
    await ctx.tx.run(`UPDATE submissions SET status='withdrawn', content=NULL, version=version+1, resolved_at=$3, resolved_by=$4, withdraw_reason=$5 WHERE org_id=$1 AND submission_id=$2`, [ctx.org.id, i.submission_id, ctx.now, ctx.user.id, i.reason ?? null])
    await ctx.audit('submission.withdrawn', `submission:${i.submission_id}`)
    return { submission_id: i.submission_id, status: 'withdrawn' }
  },
})

/** Whether this person may accept or return a proposal, as load() gives it. */
const decides = async (ctx: Ctx, s: Row): Promise<boolean> => (s['base_revision'] > 0 ? await maintains(ctx, 'asset', s['asset_id']) : isKeeper(ctx)) || s['designated'] && s['submitter_id'] !== ctx.user.id
/** For the page about one proposal: whether it is the caller's own, and whether they may decide it. */
export async function standingOf(ctx: Ctx, id: string): Promise<{ own: boolean; decides: boolean }> {
  const s = await load(ctx, id)
  return { own: s['submitter_id'] === ctx.user.id, decides: await decides(ctx, s) }
}
interface Resolve { submission_id: string; expected_version: number; decision: 'accept' | 'return' | 'reject'; reason: string; reason_code?: string; corrected_kind?: Kind }
const resolve = defineOp<Resolve, unknown>({
  name: 'resolve_submission', title: '处理提案', scope: 'org', sensitive: true, page: (i) => (/^[\w-]{1,80}$/.test(String(i['submission_id'] ?? '')) ? `proposal/${i['submission_id']}` : ''), write: true,
  description: 'Use when a maintainer or the designated reviewer has read a proposal with get_submission and decided. A change to an existing asset is for its maintainer, an owner or the designated reviewer; any maintainer may take a new one and becomes its maintainer. accept creates exactly one candidate version, which still needs an independent human review before it can be recommended; return sends it back with a reason; reject erases its content. Returning or rejecting a suggested change also needs reason_code, which feeds correction_summary: wrong only when the suggestion itself was mistaken. Content, audience and license cannot be changed here. If the kind is wrong, give corrected_kind: the proposal goes back and the submitter must preview and confirm again.',
  input: input({ submission_id: text(80), expected_version: { type: 'integer', minimum: 1 }, decision: { enum: ['accept', 'return', 'reject'] }, reason: text(1000), reason_code: { enum: ['wrong', 'incomplete', 'duplicate', 'out_of_scope', 'other'] }, corrected_kind: KIND }, ['submission_id', 'expected_version', 'decision', 'reason']),
  handler: async (ctx, i) => {
    refuseUnsafe(ctx, { reason: i.reason })
    const s = await load(ctx, i.submission_id, true)
    if (!await decides(ctx, s)) return fail('FORBIDDEN', '只有这项资产的维护人或指定审核人可以处理。')
    if (i.corrected_kind === s['kind']) return fail('INVALID', '更正后的类型与原类型相同。')
    if (i.corrected_kind && i.decision === 'reject') return fail('INVALID', '更正类型时请退回，不要拒绝。')
    const decision = i.corrected_kind ? 'return' : i.decision, status = { accept: 'accepted', return: 'returned', reject: 'rejected' }[decision]
    if (s['status'] !== 'submitted') {
      if (s['status'] === status && s['resolved_by'] === ctx.user.id && s['version'] === i.expected_version + 1) return outcome(s, [])   // the same decision, sent again
      return fail('CONFLICT', '提案已经处理过，请重新查看。')
    }
    if (s['version'] !== i.expected_version) return fail('CONFLICT', '提案已有变化，请重新查看。')
    if (decision === 'accept' && i.reason_code) return fail('INVALID', '接纳时不需要退回原因。')
    if (decision !== 'accept' && s['purpose'] === 'change' && !i.reason_code) return fail('INVALID', '退回或拒绝修改建议时，请用 reason_code 选明原因。')
    const accepted = decision === 'accept' ? await accept(ctx, s) : null
    // After acceptance the version holds the body; only the counterexample behind a change is kept here.
    const kept = decision === 'return' ? s['content'] : accepted && s['content'].change ? { title: s['content'].title, change: s['content'].change } : null
    const done = await ctx.tx.one(`UPDATE submissions SET status=$3, reason=$4, corrected_kind=$5, content=$6, result_revision=$7, version=version+1, resolved_at=$8, resolved_by=$9, reason_code=$10 WHERE org_id=$1 AND submission_id=$2 RETURNING *`,
      [ctx.org.id, i.submission_id, status, i.reason, i.corrected_kind ?? null, kept && JSON.stringify(kept), accepted?.revision ?? null, ctx.now, ctx.user.id, i.reason_code ?? null])
    await ctx.audit(`submission.${status}`, accepted ? formatRef(s['asset_id'], accepted.revision) : `submission:${i.submission_id}`, { submission: i.submission_id })
    return { ...outcome(done!, accepted?.conflicts ?? []), ...(accepted?.skipped.length ? { skipped_readers: accepted.skipped, readers_notice: '这些读者已离开组织或无权查看原版本，没有授予访问。' } : {}) }
  },
})
const outcome = (s: Row, conflicts: unknown[]) => ({
  submission_id: s['submission_id'], status: s['status'], version: s['version'], corrected_kind: s['corrected_kind'],
  ...(s['result_revision'] ? { ref: formatRef(s['asset_id'], s['result_revision']), version_status: 'candidate', conflicts, notice: '已成为候选版本，通过独立真人复验后才能推荐。' } : {}),
  ...(s['corrected_kind'] ? { notice: '类型已更正，原提案无效。请提交人重新预览并确认。' } : {}),
})

async function accept(ctx: Ctx, s: Row): Promise<{ revision: number; conflicts: { with: string; issue_ids: string[] }[]; skipped: string[] }> {
  const c = s['content'] as Content, kind = s['kind'] as Kind, id = s['asset_id'] as string
  const { problems, unverified } = await readiness(ctx, { kind, content: c })
  if (problems.length) return fail('NOT_READY', '内容还不完整，不能接纳。请退回并说明需要补充什么。', { problems })
  const license = await activeLicense(ctx, s['license_id'])
  if (s['export_allowed'] && !license['can_export']) return fail('PRECONDITION', '许可已不允许导出，请退回重新确认。')
  await lockGraph(ctx)                                       // before the other locks, as in link_assets
  await ctx.tx.lock(`asset:${ctx.org.id}:${id}`)
  if (kind === 'knowledge') await ctx.tx.lock(`knowledge:${ctx.org.id}`)      // two contradicting facts must not miss each other
  const last = (await ctx.tx.one(`SELECT max(revision) AS revision, max(revision) FILTER (WHERE status IN ('verified','retired')) AS approved FROM asset_versions WHERE org_id=$1 AND asset_id=$2`, [ctx.org.id, id]))!
  if (!last['revision'] !== (s['base_revision'] === 0) || (last['approved'] ?? 0) > s['base_revision']) return fail('BASELINE_CONFLICT', '提交后基线已更新，请退回并基于新版本重新提交。')
  // Opening a restricted revision to everyone needs somebody who may decide that now, not only when it was proposed.
  if (s['audience'] !== 'restricted' && s['base_revision'] > 0 && !await maintains(ctx, 'asset', id) && s['audience'] !== (await ctx.tx.one('SELECT scope FROM asset_versions WHERE org_id=$1 AND asset_id=$2 AND revision=$3', [ctx.org.id, id, s['base_revision']]))?.['scope'] && await passOn(ctx, s['submitter_id'], id, s['base_revision'], [])) return fail('FORBIDDEN', '提交人已无权扩大原版本的可见范围，请由这项资产的维护人处理。')
  const revision: number = (last['revision'] ?? 0) + 1, access = s['audience'] === 'restricted' ? await audience(ctx, s, c.reader_ids) : { people: await judge(ctx, s), skipped: [] }
  if (revision === 1) await ctx.tx.run('INSERT INTO assets(org_id,asset_id,kind,maintainer_id,created_at) VALUES ($1,$2,$3,$4,$5)', [ctx.org.id, id, kind, isKeeper(ctx) ? ctx.user.id : s['submitter_id'], ctx.now])
  await ctx.tx.run(
    `INSERT INTO asset_versions(org_id,asset_id,revision,kind,title,author_id,author_alias,scope,rights,license_id,export_allowed,payload,digest,applicability,provenance,status,submission_id,base_revision,created_at,revalidate_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'candidate',$16,$17,$18,$19)`,
    [ctx.org.id, id, revision, kind, c.title, s['submitter_id'], s['submitter'], s['audience'], license['label'], s['license_id'], s['export_allowed'], JSON.stringify(c.payload), versionDigest(kind, c), JSON.stringify(c.applicability),
      unverified ? 'unverified' : 'recorded', s['submission_id'], s['base_revision'] || null, ctx.now, kind === 'decision' ? c.details['review_trigger']?.at ?? null : null])
  await ctx.tx.run('INSERT INTO asset_details(org_id,asset_id,revision,details) VALUES ($1,$2,$3,$4)', [ctx.org.id, id, revision, JSON.stringify(c.details)])
  // What this content names as its basis becomes a link, so that a new version of that basis marks this one for another look.
  for (const ref of new Set([...(parseRef(s['source_ref'] ?? '') ? [s['source_ref'] as string] : []), ...restsOn(kind, c.payload, c.details)])) {
    const named = parseRef(ref)!, src: Node = { type: 'asset', id, revision }
    if (named.id === id) continue
    for (const type of ['asset', 'capability'] as const) {
      const dst: Node = { type, ...named }
      if (!await ifVisible(visibleNode(ctx, dst))) continue
      await addLink(ctx, { src, dst, relation: 'derived_from', requirement: 'evidence', basis: '内容里写明的依据' })
      break
    }
  }
  for (const [user, { read, review }] of access.people) for (const [actions, until] of review === undefined ? [[['read'], read]] : +read! === +review! ? [[['read', 'review'], read]] : [[['read'], read], [['review'], review]])
    await ctx.tx.run(`INSERT INTO grants(org_id,grant_id,asset_id,revision,user_id,actions,purpose,valid_until,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,'submission',$7,$8,$9)`, [ctx.org.id, newId('grant'), id, revision, user, actions, until, ctx.user.id, ctx.now])
  const skipped = access.skipped
  if (kind !== 'knowledge') return { revision, conflicts: [], skipped }
  const fact = { asset_id: id, payload: c.payload, details: c.details, applicability: c.applicability }, visible = await contradicting(ctx, fact)
  // Opening a contradiction stops the other side for everyone who relies on it, so a member's word alone does not do that to an approved version.
  if (!isKeeper(ctx) && visible.length && await ctx.tx.one(`SELECT 1 FROM asset_versions WHERE org_id=$1 AND status='verified' AND asset_id||'@'||revision=ANY($2) LIMIT 1`, [ctx.org.id, visible])) return fail('FORBIDDEN', '内容与已批准的依据矛盾，需要由维护人决定。请退回，并请提交人改由维护人审核。')
  const opened = await openConflictIssues(ctx, formatRef(id, revision), await contradicting(ctx, fact, true))
  return { revision, conflicts: opened.filter((o) => visible.includes(o.with)), skipped }     // a reviewer who is not a keeper may not see every candidate
}

/** A version for everyone is open only to keepers until it is approved, so the reviewer the submitter named needs access of their own. Keepers have it already. */
async function judge(ctx: Ctx, s: Row): Promise<Map<string, Held>> {
  const [r] = s['reviewer_id'] && s['reviewer_id'] !== s['submitter_id'] ? await holdMembers(ctx, [s['reviewer_id']], s['member_since']) : []
  return new Map(r?.['stayed'] && r['permissions'].every((p: string) => p === 'member') ? [[r['user_id'], { read: null, review: null }]] : [])
}

/**
 * Who gets the accepted restricted version: the readers the submitter confirmed, minus anyone who
 * left (coming back does not count) or may no longer see the asset it builds on; and whoever reviews or maintains it.
 */
async function audience(ctx: Ctx, s: Row, readerIds: string[]): Promise<{ people: Map<string, Held>; skipped: string[] }> {
  const maintainer = (await ctx.tx.one('SELECT maintainer_id FROM assets WHERE org_id=$1 AND asset_id=$2', [ctx.org.id, s['asset_id']]))?.['maintainer_id'] as string | undefined
  const everyone = [...new Set([...readerIds, s['reviewer_id'], maintainer, ctx.user.id].filter((x): x is string => !!x))]
  const here = new Map((await holdMembers(ctx, everyone, s['member_since'])).map((m) => [m['user_id'] as string, m]))
  const held = s['base_revision'] > 0 ? await passOn(ctx, s['submitter_id'], s['asset_id'], s['base_revision'], everyone) : null
  if (held && held.get(ctx.user.id)?.review === undefined) return fail('FORBIDDEN', '你已没有原版本的审核权限，请由它的维护人处理。')
  const stayed = (id: string): boolean => here.get(id)?.['stayed'] === true
  const readers = readerIds.filter((r) => stayed(r) && (!held || held.get(r)?.read !== undefined))
  if (!readers.length) return fail('NOT_READY', '指定的读者都已离开组织或无权查看原版本。请退回，由提交人重新选择读者。')
  const people = new Map<string, Held>(readers.map((r) => [r, { read: held ? held.get(r)!.read : null, review: undefined }]))
  const review = (id: string) => people.set(id, held?.get(id) ?? { read: null, review: null })
  if (s['reviewer_id'] && stayed(s['reviewer_id']) && (!held || held.get(s['reviewer_id'])?.review !== undefined)) review(s['reviewer_id'])
  if (maintainer && here.get(maintainer)?.['permissions'].some((p: string) => p !== 'member')) review(maintainer)
  review(ctx.user.id)
  return { people, skipped: readerIds.filter((r) => !readers.includes(r)) }
}
export const submissionOps: Op[] = [list, get, withdraw, resolve]
