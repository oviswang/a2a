-- The service before knows nothing of these tables and runs on this schema, so there is no need to go back. What people keep in them stands nowhere else, so they are only dropped while there is none.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- as in 059
  IF EXISTS (SELECT 1 FROM asset_texts) THEN RAISE 'members keep tables or long texts here; keep this version of the database, the service before runs on it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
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
CREATE OR REPLACE FUNCTION freeze_asset_body() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.org_id,OLD.asset_id,OLD.revision,OLD.kind,OLD.title,OLD.author_id,OLD.author_alias,OLD.scope,OLD.rights,OLD.license_id,OLD.payload,OLD.digest,OLD.applicability,OLD.created_at)
     IS DISTINCT FROM (NEW.org_id,NEW.asset_id,NEW.revision,NEW.kind,NEW.title,NEW.author_id,NEW.author_alias,NEW.scope,NEW.rights,NEW.license_id,NEW.payload,NEW.digest,NEW.applicability,NEW.created_at)
  THEN RAISE EXCEPTION 'asset version body is immutable'; END IF;
  RETURN NEW;
END $$;
DROP TABLE asset_text_changes;
DROP TABLE asset_texts;
