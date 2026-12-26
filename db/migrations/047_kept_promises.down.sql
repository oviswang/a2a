-- Proposals taken back and invitations and records deleted meanwhile do not return.
DROP FUNCTION closures_due(timestamptz);
ALTER TABLE org_closures DROP COLUMN operator_told_at;
DROP POLICY owner_lookup ON org_closures;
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
  IF total < p_most THEN INSERT INTO upkeep VALUES ('clean_up', now()) ON CONFLICT (job) DO UPDATE SET finished_at = excluded.finished_at; END IF;
  RETURN total;
END $$;
DROP INDEX audit_log_age;
DROP POLICY owner_lookup ON audit_log;
DROP POLICY owner_lookup ON invitations;
