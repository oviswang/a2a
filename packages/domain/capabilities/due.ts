/** What should be looked at again. Nothing here changes it: a revised decision is a new version, and a new date needs a new review. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { formatRef } from '#core/util.ts'
import { accessParams, authorHidden, maintainerOf } from '#domain/access.ts'
import { visibleVersion } from './graph.ts'
import { dueFollowUps } from '#domain/attention.ts'

/** 'details.review_trigger.at' is exact. The minimal payload only has free text, so a date in it counts from that day on. A date set when it was approved, or later, replaces both. */
function dueDates(v: Row): Date[] {
  const at = v['details']?.review_trigger?.at, set = v['revalidate_at'] as Date | null, text = /\d{4}-\d\d-\d\d/.exec(String(v['payload']?.revisit ?? ''))?.[0]
  const all = v['kind'] !== 'decision' || set && set.getTime() !== Date.parse(at) ? [set] : [at, text && `${text}T00:00:00Z`, set]
  return all.filter(Boolean).map((x) => new Date(x)).filter((d) => !Number.isNaN(d.getTime()))
}
const reached = (since: Date) => ({ code: 'date_reached', text: '已到复验日期。', since })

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
  for (const d of await ctx.tx.rows(`SELECT d.*, m.alias FROM defaults d JOIN capabilities c USING (org_id,capability_id) LEFT JOIN memberships m ON m.org_id=c.org_id AND m.user_id=c.maintainer_id AND m.status='active'
    WHERE d.org_id=app_org() AND d.status='active' AND d.revalidate_at<=$1 ORDER BY d.revalidate_at, d.capability_id, d.task_scope, d.env_id`, [ctx.now])) {
    const v = await visibleVersion(ctx, d['capability_id'], d['capability_revision'])
    if (v) items.push({ ref: formatRef(d['capability_id'], d['capability_revision']), kind: 'capability', title: v['title'], owner: d['alias'], due: [reached(d['revalidate_at'])], task_scope: d['task_scope'], env_id: d['env_id'] })
  }
  const follow_ups = await dueFollowUps(ctx), has = (test: (kind: string) => boolean) => items.some((x) => test(x.kind))
  const next = [...(has((k) => k === 'decision') ? ['决定需要改动时，用 propose_change 另存新版本，旧决定和备选方案会保留。继续沿用时，先重新独立复验，再由维护人写明新的复验日期。'] : []),
    ...(has((k) => k !== 'decision' && k !== 'capability') ? ['资料到期后，先重新独立复验，再由维护人用 approve_version 写明新的复验日期；内容要改时，另存新版本。'] : []),
    ...(has((k) => k === 'capability') ? ['推荐到期后，先重新独立复验，再由维护人用 set_default 重新确认。'] : []),
    ...(follow_ups.length ? ['等待回访的问题，由写明的回访人看过实际结果后，用 record_follow_up 登记。'] : [])]
  return { items, follow_ups, next_step: next.join('') || '目前没有到期的事项。' }
}
