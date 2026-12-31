-- Which language and which market a question is about, where the person said so. An answer has to hold for them. They go together with the text.
ALTER TABLE questions ADD COLUMN language text, ADD COLUMN market text;
-- When whoever asked last looked at what became of it. What was answered before this column was there counts as read; a new question has never been looked at.
ALTER TABLE questions ADD COLUMN asker_read_at timestamptz DEFAULT now();
ALTER TABLE questions ALTER COLUMN asker_read_at DROP DEFAULT;
-- decided: somebody who deals with it settled this one matter in words. It is no method and no rule.
ALTER TABLE question_events DROP CONSTRAINT question_events_outcome_check,
  ADD CONSTRAINT question_events_outcome_check CHECK (outcome IN ('already_answered', 'other_name', 'condition_corrected', 'conflict', 'no_conclusion', 'decided'));
