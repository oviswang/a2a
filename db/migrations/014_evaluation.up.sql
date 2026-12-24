-- Evidence behind environments, evaluation runs and issues, and one visibility answer for issue targets.
ALTER TABLE environments ADD COLUMN verified_by text, ADD COLUMN verified_at timestamptz, ADD COLUMN verify_evidence jsonb;
ALTER TABLE eval_runs ADD COLUMN observed_fingerprint text, ADD COLUMN injected_skills text[] NOT NULL DEFAULT '{}',
  ADD COLUMN recorded_by text, ADD COLUMN reconciled_by text, ADD COLUMN reconcile_ref text;
ALTER TABLE issues ADD COLUMN confirmed_at timestamptz, ADD COLUMN fixed_ref text, ADD COLUMN regression_refs text[] NOT NULL DEFAULT '{}',
  ADD COLUMN closed_by text, ADD COLUMN closed_at timestamptz;

-- Versions this person may know about, for filtering issues. A member never sees a capability
-- that needs an asset hidden from them; a keeper sees the capability but not that asset.
CREATE FUNCTION visible_targets(p_user text, p_trusted boolean, p_now timestamptz)
RETURNS TABLE (node_type text, node_id text, revision integer) LANGUAGE sql STABLE AS $$
  WITH RECURSIVE a AS MATERIALIZED (SELECT s.asset_id, s.revision FROM asset_access(p_user, p_trusted, p_now) s WHERE s.can_see),
  me AS (SELECT permissions && ARRAY['maintainer','owner'] AS keeper FROM memberships WHERE org_id = app_org() AND user_id = p_user AND status = 'active'),
  need(c, cr, t, i, r) AS (
    SELECT src_id, src_rev, dst_type, dst_id, dst_rev FROM links WHERE org_id = app_org() AND src_type = 'capability' AND requirement = 'required'
    UNION
    SELECT n.c, n.cr, l.dst_type, l.dst_id, l.dst_rev FROM need n
    JOIN links l ON l.org_id = app_org() AND l.src_type = n.t AND l.src_id = n.i AND l.src_rev = n.r AND l.requirement = 'required'),
  caps AS (
    SELECT v.capability_id, v.revision FROM capability_versions v CROSS JOIN me
    WHERE v.org_id = app_org() AND (me.keeper OR ((v.status IN ('verified','retired') OR v.author_id = p_user)
      AND NOT EXISTS (SELECT 1 FROM need n WHERE n.c = v.capability_id AND n.cr = v.revision AND n.t = 'asset'
        AND NOT EXISTS (SELECT 1 FROM a WHERE a.asset_id = n.i AND a.revision = n.r)))))
  SELECT 'asset', asset_id, revision FROM a
  UNION ALL SELECT 'capability', capability_id, revision FROM caps
  UNION ALL SELECT 'delivery', d.delivery_variant_id, d.revision FROM delivery_versions d
    JOIN caps c ON c.capability_id = d.capability_id AND c.revision = d.capability_revision WHERE d.org_id = app_org();
$$;
GRANT EXECUTE ON FUNCTION visible_targets(text, boolean, timestamptz) TO a2a_app;
