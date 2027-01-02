/** What makes a version of a proposal: after a person took it, or at once for a method that is used first (first-use.ts). */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail } from '#core/errors.ts'
import { formatRef, newId, parseRef } from '#core/util.ts'
import { restsOn, type Kind } from '#contracts/kinds.ts'
import { isKeeper, maintains, type Node } from '../access.ts'
import { addLink, ifVisible, lockGraph, visibleNode } from '../capabilities/graph.ts'
import { activeLicense, endedOn, holdMembers, OVER_BACK, refuseDocument } from './common.ts'
import { openConflictIssues } from './conflicts.ts'
import { contradicting } from './facts.ts'
import { passOn, readiness, versionDigest, type Content, type Held } from './share.ts'

const MOVED_ON = '提交后基线已更新，请退回并基于新版本重新提交。'
/** Said of a proposal that is a change of a version which another one has taken the place of since, or whose own last day has passed: nobody can take it in any more, it can only go back. Undefined: nothing of the kind. */
export async function movedOn(ctx: Ctx, submission: string): Promise<string | undefined> {
  const s = await ctx.tx.one(`SELECT s.kind, s.content->'details' AS details, s.base_revision>0 AND EXISTS (SELECT 1 FROM asset_versions v WHERE v.org_id=s.org_id AND v.asset_id=s.asset_id AND v.revision>s.base_revision AND v.status IN ('verified','retired')) AS moved FROM submissions s WHERE s.org_id=app_org() AND s.submission_id=$1 AND s.status='submitted'`, [submission])
  const on = s && endedOn(ctx, s['kind'], s['details']); return s?.['moved'] ? MOVED_ON : on && OVER_BACK(on)
}
export async function accept(ctx: Ctx, s: Row): Promise<{ revision: number; conflicts: { with: string; issue_ids: string[] }[]; skipped: string[] }> {
  const c = s['content'] as Content, kind = s['kind'] as Kind, id = s['asset_id'] as string
  const { problems, unverified } = await readiness(ctx, { kind, content: c })
  if (problems.length) return fail('NOT_READY', '内容还不完整，不能接受。请退回并说明需要补充什么。', { problems })
  const license = await activeLicense(ctx, s['license_id'])
  if (s['export_allowed'] && !license['can_export']) return fail('PRECONDITION', '许可已不允许导出，请退回重新确认。')
  await lockGraph(ctx)                                       // before the other locks, as in link_assets
  await ctx.tx.lock(`asset:${ctx.org.id}:${id}`)
  if (kind === 'knowledge') await ctx.tx.lock(`knowledge:${ctx.org.id}`)      // two contradicting facts must not miss each other
  const last = (await ctx.tx.one(`SELECT max(revision) AS revision, max(revision) FILTER (WHERE status IN ('verified','retired')) AS approved, EXISTS (SELECT 1 FROM asset_texts t WHERE t.org_id=$1 AND t.asset_id=$2) AS whole FROM asset_versions WHERE org_id=$1 AND asset_id=$2`, [ctx.org.id, id]))!
  if (last['whole']) refuseDocument(ctx, { details: { document: true } })      // handed in while the service before this one ran, which knows nothing of them
  if (!last['revision'] !== (s['base_revision'] === 0) || (last['approved'] ?? 0) > s['base_revision']) return fail('BASELINE_CONFLICT', MOVED_ON)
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
  if (kind !== 'knowledge' || c.details['document']) return { revision, conflicts: [], skipped }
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
