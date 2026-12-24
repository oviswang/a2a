-- Which membership each named reader and reviewer had when a proposal was sent: {user_id: joined_at}.
-- Leaving and coming back starts a new membership, and nothing addressed to the old one carries over.
ALTER TABLE submissions ADD COLUMN member_since jsonb NOT NULL DEFAULT '{}';
DO $$ DECLARE o text; BEGIN
  FOR o IN SELECT id FROM orgs LOOP                -- the owner is subject to row level security too, so work org by org
    PERFORM set_config('app.org', o, true);
    UPDATE submissions s SET member_since = coalesce((SELECT jsonb_object_agg(m.user_id, m.joined_at) FROM memberships m
      WHERE m.org_id = o AND m.status = 'active' AND m.joined_at <= s.submitted_at AND (m.user_id = s.reviewer_id OR s.content->'reader_ids' ? m.user_id)), '{}') WHERE s.org_id = o;
  END LOOP;
  PERFORM set_config('app.org', '', true);
END $$;

-- Approving a newer fact or standard marks everything that still requires an older one for another
-- look. In the database, so every way of approving a version does it. Nothing stops being usable.
CREATE FUNCTION note_superseded() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO outbox(org_id, topic, event_key, payload)
  SELECT v.org_id, 'impact.rebuild', v.asset_id || '@' || v.revision || ':superseded:' || NEW.revision, jsonb_build_object('cause', 'superseded', 'ref', v.asset_id || '@' || v.revision)
  FROM asset_versions v WHERE v.org_id = NEW.org_id AND v.asset_id = NEW.asset_id AND v.revision < NEW.revision AND v.verified_at IS NOT NULL
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER superseded AFTER UPDATE OF status ON asset_versions FOR EACH ROW
  WHEN (NEW.status = 'verified' AND OLD.status <> 'verified' AND NEW.kind IN ('knowledge', 'judgment')) EXECUTE FUNCTION note_superseded();
