-- Older code has no words for such a decision, and rewriting it as something else would say what nobody said. So none may be left.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- the owner is subject to row level security too, and may read a table whole only this way, see 040
  IF EXISTS (SELECT 1 FROM question_events WHERE outcome = 'decided') THEN RAISE 'questions here were settled by a decision for that one matter; keep this version'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
ALTER TABLE question_events DROP CONSTRAINT question_events_outcome_check,
  ADD CONSTRAINT question_events_outcome_check CHECK (outcome IN ('already_answered', 'other_name', 'condition_corrected', 'conflict', 'no_conclusion'));
ALTER TABLE questions DROP COLUMN asker_read_at, DROP COLUMN market, DROP COLUMN language;
