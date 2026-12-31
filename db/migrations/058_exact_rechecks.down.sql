-- The service before runs on this schema. Without the columns nobody could tell any more which correction an answer was about, and the days that people named would be gone. So none of these answers may be left.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- the owner is subject to row level security too, and may read a table whole only this way, see 040
  IF EXISTS (SELECT 1 FROM use_rechecks WHERE closing IS NOT NULL) THEN RAISE 'old work was looked at again here, with the exact corrections; keep this version of the database, the service before runs on it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
ALTER TABLE use_rechecks DROP COLUMN fix_usable, DROP COLUMN look_again, DROP COLUMN answer_id, DROP COLUMN closing;    -- with their checks
