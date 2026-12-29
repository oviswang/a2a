/** What should be looked at again. Nothing here changes it: a revised decision is a new version, and a new date needs a new review. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { STANDARD } from './standard.ts'
import { formatRef } from '#core/util.ts'
import { accessParams, authorHidden, isKeeper, maintainerOf, type Node } from '#domain/access.ts'
import { capabilityVersions, ifVisible, nodeRef, parseNode, visibleNode } from './graph.ts'
import { mayName } from './state.ts'
import { movedOn, rests, unsupported } from './support.ts'
import { dueFollowUps } from '#domain/attention.ts'

/** 'details.review_trigger.at' is exact. The minimal payload only has free text, so a date in it counts from that day on. A date set when it was approved, or later, replaces both. */
function dueDates(v: Row): Date[] {
  const at = v['details']?.review_trigger?.at, set = v['revalidate_at'] as Date | null, text = /\d{4}-\d\d-\d\d/.exec(String(v['payload']?.revisit ?? ''))?.[0]
  const all = v['kind'] !== 'decision' || set && set.getTime() !== Date.parse(at) ? [set] : [at, text && `${text}T00:00:00Z`, set]
  return all.filter(Boolean).map((x) => new Date(x)).filter((d) => !Number.isNaN(d.getTime()))
}
const reached = (since: Date) => ({ code: 'date_reached', text: '已到复验日期。', since })

const WHY: Record<string, string> = { sample_leaked: '样本已泄露', not_a_judgment: '依据的不是判断标准', never_approved: '判断标准没有获准', withdrawn: '判断标准或它依赖的资料已停用、许可已收回，或有未解决的关键问题', out_of_scope: '判断标准没有覆盖这项内容' }
/** For maintainers: approvals whose reviews no longer count, or that need such a one, which are not recommended until somebody reviews them again, and those reviewed by a standard that has moved on, which are. Nothing is removed. */
async function support(ctx: Ctx) {
  const items = new Map<string, { ref: string; kind: string; title: string; owner: string | null; due: Record<string, unknown>[] }>()
  const all = await rests(ctx.tx), lost = await unsupported(ctx.tx, all), old = await movedOn(ctx, all), known = await mayName(ctx, [...lost.flatMap((x) => [...x.reviews.map((r) => r.rubric_ref), ...x.needs.map((n) => n.replace('asset:', ''))]), ...old.flatMap((x) => x.rubrics.flat())])
  const add = async (n: Node, due: Record<string, unknown>) => {
    const v = await ifVisible(visibleNode(ctx, n)), ref = formatRef(n.id, n.revision), key = `${n.type}:${ref}`
    if (!v) return
    const cap = n.type === 'asset' ? null : (await ctx.tx.one(`SELECT v.title, m.alias FROM capability_versions v JOIN capabilities c USING (org_id,capability_id) LEFT JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.maintainer_id AND m.status='active' WHERE v.org_id=app_org() AND v.capability_id=$1 AND v.revision=$2`, [v['capability_id'], n.type === 'delivery' ? v['capability_revision'] : n.revision]))!
    if (!items.has(key)) items.set(key, { ref, kind: cap ? n.type : v['kind'], title: (cap ?? v)['title'], owner: cap ? cap['alias'] : await maintainerOf(ctx, n.id), due: [] })
    items.get(key)!.due.push(due)
  }
  for (const { node, reviews, needs } of lost) await add(node, reviews.length ? { code: 'review_void', text: '批准所依据的独立评审不再算数，重新独立评审通过前不会推荐。', reviews: reviews.map((r) => ({ review_id: r.review_id, rubric_ref: known.has(r.rubric_ref) || r.rubric_ref === STANDARD.ref ? r.rubric_ref : null, env_id: r.env_id, why: r.fault, text: WHY[r.fault] })) }
    : { code: 'part_void', text: '它需要的内容要重新独立评审，通过前这里也不会推荐。', needs: needs.filter((n) => parseNode(n).type !== 'asset' || known.has(n.replace('asset:', ''))) })
  for (const { node, rubrics: each } of old) for (const rubrics of each) await add(node, { code: 'rubric_changed', text: '评审所用的判断标准已有新版本、已退役、已到期，或它自己需要重新评审。原来的评审按当时的版本仍然有效，请决定是否按现行标准再评审一次。', rubrics: rubrics.filter((x) => known.has(x)) })
  return [...items.values()]
}

