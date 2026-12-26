-- What the privacy policy says about time and leaving, kept here.
-- An invitation holds two addresses, and the record of actions says who read what. Neither may be deleted by a2a_app, so clean_up does it as the owner.
-- Part by part, because every write adds to audit_log: it is never held while something else is waited for. Each part may run again.
DROP POLICY IF EXISTS owner_lookup ON invitations;
SELECT allow_owner_lookup('invitations');

-- then: the record of actions, held only for a moment
DROP POLICY IF EXISTS owner_lookup ON audit_log;
SELECT allow_owner_lookup('audit_log');

-- then: its index alone, during which people read as usual and what they write waits
CREATE INDEX IF NOT EXISTS audit_log_age ON audit_log (at) WHERE action NOT IN ('version.approved','version.suspended');

-- then: the work itself
CREATE OR REPLACE FUNCTION clean_up(p_now timestamptz, p_most integer) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE old timestamptz := p_now - interval '30 days'; n bigint; total bigint := 0;
BEGIN
  DELETE FROM contexts WHERE ctid = ANY(ARRAY(SELECT ctid FROM contexts WHERE expires_at < old LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM context_intents WHERE ctid = ANY(ARRAY(SELECT ctid FROM context_intents WHERE expires_at < old LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM confirmations WHERE ctid = ANY(ARRAY(SELECT ctid FROM confirmations WHERE expires_at < old AND status IN ('denied','cancelled') LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM idempotency WHERE ctid = ANY(ARRAY(SELECT ctid FROM idempotency WHERE created_at < old LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  DELETE FROM outbox WHERE ctid = ANY(ARRAY(SELECT ctid FROM outbox WHERE created_at < old AND next_at < old
    AND (status = 'done' AND (topic LIKE 'export.%' OR topic LIKE 'receipt%') OR status = 'manual_review' AND topic = 'export.build') LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  -- Whatever became of it: accepted, declined, withdrawn or never answered.
  DELETE FROM invitations WHERE ctid = ANY(ARRAY(SELECT ctid FROM invitations WHERE expires_at < old LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  -- By the clock of the database: whoever calls this must not be able to shorten the record. Who approved a version, and why one was stopped, is shown with it and stays.
  DELETE FROM audit_log WHERE ctid = ANY(ARRAY(SELECT ctid FROM audit_log WHERE action NOT IN ('version.approved','version.suspended') AND at < now() - interval '365 days' ORDER BY at LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  IF total < p_most THEN INSERT INTO upkeep VALUES ('clean_up', now()) ON CONFLICT (job) DO UPDATE SET finished_at = excluded.finished_at; END IF;
  RETURN total;
END $$;

-- An organization whose time is over waits for the operator, who is told, and told again every week until it is deleted or the closure is cancelled.
DROP POLICY IF EXISTS owner_lookup ON org_closures;
SELECT allow_owner_lookup('org_closures');
ALTER TABLE org_closures ADD COLUMN IF NOT EXISTS operator_told_at timestamptz;
CREATE OR REPLACE FUNCTION closures_due(p_now timestamptz) RETURNS TABLE (org_id text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE org_closures c SET operator_told_at = p_now
  WHERE c.status = 'requested' AND c.keep_until <= p_now AND (c.operator_told_at IS NULL OR c.operator_told_at <= p_now - interval '7 days') RETURNING c.org_id;
$$;
REVOKE ALL ON FUNCTION closures_due(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION closures_due(timestamptz) TO a2a_app;

-- then: proposals already waiting
-- Proposals that nobody can finish or take back any more, because their author has left. From now on leaving does this itself.
DO $$ DECLARE o text; BEGIN
  FOR o IN SELECT id FROM orgs LOOP                -- the owner is subject to row level security too, so work org by org
    PERFORM set_config('app.org', o, true);
    UPDATE submissions s SET status = 'withdrawn', content = NULL, version = s.version + 1, resolved_at = now() FROM memberships m
      WHERE s.org_id = o AND s.status IN ('submitted','returned') AND m.org_id = o AND m.user_id = s.submitter_id AND m.status <> 'active';
  END LOOP;
  PERFORM set_config('app.org', '', true);
END $$;
