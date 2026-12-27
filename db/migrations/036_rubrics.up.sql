-- Which reviews may count: the judgment a review was measured by has to be one, approved, not withdrawn since, and meant for this work.

-- The conditions that `work` names and `rule` does not cover. A rule that names none in a dimension, or '*', holds for all of it, and one for zh also for zh-CN.
CREATE FUNCTION outside_scope(rule jsonb, work jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  WITH x AS (SELECT k, lower(regexp_replace(btrim(name), '[\s_.-]+', '_', 'g')) AS name, side FROM unnest(ARRAY['task_kinds','languages','markets']) AS k
    CROSS JOIN LATERAL (VALUES ('rule', rule->k), ('work', work->k)) AS s(side, names)
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(names) = 'array' THEN names ELSE '[]' END) AS n(name))
  SELECT coalesce(array_agg(DISTINCT w.k ORDER BY w.k), '{}') FROM x w WHERE w.side = 'work' AND EXISTS (SELECT 1 FROM x r WHERE r.side = 'rule' AND r.k = w.k)
    AND NOT EXISTS (SELECT 1 FROM x r WHERE r.side = 'rule' AND r.k = w.k AND (r.name IN ('*', w.name) OR w.k = 'languages' AND starts_with(w.name, r.name || '_')))
$$;

-- Why reviews of these versions by these rubrics prove nothing. Pairs without a fault are left out. Asked for many at once, so that a page of versions costs one look at the few judgments behind them.
-- A judgment may be measured by its own text; otherwise nobody could approve a first one.
-- 'withdrawn': it, or something it requires, was stopped, may no longer be read, was vetoed or has a confirmed critical problem, or its license no longer allows internal review.
-- A newer version, a date that has passed, or that its own reviews have to be done again, is none of these.
CREATE FUNCTION rubric_faults(p_types text[], p_ids text[], p_revs integer[], p_rubrics text[]) RETURNS TABLE(target_type text, target_id text, target_rev integer, rubric_ref text, fault text) LANGUAGE sql STABLE ROWS 10 AS $$
  WITH RECURSIVE asked AS MATERIALIZED (SELECT DISTINCT * FROM unnest(p_types,p_ids,p_revs,p_rubrics) AS a(t,i,r,ref)),
  rule AS MATERIALIZED (SELECT x.ref, v.asset_id, v.revision, v.kind, v.verified_at, v.applicability FROM (SELECT DISTINCT ref FROM asked) x
    LEFT JOIN asset_versions v ON v.org_id=app_org() AND v.asset_id=split_part(x.ref,'@',1) AND v.revision::text=split_part(x.ref,'@',2)),
  need(ref,t,i,r) AS (SELECT ref,'asset',asset_id,revision FROM rule WHERE kind='judgment'
    UNION SELECT n.ref,l.dst_type,l.dst_id,l.dst_rev FROM need n JOIN links l ON l.org_id=app_org() AND l.src_type=n.t AND l.src_id=n.i AND l.src_rev=n.r AND l.requirement='required'),
  gone AS MATERIALIZED (SELECT DISTINCT n.ref FROM need n JOIN asset_versions v ON n.t='asset' AND v.org_id=app_org() AND v.asset_id=n.i AND v.revision=n.r JOIN licenses l ON l.org_id=v.org_id AND l.license_id=v.license_id
    WHERE v.status='suspended' OR l.status='revoked' OR NOT l.can_read OR (n.ref=n.i||'@'||n.r AND NOT 'internal_review'=ANY(l.purposes))
      OR EXISTS (SELECT 1 FROM issues i WHERE i.org_id=v.org_id AND i.target_type='asset' AND i.target_id=n.i AND i.target_rev=n.r AND i.severity='critical' AND i.status<>'closed' AND i.confirmed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM reviews o WHERE o.org_id=v.org_id AND o.target_type='asset' AND o.target_id=n.i AND o.target_rev=n.r AND o.hard_failure AND o.qualified AND o.reviewer_kind<>'model')),
  work AS MATERIALIZED (SELECT a.*, CASE a.t WHEN 'asset' THEN v.applicability ELSE c.applicability END AS applicability FROM asked a
    LEFT JOIN asset_versions v ON a.t='asset' AND v.org_id=app_org() AND v.asset_id=a.i AND v.revision=a.r LEFT JOIN delivery_versions d ON a.t='delivery' AND d.org_id=app_org() AND d.delivery_variant_id=a.i AND d.revision=a.r
    LEFT JOIN capability_versions c ON a.t<>'asset' AND c.org_id=app_org() AND c.capability_id=coalesce(d.capability_id,a.i) AND c.revision=coalesce(d.capability_revision,a.r)),
  -- Many versions share their conditions, so each combination is compared once.
  outside AS MATERIALIZED (SELECT p.*, outside_scope(p.rule,p.work)<>'{}' AS far FROM (SELECT DISTINCT q.applicability AS rule, w.applicability AS work FROM work w JOIN rule q USING (ref)) p),
  found AS (SELECT w.t, w.i, w.r, w.ref, CASE WHEN q.kind IS DISTINCT FROM 'judgment' THEN 'not_a_judgment' WHEN w.t='asset' AND w.ref=w.i||'@'||w.r THEN NULL WHEN q.verified_at IS NULL THEN 'never_approved'
      WHEN w.ref IN (SELECT ref FROM gone) THEN 'withdrawn' WHEN o.far THEN 'out_of_scope' END AS fault
    FROM work w JOIN rule q USING (ref) LEFT JOIN outside o ON o.rule=q.applicability AND o.work=w.applicability)
  SELECT * FROM found WHERE fault IS NOT NULL
