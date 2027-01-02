-- Whole tables and long texts that everybody here works by. The version of such an entry fixes its title, its purpose and its rights, and there is only ever one. What stands in it goes on here, under a number that goes up with every change.
-- So a changed cell costs no version, and no lookup gets slower by it.
CREATE TABLE asset_texts (
  org_id text NOT NULL, asset_id text NOT NULL, revision integer NOT NULL,
  body text,                                     -- as it is now: a table as CSV, a long text as Markdown
  row_changes integer[] NOT NULL DEFAULT '{}',   -- for each row or section, the change that last touched it
  row_ids integer[] NOT NULL DEFAULT '{}',       -- for each row of a table, its number: it never changes, so that two rows that read alike are told apart
  change integer NOT NULL DEFAULT 1,
  erased_at timestamptz, erased_by text,
  PRIMARY KEY (org_id, asset_id),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision),
  CHECK ((body IS NULL) = (erased_at IS NOT NULL))
);
SELECT isolate('asset_texts');
-- Who changed it, when and how many rows, for good. Which rows, and from what to what, only as long as a change can be taken back: 90 days, or until the text is erased. Appended, and never altered but for that.
CREATE TABLE asset_text_changes (
  org_id text NOT NULL, asset_id text NOT NULL, change integer NOT NULL,
  by_id text NOT NULL, at timestamptz NOT NULL, count integer NOT NULL,
  rows jsonb,                                    -- [{id, was, now}], or one object where only the codes of the work were set; then count is 0
  undoes integer,                                -- the change that this one took back, so that nobody takes it back a second time
  PRIMARY KEY (org_id, asset_id, change),
  FOREIGN KEY (org_id, asset_id) REFERENCES asset_texts(org_id, asset_id)
);
SELECT isolate('asset_text_changes', true);
GRANT UPDATE (rows) ON asset_text_changes TO a2a_app;
CREATE INDEX asset_text_changes_by ON asset_text_changes (org_id, by_id);
CREATE INDEX asset_text_changes_age ON asset_text_changes (at) WHERE rows IS NOT NULL;
SELECT allow_owner_lookup('asset_text_changes');
-- For what work it is meant is the one thing of such a version that may be set anew: the short codes, and nothing beside them.
CREATE OR REPLACE FUNCTION freeze_asset_body() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.org_id,OLD.asset_id,OLD.revision,OLD.kind,OLD.title,OLD.author_id,OLD.author_alias,OLD.scope,OLD.rights,OLD.license_id,OLD.payload,OLD.digest,OLD.applicability,OLD.created_at)
     IS DISTINCT FROM (NEW.org_id,NEW.asset_id,NEW.revision,NEW.kind,NEW.title,NEW.author_id,NEW.author_alias,NEW.scope,NEW.rights,NEW.license_id,NEW.payload,NEW.digest,
       CASE WHEN NEW.applicability-'task_kinds' = OLD.applicability-'task_kinds' AND EXISTS (SELECT 1 FROM asset_texts t WHERE t.org_id=OLD.org_id AND t.asset_id=OLD.asset_id) THEN OLD.applicability ELSE NEW.applicability END,NEW.created_at)
  THEN RAISE EXCEPTION 'asset version body is immutable'; END IF;
  RETURN NEW;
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
  -- What stood in changed rows, after the time in which a change can be taken back. Who, when and how many stay.
  UPDATE asset_text_changes SET rows = NULL WHERE ctid = ANY(ARRAY(SELECT ctid FROM asset_text_changes WHERE rows IS NOT NULL AND at < p_now - interval '90 days' LIMIT p_most));
  GET DIAGNOSTICS n = ROW_COUNT; total := total + n;
  IF total < p_most THEN INSERT INTO upkeep VALUES ('clean_up', now()) ON CONFLICT (job) DO UPDATE SET finished_at = excluded.finished_at; END IF;
  RETURN total;
END $$;
