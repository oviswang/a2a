-- The service before runs on this schema and shows such a decision as an answer without a method. Without the column nobody could tell the two apart any more. So none may be left.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- the owner is subject to row level security too, and may read a table whole only this way, see 040
  IF EXISTS (SELECT 1 FROM question_events WHERE this_matter_only) THEN RAISE 'questions here were settled by a decision for that one matter; keep this version of the database, the service before runs on it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
ALTER TABLE question_events DROP COLUMN this_matter_only, DROP COLUMN from_version;    -- with their checks
ALTER TABLE questions DROP COLUMN asker_read_at, DROP COLUMN market, DROP COLUMN language;
