-- Before the older rules return, what was only findable is narrowed to the people named for it, never opened.
ALTER TABLE asset_versions DISABLE TRIGGER freeze_body;
DO $$ DECLARE o text; BEGIN
  FOR o IN SELECT id FROM orgs LOOP                -- the owner is subject to row level security too, so work org by org
    PERFORM set_config('app.org', o, true);
    UPDATE asset_versions SET scope = 'restricted' WHERE org_id = o AND scope = 'callable';
    UPDATE submissions SET audience = 'restricted' WHERE org_id = o AND audience = 'callable';
    -- The older rules look only at the license of the entry, not at the one the resource itself is under.
    UPDATE asset_versions v SET status = 'suspended' FROM asset_details d JOIN licenses r ON r.org_id = d.org_id AND r.license_id = d.details->>'rights_ref'
      WHERE v.org_id = o AND v.kind = 'resource' AND v.status <> 'suspended' AND d.org_id = o AND d.asset_id = v.asset_id AND d.revision = v.revision
        AND (r.status <> 'active' OR r.valid_from > now() OR r.valid_until <= now());
  END LOOP;
  PERFORM set_config('app.org', '', true);
END $$;
ALTER TABLE asset_versions ENABLE TRIGGER freeze_body;
ALTER TABLE asset_versions DROP CONSTRAINT asset_versions_scope_check, ADD CONSTRAINT asset_versions_scope_check CHECK (scope IN ('org','restricted'));
ALTER TABLE submissions DROP CONSTRAINT submissions_audience_check, ADD CONSTRAINT submissions_audience_check CHECK (audience IN ('org','restricted'));
CREATE OR REPLACE FUNCTION sweep_expired(p_now timestamptz) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO outbox(org_id, topic, event_key) SELECT d.org_id, 'impact.rebuild', d.event_key FROM impact_deadlines() d WHERE d.at <= p_now ON CONFLICT DO NOTHING;
  SELECT sweep_expired_rows(p_now);
