/** Delivery forms of one capability version: full, compact, or context only. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { fail } from '#core/errors.ts'
import { formatRef } from '#core/util.ts'
import { deliveryVersion, mayReview, nodeRef, NODES, nodeParams, parseNode, requiredNodes, unjudged } from '#domain/capabilities/graph.ts'
import { method } from '#domain/business/refs.ts'
import { accessParams, assetVersion, lacking, type Node } from '#domain/access.ts'
import { refOf, type VersionRef } from './state.ts'

export async function delivery(ctx: Ctx, raw: string): Promise<Row | undefined> {
  const r = refOf(raw)
  return ctx.tx.one('SELECT * FROM delivery_versions WHERE org_id=$1 AND delivery_variant_id=$2 AND revision=$3', [ctx.org.id, r.id, r.revision])
}

/** Context is part of what is handed over: every listed version must be readable for this person. */
export async function requireContext(ctx: Ctx, refs: readonly string[]) {
  const versions = []
  for (const r of refs) { const n = parseNode(r, 'asset'); versions.push(await assetVersion(ctx, n.id, n.revision, 'can_read')) }
  return versions
}
/** For publishing. A version nobody approved would leave members with a form they cannot open; only the capability's own parts are approved along with it. */
export async function requireApprovedContext(ctx: Ctx, cap: VersionRef, refs: readonly string[]): Promise<void> {
  const parts = new Set((await requiredNodes(ctx.tx, [{ type: 'capability', ...cap }])).map(nodeRef))
  const extra = (await requireContext(ctx, refs)).map((v) => ({ id: v['asset_id'] as string, revision: v['revision'] as number, usable: v.access.usable })).filter((v) => !parts.has(nodeRef({ type: 'asset', ...v })))
  const short = await lacking(ctx, extra), bad = extra.find((v) => !v.usable || short.has(formatRef(v.id, v.revision)))
  if (bad) fail('PRECONDITION', '一并加载的资料必须是已批准并且有效的版本。', { not_approved: formatRef(bad.id, bad.revision) })
}

/**
 * One delivery form as handed to an agent. For people who may use the capability version now, and
 * for those who may review the form. Anyone else learns nothing, not even that it exists.
 */
export async function readDelivery(ctx: Ctx, ref: VersionRef, envId?: string) {
  const d = await deliveryVersion(ctx, ref.id, ref.revision), cap = formatRef(d['capability_id'], d['capability_revision'])
  const nodes: Node[] = [{ type: 'capability', id: d['capability_id'], revision: d['capability_revision'] }, { type: 'delivery', ...ref }]
  // A form that failed or was stopped is not handed out, although another form of the same version may be fine.
  if (!await mayReview(ctx, await requiredNodes(ctx.tx, nodes))) await method(ctx, `capability:${cap}`, 'usable', envId, nodes[1])
  await requireContext(ctx, d['context_refs'])
  // Which of the compared forms it is would tell a reviewer what the comparison hopes for. The digest covers the form, so it could be worked out from that.
  const hidden = (await unjudged(ctx, [nodes[1]!])).size > 0, form = hidden ? null : d['form'] as string
  return { delivery: formatRef(ref.id, ref.revision), capability: cap, form, template: d['template'], required_checks: d['required_checks'], est_tokens: d['est_tokens'], context_refs: d['context_refs'], env_ids: d['env_ids'], digest: hidden ? null : d['digest'] as string }
}

/**
 * Checks no form of this version may drop: those its required methods declare, the human gates of
 * its workflows, and any that an earlier delivery already carried. `visible` is false when a check
 * comes from an asset the caller may not see.
 */
export async function mandatoryChecks(ctx: Ctx, cap: VersionRef): Promise<Map<string, boolean>> {
  const nodes = await requiredNodes(ctx.tx, [{ type: 'capability', ...cap }])
  const rows = await ctx.tx.rows(
    `WITH need AS (SELECT v.asset_id, v.revision, v.kind, v.payload, d.details->'required_checks' AS checks FROM ${NODES}
        JOIN asset_versions v ON v.org_id=app_org() AND n.t='asset' AND v.asset_id=n.i AND v.revision=n.r LEFT JOIN asset_details d ON d.org_id=v.org_id AND d.asset_id=v.asset_id AND d.revision=v.revision),
      found AS (SELECT asset_id, revision, jsonb_array_elements_text(CASE WHEN jsonb_typeof(checks)='array' THEN checks ELSE '[]' END) AS name FROM need
        UNION ALL SELECT asset_id, revision, payload->>'human_gate' FROM need WHERE kind='workflow' AND payload->>'human_gate' <> '')
     SELECT f.name, a.can_read AS visible FROM found f JOIN asset_access($4,$5,$6) a ON a.asset_id=f.asset_id AND a.revision=f.revision
     UNION ALL SELECT unnest(required_checks), true FROM delivery_versions WHERE org_id=app_org() AND capability_id=$7 AND capability_revision=$8`,
    [...nodeParams(nodes), ...accessParams(ctx), cap.id, cap.revision])
  const out = new Map<string, boolean>()
  for (const r of rows) out.set(r['name'], out.get(r['name']) || r['visible'])
  return out
}
export async function missingChecks(ctx: Ctx, cap: VersionRef, kept: readonly string[]): Promise<{ names: string[]; hidden: boolean }> {
  const lost = [...await mandatoryChecks(ctx, cap)].filter(([name]) => !kept.includes(name))
  return { names: lost.filter(([, visible]) => visible).map(([name]) => name), hidden: lost.some(([, visible]) => !visible) }
}

/** Deliberately high: the reader's real tokenizer is unknown. Kept with each form and compared between them, so it stays as it is, whatever a lookup counts by. */
export const estimateTokens = (s: string): number => { let n = 0; for (const c of s) n += c.charCodeAt(0) < 128 ? 1 / 3 : 1.5; return Math.ceil(n) }
