-- A question that a person wants to leave for the organization when there is no method to say something about. It names no version unless the
-- person did, and never counts as use. Who asked is kept for their own answer, for withdrawing and for leaving; no keeper is told.
CREATE TABLE questions (
  org_id text NOT NULL, question_id text NOT NULL, asker_id text NOT NULL,
  task_kind text NOT NULL,                       -- empty once the texts are gone
  audience text NOT NULL CHECK (audience IN ('maintainers', 'owners')),
  about_id text, about_rev integer,
  case_id text NOT NULL,                         -- questions that keepers deal with together; askers never hear of it
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'being_looked_at', 'needs_more', 'answered', 'withdrawn')),
  settled boolean NOT NULL DEFAULT false CHECK (NOT settled OR status = 'answered'),    -- answered with a method; a contradiction or "no conclusion" is not
  handler_id text, version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, question_id),
  CHECK ((about_id IS NULL) = (about_rev IS NULL)),
  FOREIGN KEY (org_id, asker_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, about_id, about_rev) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('questions');
CREATE INDEX questions_asker ON questions (org_id, asker_id);
CREATE INDEX questions_open ON questions (org_id, created_at, question_id) WHERE status <> 'withdrawn' AND NOT settled;

-- What was said and done about it, one line each. Lines stay; the words in them can be erased.
CREATE TABLE question_events (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, question_id text NOT NULL, actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('asked', 'added', 'withdrawn', 'claimed', 'released', 'asked_back', 'merged', 'split', 'answered', 'erased')),
  outcome text CHECK (outcome IN ('already_answered', 'other_name', 'condition_corrected', 'conflict', 'no_conclusion')),
  ref text, text text, at timestamptz NOT NULL,
  PRIMARY KEY (org_id, id),
  CHECK ((action = 'answered') = (outcome IS NOT NULL)),
  FOREIGN KEY (org_id, question_id) REFERENCES questions(org_id, question_id) ON DELETE CASCADE
);
SELECT isolate('question_events', true);
GRANT UPDATE (text) ON question_events TO a2a_app;
CREATE INDEX question_events_of ON question_events (org_id, question_id, id);
