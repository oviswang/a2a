-- What is over for a month leaves the database. a2a_app cannot delete these rows and sees only one person's or
-- organization's, so this runs as the owner and returns a count only.
SELECT allow_owner_lookup('idempotency');
-- Kept: approvals that were used, the audit log, and every queue entry whose key says that something was done once
-- for good ('impact.rebuild' and 'contributions.publish' would run again).
CREATE FUNCTION clean_up(p_now timestamptz) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH old AS (SELECT p_now - interval '30 days' AS at),
       a AS (DELETE FROM contexts USING old WHERE expires_at < old.at RETURNING 1),
       b AS (DELETE FROM context_intents USING old WHERE expires_at < old.at RETURNING 1),
       c AS (DELETE FROM confirmations USING old WHERE expires_at < old.at AND status IN ('denied','cancelled') RETURNING 1),
       d AS (DELETE FROM idempotency USING old WHERE created_at < old.at RETURNING 1),
       e AS (DELETE FROM outbox USING old WHERE created_at < old.at AND next_at < old.at AND status = 'done' AND (topic LIKE 'export.%' OR topic LIKE 'receipt%') RETURNING 1)
  SELECT (SELECT count(*) FROM a) + (SELECT count(*) FROM b) + (SELECT count(*) FROM c) + (SELECT count(*) FROM d) + (SELECT count(*) FROM e);
$$;
REVOKE ALL ON FUNCTION clean_up(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clean_up(timestamptz) TO a2a_app;
