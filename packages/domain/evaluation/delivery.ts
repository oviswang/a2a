/** Delivery forms of one capability version: full, compact, or context only. */
import type { Ctx } from '#core/types.ts'
import type { Row } from '#core/db.ts'
import { NODES, nodeParams, requiredNodes } from '#domain/capabilities/graph.ts'
import { accessParams } from '#domain/access.ts'
import { refOf, type VersionRef } from './state.ts'

export async function delivery(ctx: Ctx, raw: string): Promise<Row | undefined> {
  const r = refOf(raw)
  return ctx.tx.one('SELECT * FROM delivery_versions WHERE org_id=$1 AND delivery_variant_id=$2 AND revision=$3', [ctx.org.id, r.id, r.revision])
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

/** Deliberately high: the reader's real tokenizer is unknown. */
export const estimateTokens = (s: string): number => { let n = 0; for (const c of s) n += c.charCodeAt(0) < 128 ? 1 / 3 : 1.5; return Math.ceil(n) }
