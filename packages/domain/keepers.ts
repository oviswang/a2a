/** Who looks after what: the things of one member, and those that nobody approves and decides on any more. */
import type { Ctx } from '#core/types.ts'
import type { Json } from '#core/util.ts'
import { accessParams, KEEPER_SHOWN } from './access.ts'

export interface Unkept { type: 'asset' | 'capability'; id: string; why: 'maintainer' | 'custodian'; title: string | null }
/** The name of `s` in assets by the newest version this caller may see. */
export const TITLE = `(SELECT v.title FROM asset_access($1,$2,$3) x JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=x.asset_id AND v.revision=x.revision WHERE x.asset_id=s.asset_id AND x.can_see ORDER BY x.revision DESC LIMIT 1)`
export const CAP_TITLE = `(SELECT v.title FROM capability_versions v JOIN visible_targets($1,$2,$3) t ON t.node_type='capability' AND t.node_id=v.capability_id AND t.revision=v.revision WHERE v.org_id=app_org() AND v.capability_id=c.capability_id ORDER BY v.revision DESC LIMIT 1)`
/**
 * What nobody looks after any more, or with `by` what this member looks after now. `title` is null for what the caller may not see, or may not
 * know to be that member's: it is counted for them and never named. A whole table or long text has nothing to approve, and every member puts it right, so it lacks nobody.
 */
export const unkept = async (c: Ctx, by: string | null = null): Promise<Unkept[]> => await c.tx.rows(
  `WITH who AS (SELECT user_id FROM memberships WHERE org_id=app_org() AND CASE WHEN $4::text IS NULL THEN status<>'active' OR NOT permissions && '{maintainer,owner}' ELSE user_id=$4 END)
   SELECT 'asset' AS type, s.asset_id AS id, 'maintainer' AS why, CASE WHEN $4::text IS NULL OR $4=$1 OR ${KEEPER_SHOWN} THEN ${TITLE} END AS title FROM assets s WHERE s.org_id=app_org() AND s.maintainer_id IN (SELECT user_id FROM who)
     AND ($4::text IS NOT NULL OR NOT EXISTS (SELECT 1 FROM asset_texts t WHERE t.org_id=s.org_id AND t.asset_id=s.asset_id))
   UNION ALL SELECT 'capability', c.capability_id, 'maintainer', ${CAP_TITLE}
     FROM capabilities c WHERE c.org_id=app_org() AND c.maintainer_id IN (SELECT user_id FROM who)
   UNION ALL SELECT 'asset', s.asset_id, 'custodian', ${TITLE} FROM (SELECT DISTINCT ON (v.asset_id) v.asset_id, d.details->>'custodian' AS custodian FROM asset_versions v JOIN asset_details d USING (org_id,asset_id,revision)
     WHERE v.org_id=app_org() AND v.kind='resource' AND v.status IN ('verified','suspended') AND $4::text IS NULL ORDER BY v.asset_id, v.revision DESC) s
     WHERE s.custodian IS NOT NULL AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id=app_org() AND m.alias=s.custodian AND m.status='active')
   ORDER BY 1, 2, 3`, [...accessParams(c), by]) as Unkept[]
/** For owners: how much of it they can hand to somebody, by the same rule on the page and in the notice. */
export const orphans = async (c: Ctx): Promise<number> => (c.org.permissions.has('owner') ? (await unkept(c)).filter((x) => x.why === 'maintainer' && x.title !== null).length : 0)
/** For a preview: how many things this member looks after, the names of a few, and how many of them stay unnamed. */
export async function keeps(c: Ctx, userId: string, heading: string): Promise<Record<string, Json>> {
  const all = await unkept(c, userId), named = all.filter((x) => x.title !== null)
  return { [heading]: all.length, ...(named.length ? { 维护的内容: named.slice(0, 20).map((x) => x.title!) } : {}), ...(all.length > named.length ? { 未列出名称的项数: all.length - named.length } : {}) }
}