export async function dueReviews(ctx: Ctx) {
  // Only what this person may read: evidence they cannot see is not hinted at.
  const seen = `asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision`
  const all = await ctx.tx.rows(`SELECT v.*, d.details, ${authorHidden('$1')} AS author_hidden FROM ${seen} LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
    WHERE a.can_read AND (v.status='verified' OR v.kind='decision' AND v.status='candidate') AND (v.kind='decision' OR v.revalidate_at IS NOT NULL OR EXISTS (SELECT 1 FROM asset_versions o WHERE o.org_id=v.org_id AND o.asset_id=v.asset_id AND o.revalidate_at IS NOT NULL))
    ORDER BY v.asset_id, v.revision DESC`, accessParams(ctx))
  const against = await ctx.tx.rows(`SELECT l.src_id, l.src_rev, l.basis, l.created_at, v.asset_id, v.revision, v.title FROM ${seen}
    JOIN links l ON l.org_id=app_org() AND l.dst_type='asset' AND l.dst_id=v.asset_id AND l.dst_rev=v.revision AND l.src_type='asset' AND l.relation='contradicted_by'
    WHERE a.can_read ORDER BY l.created_at, v.asset_id, v.revision`, accessParams(ctx))
  const items: (Record<string, unknown> & { kind: string })[] = []
  for (const id of new Set(all.map((v) => v['asset_id'] as string))) {
    const versions = all.filter((v) => v['asset_id'] === id), v = versions[0]!, decided = v['kind'] === 'decision'    // a saved revision answers what was raised against older ones
    const evidence = decided ? against.filter((e) => e['src_id'] === id && e['src_rev'] === v['revision']) : []
    const passed = dueDates(v).filter((d) => d <= ctx.now)
    if (!evidence.length && !passed.length) continue
    items.push({
      ref: formatRef(id, v['revision']), kind: v['kind'], title: v['title'], owner: decided ? v['details']?.owner ?? (v['author_hidden'] ? null : v['author_alias']) : await maintainerOf(ctx, id),
      due: [...(passed.length ? [reached(new Date(Math.min(...passed.map(Number))))] : []),
        ...(evidence.length ? [{ code: 'new_evidence', text: '有新证据与原决定不符。', evidence: evidence.map((e) => ({ ref: formatRef(e['asset_id'], e['revision']), title: e['title'], basis: e['basis'], linked_at: e['created_at'] })) }] : [])],
      ...(decided ? {
        decision: { choice: v['payload'].choice, alternative: v['payload'].alternative, revisit: v['payload'].revisit, options: v['details']?.options ?? null, rationale: v['details']?.rationale ?? null, rejected: v['details']?.rejected ?? null, evidence_refs: v['details']?.evidence_refs ?? null, assumptions: v['details']?.assumptions ?? null, when: v['details']?.review_trigger?.when ?? null },
        earlier: versions.slice(1).map((e) => ({ ref: formatRef(id, e['revision']), choice: e['payload'].choice, alternative: e['payload'].alternative })),
      } : {}),
    })
  }
  const defaults = await ctx.tx.rows(`SELECT d.*, m.alias FROM defaults d JOIN capabilities c USING (org_id,capability_id) LEFT JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.maintainer_id AND m.status='active'
    WHERE d.org_id=app_org() AND d.status='active' AND d.revalidate_at<=$1 ORDER BY d.revalidate_at, d.capability_id, d.task_scope, d.env_id`, [ctx.now]), nodeOf = (d: Row): Node => ({ type: 'capability', id: d['capability_id'], revision: d['capability_revision'] }), visible = await capabilityVersions(ctx, defaults.map(nodeOf))
  for (const d of defaults) {
    const v = visible.get(nodeRef(nodeOf(d)))
    if (v) items.push({ ref: formatRef(d['capability_id'], d['capability_revision']), kind: 'capability', title: v['title'], owner: d['alias'], due: [reached(d['revalidate_at'])], task_scope: d['task_scope'], env_id: d['env_id'] })
  }
  for (const u of isKeeper(ctx) ? await support(ctx) : []) {
    const known = items.find((x) => x['ref'] === u.ref && x.kind === u.kind)
    if (known) (known['due'] as object[]).push(...u.due); else items.push(u)
  }
  const follow_ups = await dueFollowUps(ctx), is = (x: Record<string, unknown>, ...codes: string[]) => (x['due'] as { code: string }[]).some((d) => codes.includes(d.code)), has = (test: (kind: string) => boolean) => items.some((x) => test(x.kind) && is(x, 'date_reached', 'new_evidence'))
  const next = [...(has((k) => k === 'decision') ? ['决定需要改动时，用 propose_change 另存新版本，旧决定和备选方案会保留。继续沿用时，先重新独立复验，再由维护人写明新的复验日期。'] : []),
    ...(has((k) => k !== 'decision' && k !== 'capability') ? ['资料到期后，先重新独立复验，再由维护人用 approve_version 写明新的复验日期；内容要改时，另存新版本。'] : []),
    ...(has((k) => k === 'capability') ? ['推荐到期后，先重新独立复验，再由维护人用 set_default 重新确认。'] : []),
    ...(items.some((x) => is(x, 'review_void')) ? ['评审不再算数的内容，请换用合格的判断标准重新独立评审；通过后原来的批准恢复有效，不用再批准一次。'] : []),
    ...(items.some((x) => is(x, 'part_void')) ? ['只因需要的内容而停下的，处理好列出的内容就会恢复。'] : []),
    ...(items.some((x) => is(x, 'rubric_changed')) ? ['判断标准有变化的内容仍可推荐，由维护人决定是否按新标准再评审。每份标准各算一项，按其中一份评审过，不能代替另一份。'] : []),
    ...(follow_ups.length ? ['等待回访的问题，由写明的回访人看过实际结果后，用 record_follow_up 登记。'] : [])]
  return { items, follow_ups, next_step: next.join('') || '目前没有到期的事项。' }
}
