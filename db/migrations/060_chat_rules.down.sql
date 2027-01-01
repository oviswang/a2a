-- The service before knows nothing of this column or this table and runs on this schema, so there is no need to go back. Without the column these are confirmed on a page again; the three agreements from before stay.
-- Without the table nobody can see any more which of them an agent recorded, so it is only dropped while it is empty.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- as in 059
  IF EXISTS (SELECT 1 FROM chat_decisions) THEN RAISE 'agents recorded here what people decided in a conversation; keep this version of the database, the service before runs on it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
DROP TABLE chat_decisions;
ALTER TABLE connections DROP COLUMN chat_rules_at;
