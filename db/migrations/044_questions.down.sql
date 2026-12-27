-- Older code can neither show nor withdraw them, and dropping them would lose what people asked. So none may be left; ORG_LEARNING=off stops new ones without this.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- the owner is subject to row level security too, and may read a table whole only this way, see 040
  IF EXISTS (SELECT 1 FROM questions) THEN RAISE 'members have left questions here; keep this version, or set ORG_LEARNING=off to stop new ones'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
DROP TABLE question_events;
DROP TABLE questions;
