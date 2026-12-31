-- Which language and which market a question is about, where the person said so. An answer has to hold for them. They go together with the text.
ALTER TABLE questions ADD COLUMN language text, ADD COLUMN market text;
-- Up to which moment whoever asked has looked at what became of it. What was answered before this column was there counts as read; a new question has never been looked at.
ALTER TABLE questions ADD COLUMN asker_read_at timestamptz DEFAULT now();
ALTER TABLE questions ALTER COLUMN asker_read_at DROP DEFAULT;
-- Somebody who deals with it settled this one matter in words. It is no method and no rule. Kept as an answer without a method, which it is, so that the service before can still show it with its text.
ALTER TABLE question_events ADD COLUMN this_matter_only boolean NOT NULL DEFAULT false, ADD CONSTRAINT question_events_this_matter_only CHECK (NOT this_matter_only OR (outcome = 'no_conclusion' AND ref IS NULL));
-- The text of the answer is that of the version it names, kept for whoever asked. Whoever deals with questions reads it only while they may read that version.
ALTER TABLE question_events ADD COLUMN from_version boolean NOT NULL DEFAULT false, ADD CONSTRAINT question_events_from_version CHECK (NOT from_version OR ref IS NOT NULL);
