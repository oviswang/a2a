-- What is over for a month leaves the database. a2a_app cannot delete these rows and sees only one person's or
-- organization's, so this runs as the owner and returns a count only.
SELECT allow_owner_lookup('idempotency');
-- When a regular job last came to its end. Only the operator reads it (scripts/service-control.ts status).
CREATE TABLE upkeep (job text PRIMARY KEY, finished_at timestamptz NOT NULL);
-- Kept: approvals that were used, the audit log, and every queue entry whose key says that something was done once
-- for good ('impact.rebuild' and 'contributions.publish' would run again). An export that was given up is closed, and
-- its own row says so; its queue entry is only what `status` shows for a month.
-- At most p_most rows of each kind in one call. Fewer than that in all means that nothing is left.
CREATE FUNCTION clean_up(p_now timestamptz, p_most integer) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
  IF total < p_most THEN INSERT INTO upkeep VALUES ('clean_up', now()) ON CONFLICT (job) DO UPDATE SET finished_at = excluded.finished_at; END IF;
  RETURN total;
END $$;
REVOKE ALL ON FUNCTION clean_up(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clean_up(timestamptz, integer) TO a2a_app;
