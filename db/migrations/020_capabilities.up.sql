-- Who may stop a version, review times taken after the lock, impact by date, and closing an organization.

-- Set by the service: the reviewer had review rights and wrote no part of the target, or is a keeper.
-- Only a qualified hard failure stops a version for everyone.
ALTER TABLE reviews ADD COLUMN qualified boolean NOT NULL DEFAULT false;
DO $$ DECLARE o text; BEGIN
  FOR o IN SELECT id FROM orgs LOOP                -- the owner is subject to row level security too, so work org by org
    PERFORM set_config('app.org', o, true);
    UPDATE reviews r SET qualified = true WHERE r.org_id = o AND NOT EXISTS (
      WITH RECURSIVE need(t, i, r) AS (
        SELECT r.target_type, r.target_id, r.target_rev
        UNION SELECT 'capability', d.capability_id, d.capability_revision FROM delivery_versions d
          WHERE d.org_id = o AND r.target_type = 'delivery' AND d.delivery_variant_id = r.target_id AND d.revision = r.target_rev
        UNION SELECT l.dst_type, l.dst_id, l.dst_rev FROM need n JOIN links l ON l.org_id = o AND l.src_type = n.t AND l.src_id = n.i AND l.src_rev = n.r AND l.requirement = 'required')
      SELECT 1 FROM need n
        LEFT JOIN asset_versions a ON a.org_id = o AND n.t = 'asset' AND a.asset_id = n.i AND a.revision = n.r
        LEFT JOIN submissions s ON s.org_id = o AND s.submission_id = a.submission_id
        LEFT JOIN capability_versions c ON c.org_id = o AND n.t = 'capability' AND c.capability_id = n.i AND c.revision = n.r
        LEFT JOIN delivery_versions d ON d.org_id = o AND n.t = 'delivery' AND d.delivery_variant_id = n.i AND d.revision = n.r
      WHERE r.reviewer_id IN (a.author_id, s.submitter_id, c.author_id, d.created_by));
  END LOOP;
  PERFORM set_config('app.org', '', true);
END $$;

-- now() is when the transaction began, which can be before it waited for the graph lock. These times
-- decide whether a review came after a change, so they must be taken when the row is written.
ALTER TABLE links ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE reviews ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE adjudications ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE adaptation_state ALTER COLUMN updated_at SET DEFAULT clock_timestamp();

-- Dates on which some version stops or starts being usable without anyone writing anything.
CREATE FUNCTION impact_deadlines() RETURNS TABLE (org_id text, at timestamptz, event_key text) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT DISTINCT x.org_id, x.at, 'due:' || to_char(x.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') FROM (
    SELECT l.org_id, l.valid_until AS at FROM licenses l WHERE l.status = 'active'
    UNION ALL SELECT l.org_id, l.valid_from FROM licenses l WHERE l.status = 'active' AND l.valid_from > l.created_at
    UNION ALL SELECT k.org_id, k.valid_until FROM links k WHERE k.requirement = 'required'
    UNION ALL SELECT v.org_id, v.revalidate_at FROM asset_versions v
    UNION ALL SELECT v.org_id, as_deadline(v.payload->>'expires_at') FROM asset_versions v WHERE v.kind = 'resource'
    UNION ALL SELECT d.org_id, as_deadline(d.details->>'valid_until') FROM asset_details d) x
  WHERE isfinite(x.at);
$$;
GRANT EXECUTE ON FUNCTION impact_deadlines() TO a2a_app;
SELECT allow_owner_lookup('licenses'), allow_owner_lookup('links'), allow_owner_lookup('asset_versions'), allow_owner_lookup('asset_details');
-- The regular sweep also queues one rebuild of the impact list for every such date that has passed.
ALTER FUNCTION sweep_expired(timestamptz) RENAME TO sweep_expired_rows;
CREATE FUNCTION sweep_expired(p_now timestamptz) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO outbox(org_id, topic, event_key) SELECT d.org_id, 'impact.rebuild', d.event_key FROM impact_deadlines() d WHERE d.at <= p_now ON CONFLICT DO NOTHING;
  SELECT sweep_expired_rows(p_now);
$$;
REVOKE ALL ON FUNCTION sweep_expired(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sweep_expired(timestamptz) TO a2a_app;

-- An owner's decision to close the organization. It stops work at once and deletes nothing by itself;
-- the operator marks it completed once content and backups are gone.
CREATE TABLE org_closures (
  org_id text NOT NULL REFERENCES orgs(id), closure_id text NOT NULL,
  keep_until timestamptz NOT NULL,                -- the operator deletes content after this, never the service by itself
  backups text NOT NULL CHECK (backups IN ('delete_with_content','expire_normally')),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','cancelled','completed')),
  requested_by text NOT NULL, requested_at timestamptz NOT NULL, cancelled_by text, cancelled_at timestamptz,
  PRIMARY KEY (org_id, closure_id)
);
SELECT isolate('org_closures');
CREATE UNIQUE INDEX org_closures_open ON org_closures (org_id) WHERE status = 'requested';
