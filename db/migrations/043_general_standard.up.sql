-- A first method can be approved before the organization has a standard of its own.

-- Why reviews of these versions by these rubrics prove nothing. Pairs without a fault are left out. Asked for many at once, so that a page of versions costs one look at the few judgments behind them.
-- A judgment may be measured by its own text; otherwise nobody could approve a first one.
-- 'a2a:general-review@1' is the standard that the service itself provides, see packages/domain/capabilities/standard.ts. It is no asset, so nothing can withdraw it, and it holds for a single asset
-- that is no judgment itself. Whether it could be used is decided when a review is recorded: one made while the organization had no standard of its own stays valid afterwards.
-- 'withdrawn': it, or something it requires, was stopped, may no longer be read, was vetoed or has a confirmed critical problem, or its license no longer allows internal review.
-- A newer version, a date that has passed, or that its own reviews have to be done again, is none of these.
CREATE OR REPLACE FUNCTION rubric_faults(p_types text[], p_ids text[], p_revs integer[], p_rubrics text[]) RETURNS TABLE(target_type text, target_id text, target_rev integer, rubric_ref text, fault text) LANGUAGE sql STABLE ROWS 10 AS $$
  WITH RECURSIVE asked AS MATERIALIZED (SELECT DISTINCT * FROM unnest(p_types,p_ids,p_revs,p_rubrics) AS a(t,i,r,ref)),
  rule AS MATERIALIZED (SELECT x.ref, v.asset_id, v.revision, v.kind, v.verified_at, v.applicability FROM (SELECT DISTINCT ref FROM asked) x
    LEFT JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=split_part(x.ref,'@',1) AND v.revision::text=split_part(x.ref,'@',2)),
  need(ref,t,i,r) AS (SELECT ref,'asset',asset_id,revision FROM rule WHERE kind='judgment'
    UNION SELECT n.ref,l.dst_type,l.dst_id,l.dst_rev FROM need n JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required'),
  gone AS MATERIALIZED (SELECT DISTINCT n.ref FROM need n JOIN asset_versions v ON n.t='asset' AND v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id
    WHERE v.status='suspended' OR l.status='revoked' OR NOT l.can_read OR (n.ref=n.i||'@'||n.r AND NOT 'internal_review'=ANY(l.purposes))
      OR EXISTS (SELECT 1 FROM issues i WHERE i.org_id=v.org_id AND i.target_type='asset' AND i.target_id=n.i AND i.target_rev=n.r AND i.severity='critical' AND i.status<>'closed' AND i.confirmed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM reviews o WHERE o.org_id=v.org_id AND o.target_type='asset' AND o.target_id=n.i AND o.target_rev=n.r AND o.hard_failure AND o.qualified AND o.reviewer_kind<>'model')),
  work AS MATERIALIZED (SELECT a.*, CASE a.t WHEN 'asset' THEN v.applicability ELSE c.applicability END AS applicability, a.t='asset' AND v.kind<>'judgment' AS single FROM asked a
    LEFT JOIN asset_versions v ON a.t='asset' AND v.org_id=app_org() AND v.asset_id=a.i AND v.revision=a.r LEFT JOIN delivery_versions d ON a.t='delivery' AND d.org_id=app_org() AND d.delivery_variant_id=a.i AND d.revision=a.r
    LEFT JOIN capability_versions c ON a.t<>'asset' AND c.org_id=app_org() AND c.capability_id=coalesce(d.capability_id,a.i) AND c.revision=coalesce(d.capability_revision,a.r)),
  -- Many versions share their conditions, so each combination is compared once.
  outside AS MATERIALIZED (SELECT p.*, outside_scope(p.rule,p.work)<>'{}' AS far FROM (SELECT DISTINCT q.applicability AS rule, w.applicability AS work FROM work w JOIN rule q USING (ref)) p),
  found AS (SELECT w.t, w.i, w.r, w.ref, CASE WHEN w.ref='a2a:general-review@1' AND w.single THEN NULL WHEN q.kind IS DISTINCT FROM 'judgment' THEN 'not_a_judgment' WHEN w.t='asset' AND w.ref=w.i||'@'||w.r THEN NULL WHEN q.verified_at IS NULL THEN 'never_approved'
      WHEN w.ref IN (SELECT ref FROM gone) THEN 'withdrawn' WHEN o.far THEN 'out_of_scope' END AS fault
    FROM work w JOIN rule q USING (ref) LEFT JOIN outside o ON o.rule=q.applicability AND o.work=w.applicability)
  SELECT * FROM found WHERE fault IS NOT NULL
$$;
