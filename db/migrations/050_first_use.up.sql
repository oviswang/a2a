-- An ordinary method may work for colleagues as soon as its author agreed and the automatic checks passed. It is told apart from an approved one until its use has proven it.
-- first_use_at: in force without anybody's approval. proven_at: two others used it and said that it worked. held_at: somebody said that it is wrong, so nobody is sent to it until its author or a maintainer looked.
ALTER TABLE asset_versions ADD COLUMN first_use_at timestamptz, ADD COLUMN proven_at timestamptz, ADD COLUMN held_at timestamptz,
  ADD CONSTRAINT first_use_only CHECK (first_use_at IS NOT NULL OR proven_at IS NULL AND held_at IS NULL);
-- Whether that is so in this organization. Off: a colleague approves everything first.
ALTER TABLE orgs ADD COLUMN use_first boolean NOT NULL DEFAULT true;
-- Since when this person's yes in the conversation is enough for such a method, on this connection. They agreed to it on a page.
ALTER TABLE connections ADD COLUMN chat_yes_at timestamptz;
ALTER TABLE submissions ADD COLUMN by_chat boolean NOT NULL DEFAULT false;
ALTER TABLE feedback ADD COLUMN outcome text CHECK (outcome IN ('worked','wrong'));

CREATE OR REPLACE FUNCTION asset_access(p_user text, p_trusted boolean, p_now timestamptz)
RETURNS TABLE (asset_id text, revision integer, can_see boolean, can_read boolean, can_download boolean, can_export boolean, can_review boolean, usable boolean, reason text, newer_stopped boolean)
LANGUAGE sql STABLE AS $$
  WITH me AS (SELECT permissions, 'maintainer' = ANY(permissions) OR 'owner' = ANY(permissions) AS keeper FROM memberships WHERE org_id = app_org() AND user_id = p_user AND status = 'active'),
  g AS (SELECT gr.asset_id, gr.revision, bool_or('read' = ANY(actions)) AS r, bool_or('download' = ANY(actions)) AS d, bool_or('review' = ANY(actions)) AS v
        FROM grants gr WHERE gr.org_id = app_org() AND gr.user_id = p_user AND gr.status = 'active' AND (gr.valid_until IS NULL OR gr.valid_until > p_now) GROUP BY 1, 2),
  base AS (
    SELECT v.asset_id, v.revision, v.status, v.scope, v.export_allowed, v.provenance, v.author_id = p_user AS mine, me.keeper,
      l.can_read AS lr, l.can_download AS ld, l.can_export AS le,
      CASE WHEN l.status <> 'active' THEN 'license_revoked' WHEN l.valid_from > p_now THEN 'license_not_started'
           WHEN l.valid_until <= p_now THEN 'license_expired'
           WHEN r.status <> 'active' THEN 'license_revoked' WHEN r.valid_from > p_now THEN 'license_not_started' WHEN r.valid_until <= p_now THEN 'license_expired'
           WHEN as_deadline(CASE v.kind WHEN 'resource' THEN v.payload->>'expires_at' END) <= p_now OR as_deadline(d.details->>'valid_until') <= p_now THEN 'expired'
           WHEN EXISTS (SELECT 1 FROM issues i WHERE i.org_id = v.org_id AND i.target_type = 'asset' AND i.target_id = v.asset_id AND i.target_rev = v.revision AND i.issue_type = 'conflict' AND i.status <> 'closed') THEN 'conflict'
           WHEN v.status <> 'verified' THEN 'status_' || v.status
           WHEN v.held_at IS NOT NULL THEN 'held'
           WHEN v.revalidate_at <= p_now THEN 'revalidation_due'
           WHEN v.kind = 'knowledge' AND as_start(v.payload->>'valid_from') > p_now THEN 'not_effective_yet'
           WHEN v.scope = 'callable' AND l.can_read THEN 'no_remote_capability' END AS reason,
      l.status = 'active' AND l.valid_from <= p_now AND (l.valid_until IS NULL OR l.valid_until > p_now)
        AND coalesce(r.status = 'active' AND r.valid_from <= p_now AND (r.valid_until IS NULL OR r.valid_until > p_now), true)
        AND coalesce(as_deadline(CASE v.kind WHEN 'resource' THEN v.payload->>'expires_at' END) > p_now, true) AND coalesce(as_deadline(d.details->>'valid_until') > p_now, true) AS live,
      coalesce((SELECT bool_or(g.r) FROM g WHERE g.asset_id = v.asset_id AND (g.revision IS NULL OR g.revision = v.revision)), false) AS gr,
      coalesce((SELECT bool_or(g.d) FROM g WHERE g.asset_id = v.asset_id AND (g.revision IS NULL OR g.revision = v.revision)), false) AS gd,
      coalesce((SELECT bool_or(g.v) FROM g WHERE g.asset_id = v.asset_id AND (g.revision IS NULL OR g.revision = v.revision)), false) AS gv,
      EXISTS (SELECT 1 FROM asset_versions n WHERE n.org_id = v.org_id AND n.asset_id = v.asset_id AND n.revision > v.revision AND n.status = 'suspended' AND n.verified_at IS NOT NULL AND (n.kind = 'knowledge' AND as_start(n.payload->>'valid_from') > p_now) IS NOT TRUE
        AND (n.scope <> 'restricted' OR (p_trusted AND (n.author_id = p_user OR EXISTS (SELECT 1 FROM g WHERE g.asset_id = n.asset_id AND (g.revision IS NULL OR g.revision = n.revision) AND (g.r OR g.v)))))) AS newer_stopped
    FROM asset_versions v JOIN licenses l USING (org_id, license_id) LEFT JOIN asset_details d USING (org_id, asset_id, revision) CROSS JOIN me
      -- What a resource itself is used under, next to the license its record is shared under.
      LEFT JOIN licenses r ON r.org_id = v.org_id AND v.kind = 'resource' AND r.license_id = d.details->>'rights_ref'
    WHERE v.org_id = app_org()),
  seen AS (SELECT *,
      -- restricted needs an explicit grant (keepers included) or authorship; unapproved versions need a review role
      (scope <> 'restricted' OR (p_trusted AND (gr OR gv OR mine))) AND (status IN ('verified','retired') OR keeper OR gv OR mine) AS see,
      scope <> 'callable' OR (p_trusted AND (keeper OR gv OR mine)) AS open FROM base)
  SELECT asset_id, revision, see, see AND live AND lr AND open, see AND live AND ld AND (scope = 'org' OR (scope = 'restricted' AND (gd OR mine))), live AND le AND export_allowed AND provenance = 'recorded' AND scope <> 'callable',
    see AND live AND lr AND open AND (gv OR keeper), see AND live AND lr AND reason IS NULL, reason, newer_stopped
  FROM seen;
$$;
