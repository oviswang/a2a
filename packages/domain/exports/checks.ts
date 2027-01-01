/** What may leave in a package, and whether a package may still be handed out. */
import { setImmediate } from 'node:timers/promises'
import type { Tx, Row } from '#core/db.ts'
import { scan } from '#contracts/content-checks.mjs'

export interface Problem { ref: string; rules: string[] }

/** Every string inside a value, object keys included. */
export function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v]
  return v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => (Array.isArray(v) ? strings(x) : [k, ...strings(x)])) : []
}

/** Private drafts, secrets, scripts and other organizations' markers. Returns rule names, never the text that matched. `text`: a table or long text that colleagues keep, in which STAFF-ONLY says who may use a door, as when it was kept. */
export async function contentProblems(tx: Tx, rows: { ref: string; content: unknown; text?: string }[]): Promise<Problem[]> {
  const out: Problem[] = []; let since = performance.now()
  for (const { ref, content, text: kept } of rows) {
    // Thousands of versions take a while; others get their turn in between.
    if (performance.now() - since > 15) { await setImmediate(); since = performance.now() }
    const rules = new Set(scan(kept === undefined ? content : [content, kept], { stored: true }).map((f) => f.rule)), said = strings(content).join('\n'), text = kept === undefined ? said : `${said}\n${kept}`
    // Candidate organization ids: generated ids, an upper-case "<ID>-ONLY" marker, and pasted records that name their org.
    const ids = [...text.matchAll(/\borg_[0-9a-f]{24}\b/g)].map((m) => m[0])
      .concat([...said.matchAll(/([A-Z][A-Z0-9_-]{0,80})-ONLY\b/g)].map((m) => m[1]!.toLowerCase()), [...text.matchAll(/"org(?:_id)?"\s*:\s*"([^"]{1,80})"/g)].map((m) => m[1]!))
    if (ids.length && (await tx.one('SELECT names_other_org($1) AS yes', [ids]))!['yes']) rules.add('foreign_org_marker')
    if (rules.size) out.push({ ref, rules: [...rules].sort() })
  }
  return out
}

/** SQL over asset_access `a` and asset_texts `t`: of a table or long text that colleagues keep, nobody was asked whether it may leave. The owner's press on the export is that yes, so its license decides alone. */
export const MAY_LEAVE = `CASE WHEN t.asset_id IS NULL THEN a.can_export ELSE a.can_read AND (SELECT l.can_export FROM asset_versions v JOIN licenses l USING (org_id,license_id) WHERE v.org_id=app_org() AND v.asset_id=a.asset_id AND v.revision=a.revision) END`

/**
 * Asked before building, when a ticket is issued and again when it is used. Returns why the export
 * must stop, or null. Expiry by date alone does not bump an epoch, so every reference is checked too.
 */
export async function stopReason(tx: Tx, x: Row, now: Date): Promise<string | null> {
  // Locked so that a change of rights either lands before this check or waits until we are done.
  // Membership first, then the organization: the order in which a change of rights takes them.
  const m = await tx.one('SELECT status, epoch, permissions FROM memberships WHERE org_id=$1 AND user_id=$2 FOR SHARE', [x['org_id'], x['requested_by']])
  const org = await tx.one('SELECT rights_epoch, exports_paused FROM orgs WHERE id=$1 FOR SHARE', [x['org_id']])
  if (m?.['status'] !== 'active' || m['epoch'] !== x['membership_epoch'] || !m['permissions'].includes('owner')) return 'requester_access_changed'
  // Asked for on the person's own page, there is no client whose connection could end.
  if (x['connection_id'] && (await tx.one('SELECT status FROM find_connection($1)', [x['connection_id']]))?.['status'] !== 'active') return 'connection_revoked'
  if (await tx.one(`SELECT 1 FROM asset_texts WHERE org_id=app_org() AND body IS NULL AND asset_id||'@'||revision=ANY($1) LIMIT 1`, [x['versions']])) return 'content_erased'
  if (org!['rights_epoch'] !== x['rights_epoch']) return 'rights_changed'
  const lost = await tx.one(
    `SELECT 1 FROM unnest($4::text[]) ref LEFT JOIN asset_access($1,true,$2) a ON a.asset_id||'@'||a.revision=ref LEFT JOIN asset_texts t ON t.org_id=app_org() AND t.asset_id=a.asset_id
     WHERE (a.can_read AND ${MAY_LEAVE}) IS NOT TRUE
     UNION ALL SELECT 1 FROM jsonb_to_recordset(coalesce($3::jsonb,'[]')) AS f(source text, batch text)
     LEFT JOIN batches b ON b.org_id=app_org() AND b.source=f.source AND b.batch_id=f.batch WHERE b.detail_export_allowed IS NOT TRUE LIMIT 1`,
    [x['requested_by'], now, JSON.stringify(x['frozen']?.evidence?.batches ?? []), x['versions']])
  if (lost) return 'rights_changed'
  return org!['exports_paused'] ? 'exports_paused' : null
}
