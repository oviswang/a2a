-- The single answer to "may this person use this version right now?". Runs with the caller's
-- rights, so row level security still applies. Read synchronously on every access: no cache.
CREATE FUNCTION as_deadline(v text) RETURNS timestamptz LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF v IS NULL THEN RETURN NULL; END IF;
  IF v ~ '^\d{4}-\d\d-\d\d$' THEN RETURN ((v || 'T00:00:00Z')::timestamptz + interval '1 day'); END IF; -- a bare date lasts through that day, UTC
  IF v ~ '^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:?\d\d)$' THEN RETURN v::timestamptz; END IF;
  RETURN '-infinity';                          -- unreadable deadline: treat as already expired
EXCEPTION WHEN others THEN RETURN '-infinity';
END $$;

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
GRANT EXECUTE ON FUNCTION asset_access(text, boolean, timestamptz), as_deadline(text) TO a2a_app;