$$;

-- What others marked as having to pass on this version, on samples still in use, and this person has not run there. In every environment, or in one.
CREATE FUNCTION open_cases(p_user text, p_type text, p_id text, p_rev integer, p_env text DEFAULT NULL) RETURNS TABLE(sample text, id text) LANGUAGE sql STABLE AS $$
  SELECT DISTINCT o.sample_digest, c->>'id' FROM reviews o CROSS JOIN LATERAL jsonb_array_elements(o.cases) c
  WHERE o.org_id=app_org() AND o.target_type=p_type AND o.target_id=p_id AND o.target_rev=p_rev AND o.independent AND o.reviewer_kind='human' AND o.verdict<>'not_run' AND o.reviewer_id<>p_user AND c->'must_pass'='true' AND (p_env IS NULL OR o.env_id IS NULL OR o.env_id=p_env)
    AND NOT EXISTS (SELECT 1 FROM leaked_samples k WHERE k.org_id=o.org_id AND k.sample_digest=o.sample_digest)
    AND NOT EXISTS (SELECT 1 FROM reviews m CROSS JOIN LATERAL jsonb_array_elements(m.cases) d WHERE m.org_id=o.org_id AND m.target_type=p_type AND m.target_id=p_id AND m.target_rev=p_rev AND m.reviewer_id=p_user AND m.reviewer_kind='human'
      AND m.sample_digest=o.sample_digest AND (m.env_id IS NULL OR o.env_id IS NULL OR m.env_id=o.env_id) AND d->>'id'=c->>'id' AND d->>'result'<>'not_run')
  ORDER BY 1,2
$$;
-- Whether this person has given their own opinion on an asset version, by itself or as a part of a capability, with every case that has to pass, or settled those of others. A review that ran nothing judged nothing.
CREATE FUNCTION has_judged(p_user text, p_id text, p_rev integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM adjudications a WHERE a.org_id=app_org() AND a.target_type='asset' AND a.target_id=p_id AND a.target_rev=p_rev AND a.adjudicator_id=p_user)
    OR NOT EXISTS (SELECT 1 FROM open_cases(p_user,'asset',p_id,p_rev)) AND EXISTS (SELECT 1 FROM reviews m WHERE m.org_id=app_org() AND m.reviewer_id=p_user AND m.reviewer_kind='human' AND m.verdict<>'not_run'
      AND (m.target_type='asset' AND m.target_id=p_id AND m.target_rev=p_rev
        OR m.target_type='capability' AND NOT EXISTS (SELECT 1 FROM open_cases(p_user,'capability',m.target_id,m.target_rev))
          AND EXISTS (SELECT 1 FROM links k WHERE k.org_id=app_org() AND k.src_type='capability' AND k.src_id=m.target_id AND k.src_rev=m.target_rev AND k.dst_type='asset' AND k.dst_id=p_id AND k.dst_rev=p_rev AND k.requirement='required')))
$$;
GRANT EXECUTE ON FUNCTION outside_scope(jsonb, jsonb), rubric_faults(text[], text[], integer[], text[]), open_cases(text, text, text, integer, text), has_judged(text, text, integer) TO a2a_app;
