-- The service before runs on this schema. What people said about their old work, and that a stop does not concern it, would be gone without a trace. So none of it may be left.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- the owner is subject to row level security too, and may read a table whole only this way, see 040
  IF EXISTS (SELECT 1 FROM use_rechecks WHERE stop_id IS NOT NULL) OR EXISTS (SELECT 1 FROM version_stops WHERE past_work IS NOT NULL) THEN RAISE 'old work was looked at again here after a version was stopped, or somebody said whether it is concerned; keep this version of the database, the service before runs on it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
DROP INDEX use_rechecks_of_stop;
ALTER TABLE use_rechecks DROP CONSTRAINT use_rechecks_stop, DROP CONSTRAINT use_rechecks_about, DROP COLUMN against, DROP COLUMN stop_id, ALTER COLUMN issue_id SET NOT NULL;
ALTER TABLE version_stops DROP COLUMN past_work;
