/** Decisions that should be looked at again. Nothing here changes them; a revision is always a new version. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { formatRef } from '#core/util.ts'
import { accessParams } from '#domain/access.ts'

/** 'details.review_trigger.at' is exact. The minimal payload only has free text, so a date in it counts from that day on. */
function dueDates(v: Row): Date[] {
  const at = v['details']?.review_trigger?.at, text = /\d{4}-\d\d-\d\d/.exec(String(v['payload']?.revisit ?? ''))?.[0]
  return [at, text && `${text}T00:00:00Z`, v['revalidate_at']].filter(Boolean).map((x) => new Date(x)).filter((d) => !Number.isNaN(d.getTime()))
}

export async function dueReviews(ctx: Ctx) {
  // Only what this person may read: evidence they cannot see is not hinted at.
  const seen = `asset_access($1,$2,$3) a JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision`
  const all = await ctx.tx.rows(`SELECT v.*, d.details FROM ${seen} LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision
    WHERE a.can_read AND v.kind='decision' AND v.status IN ('verified','candidate') ORDER BY v.asset_id, v.revision DESC`, accessParams(ctx))
  const against = await ctx.tx.rows(`SELECT l.src_id, l.src_rev, l.basis, l.created_at, v.asset_id, v.revision, v.title FROM ${seen}
    JOIN links l ON l.org_id=app_org() AND l.dst_type='asset' AND l.dst_id=v.asset_id AND l.dst_rev=v.revision AND l.src_type='asset' AND l.relation='contradicted_by'
    WHERE a.can_read ORDER BY l.created_at, v.asset_id, v.revision`, accessParams(ctx))
  const items = []
  for (const id of new Set(all.map((v) => v['asset_id'] as string))) {
    const versions = all.filter((v) => v['asset_id'] === id), v = versions[0]!    // a saved revision answers what was raised against older ones
    const evidence = against.filter((e) => e['src_id'] === id && e['src_rev'] === v['revision'])
    const passed = dueDates(v).filter((d) => d <= ctx.now)
    if (!evidence.length && !passed.length) continue
    items.push({
      ref: formatRef(id, v['revision']), title: v['title'], owner: v['details']?.owner ?? v['author_alias'],
      due: [...(passed.length ? [{ code: 'date_reached', text: '已到复审日期。', since: new Date(Math.min(...passed.map(Number))) }] : []),
        ...(evidence.length ? [{ code: 'new_evidence', text: '有新证据与原决定不符。', evidence: evidence.map((e) => ({ ref: formatRef(e['asset_id'], e['revision']), title: e['title'], basis: e['basis'], linked_at: e['created_at'] })) }] : [])],
      decision: { choice: v['payload'].choice, alternative: v['payload'].alternative, revisit: v['payload'].revisit, options: v['details']?.options ?? null, rationale: v['details']?.rationale ?? null, rejected: v['details']?.rejected ?? null, evidence_refs: v['details']?.evidence_refs ?? null, assumptions: v['details']?.assumptions ?? null, when: v['details']?.review_trigger?.when ?? null },
      earlier: versions.slice(1).map((e) => ({ ref: formatRef(id, e['revision']), choice: e['payload'].choice, alternative: e['payload'].alternative })),
    })
  }
  return { items, next_step: '需要改动时，用 propose_change 另存新版本。旧决定和备选方案会保留。' }
}