$$;
CREATE OR REPLACE FUNCTION impact_deadlines() RETURNS TABLE (org_id text, at timestamptz, event_key text) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT DISTINCT x.org_id, x.at, 'due:' || to_char(x.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM (
    SELECT l.org_id, l.valid_until AS at FROM licenses l WHERE l.status = 'active'
    UNION ALL SELECT l.org_id, l.valid_from FROM licenses l WHERE l.status = 'active' AND l.valid_from > l.created_at
    UNION ALL SELECT k.org_id, k.valid_until FROM links k WHERE k.requirement = 'required'
    UNION ALL SELECT v.org_id, v.revalidate_at FROM asset_versions v
    UNION ALL SELECT v.org_id, as_deadline(v.payload->>'expires_at') FROM asset_versions v WHERE v.kind = 'resource'
    UNION ALL SELECT d.org_id, as_deadline(d.details->>'valid_until') FROM asset_details d) x
  WHERE isfinite(x.at);
$$;
DROP TRIGGER superseded ON asset_versions;
CREATE OR REPLACE FUNCTION note_superseded() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO outbox(org_id, topic, event_key, payload)
  SELECT v.org_id, 'impact.rebuild', v.asset_id || '@' || v.revision || ':superseded:' || NEW.revision, jsonb_build_object('cause', 'superseded', 'ref', v.asset_id || '@' || v.revision)
  FROM asset_versions v WHERE v.org_id = NEW.org_id AND v.asset_id = NEW.asset_id AND v.revision < NEW.revision AND v.verified_at IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER superseded AFTER UPDATE OF status ON asset_versions FOR EACH ROW
  WHEN (NEW.status = 'verified' AND OLD.status <> 'verified' AND NEW.kind IN ('knowledge', 'judgment')) EXECUTE FUNCTION note_superseded();
DROP FUNCTION asset_access(text, boolean, timestamptz);
-- p_trusted: false hides restricted versions entirely (no reliable session isolation).
-- reason is for people allowed to maintain the version. Everyone else gets NOT_FOUND.
CREATE FUNCTION asset_access(p_user text, p_trusted boolean, p_now timestamptz)
RETURNS TABLE (asset_id text, revision integer, can_see boolean, can_read boolean, can_download boolean, can_export boolean, can_review boolean, usable boolean, reason text)
LANGUAGE sql STABLE AS $$
  WITH me AS (SELECT permissions, 'maintainer' = ANY(permissions) OR 'owner' = ANY(permissions) AS keeper FROM memberships WHERE org_id = app_org() AND user_id = p_user AND status = 'active'),
  g AS (SELECT gr.asset_id, gr.revision, bool_or('read' = ANY(actions)) AS r, bool_or('download' = ANY(actions)) AS d, bool_or('review' = ANY(actions)) AS v
        FROM grants gr WHERE gr.org_id = app_org() AND gr.user_id = p_user AND gr.status = 'active' AND (gr.valid_until IS NULL OR gr.valid_until > p_now) GROUP BY 1, 2),
  base AS (
    SELECT v.asset_id, v.revision, v.status, v.scope, v.export_allowed, v.provenance, v.author_id = p_user AS mine, me.keeper,
      l.can_read AS lr, l.can_download AS ld, l.can_export AS le,
      CASE WHEN l.status <> 'active' THEN 'license_revoked' WHEN l.valid_from > p_now THEN 'license_not_started'
           WHEN l.valid_until <= p_now THEN 'license_expired'
           WHEN as_deadline(CASE v.kind WHEN 'resource' THEN v.payload->>'expires_at' END) <= p_now OR as_deadline(d.details->>'valid_until') <= p_now THEN 'expired'
           WHEN EXISTS (SELECT 1 FROM issues i WHERE i.org_id = v.org_id AND i.target_type = 'asset' AND i.target_id = v.asset_id AND i.target_rev = v.revision AND i.issue_type = 'conflict' AND i.status <> 'closed') THEN 'conflict'
           WHEN v.status <> 'verified' THEN 'status_' || v.status
           WHEN v.revalidate_at <= p_now THEN 'revalidation_due' END AS reason,
      l.status = 'active' AND l.valid_from <= p_now AND (l.valid_until IS NULL OR l.valid_until > p_now)
        AND coalesce(as_deadline(CASE v.kind WHEN 'resource' THEN v.payload->>'expires_at' END) > p_now, true) AND coalesce(as_deadline(d.details->>'valid_until') > p_now, true) AS live,
      coalesce((SELECT bool_or(g.r) FROM g WHERE g.asset_id = v.asset_id AND (g.revision IS NULL OR g.revision = v.revision)), false) AS gr,
      coalesce((SELECT bool_or(g.d) FROM g WHERE g.asset_id = v.asset_id AND (g.revision IS NULL OR g.revision = v.revision)), false) AS gd,
      coalesce((SELECT bool_or(g.v) FROM g WHERE g.asset_id = v.asset_id AND (g.revision IS NULL OR g.revision = v.revision)), false) AS gv
    FROM asset_versions v JOIN licenses l USING (org_id, license_id) LEFT JOIN asset_details d USING (org_id, asset_id, revision) CROSS JOIN me
    WHERE v.org_id = app_org()),
  seen AS (SELECT *,
      -- restricted needs an explicit grant (keepers included) or authorship; unapproved versions need a review role
      (scope = 'org' OR (p_trusted AND (gr OR gv OR mine))) AND (status IN ('verified','retired') OR keeper OR gv OR mine) AS see FROM base)
  SELECT asset_id, revision, see, see AND live AND lr, see AND live AND ld AND (scope = 'org' OR gd OR mine), live AND le AND export_allowed AND provenance = 'recorded',
    see AND live AND lr AND (gv OR keeper), see AND live AND lr AND reason IS NULL, reason
  FROM seen;
$$;
GRANT EXECUTE ON FUNCTION asset_access(text, boolean, timestamptz) TO a2a_app;
DROP FUNCTION as_start(text);
