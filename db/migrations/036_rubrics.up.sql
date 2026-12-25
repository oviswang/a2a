-- Which reviews may count: the judgment a review was measured by has to be one, approved, not withdrawn since, and meant for this work.

-- The conditions that `work` names and `rule` does not cover. A rule that names none in a dimension, or '*', holds for all of it, and one for zh also for zh-CN.
CREATE FUNCTION outside_scope(rule jsonb, work jsonb) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  WITH x AS (SELECT k, lower(regexp_replace(btrim(name), '[\s_.-]+', '_', 'g')) AS name, side FROM unnest(ARRAY['task_kinds','languages','markets']) AS k
    CROSS JOIN LATERAL (VALUES ('rule', rule->k), ('work', work->k)) AS s(side, names)
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(names) = 'array' THEN names ELSE '[]' END) AS n(name))
  SELECT coalesce(array_agg(DISTINCT w.k ORDER BY w.k), '{}') FROM x w WHERE w.side = 'work' AND EXISTS (SELECT 1 FROM x r WHERE r.side = 'rule' AND r.k = w.k)
    AND NOT EXISTS (SELECT 1 FROM x r WHERE r.side = 'rule' AND r.k = w.k AND (r.name IN ('*', w.name) OR w.k = 'languages' AND starts_with(w.name, r.name || '_')))
$$;

-- Why a review of this version by this rubric proves nothing, or null. A judgment may be measured by its own text; otherwise nobody could approve a first one.
-- 'withdrawn': stopped, its license revoked, vetoed, or with a confirmed critical problem. A newer version, or a date that has passed, is none of these.
CREATE FUNCTION rubric_fault(p_type text, p_id text, p_rev integer, p_rubric text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN q.kind IS DISTINCT FROM 'judgment' THEN 'not_a_judgment'
    WHEN p_type = 'asset' AND p_rubric = p_id || '@' || p_rev THEN NULL
    WHEN q.verified_at IS NULL THEN 'never_approved'
    WHEN q.status = 'suspended' OR l.status = 'revoked'
      OR EXISTS (SELECT 1 FROM issues i WHERE i.org_id = q.org_id AND i.target_type = 'asset' AND i.target_id = q.asset_id AND i.target_rev = q.revision AND i.severity = 'critical' AND i.status <> 'closed' AND i.confirmed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM reviews v WHERE v.org_id = q.org_id AND v.target_type = 'asset' AND v.target_id = q.asset_id AND v.target_rev = q.revision AND v.hard_failure AND v.qualified AND v.reviewer_kind <> 'model') THEN 'withdrawn'
    WHEN outside_scope(q.applicability, CASE p_type WHEN 'asset' THEN (SELECT a.applicability FROM asset_versions a WHERE a.org_id = app_org() AND a.asset_id = p_id AND a.revision = p_rev)
      WHEN 'capability' THEN (SELECT c.applicability FROM capability_versions c WHERE c.org_id = app_org() AND c.capability_id = p_id AND c.revision = p_rev)
      ELSE (SELECT c.applicability FROM delivery_versions d JOIN capability_versions c ON c.org_id = d.org_id AND c.capability_id = d.capability_id AND c.revision = d.capability_revision
        WHERE d.org_id = app_org() AND d.delivery_variant_id = p_id AND d.revision = p_rev) END) <> '{}' THEN 'out_of_scope' END
  FROM (SELECT 1) AS one LEFT JOIN asset_versions q ON q.org_id = app_org() AND q.asset_id = split_part(p_rubric, '@', 1) AND q.revision::text = split_part(p_rubric, '@', 2)
    LEFT JOIN licenses l ON l.org_id = q.org_id AND l.license_id = q.license_id
$$;
GRANT EXECUTE ON FUNCTION outside_scope(jsonb, jsonb), rubric_fault(text, text, integer, text) TO a2a_app;
