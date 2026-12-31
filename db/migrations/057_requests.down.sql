-- The service before knows nothing of these tables and runs on this schema, so there is no need to go back. Dropping them would lose what people asked and promised, so none may be left.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- the owner is subject to row level security too, and may read a table whole only this way, see 040
  IF EXISTS (SELECT 1 FROM requests) THEN RAISE 'members have asked colleagues here; keep this version of the database, the service before runs on it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
ALTER TABLE connections DROP COLUMN chat_asks_at;
ALTER TABLE orgs DROP COLUMN ask_colleagues;
DROP TABLE request_events;
DROP TABLE requests;
