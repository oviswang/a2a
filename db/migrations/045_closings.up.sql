-- What was concluded when an issue was closed, kept when it is opened again. Nothing of closings that were overwritten before this is made up.
CREATE TABLE issue_closings (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, issue_id text NOT NULL,
  resolution text, fixed_ref text, regression_refs text[] NOT NULL DEFAULT '{}', closed_by text,
  closed_at timestamptz,                         -- null: a contradiction settled before this migration, when nobody wrote it down
  follow_up_result text, follow_up_note text, reopened_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, id), FOREIGN KEY (org_id, issue_id) REFERENCES issues(org_id, issue_id)
);
SELECT isolate('issue_closings', true);
CREATE INDEX issue_closings_of ON issue_closings (org_id, issue_id, id);
-- In the database, so that every way of closing and opening does it, older service code included.
CREATE FUNCTION keep_closing() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'closed' THEN
    -- Settling a contradiction does not say when. Without a new date the one of the closing before would stand there.
    IF NEW.closed_at IS NOT DISTINCT FROM OLD.closed_at THEN NEW.closed_at := NEW.updated_at; END IF;
  ELSIF OLD.status = 'closed' THEN
    -- The follow-up that opens it again is written in the same step, so it is read from the new row.
    INSERT INTO issue_closings(org_id, issue_id, resolution, fixed_ref, regression_refs, closed_by, closed_at, follow_up_result, follow_up_note, reopened_at)
    VALUES (OLD.org_id, OLD.issue_id, OLD.resolution, OLD.fixed_ref, OLD.regression_refs, OLD.closed_by, OLD.closed_at, NEW.follow_up_result, NEW.follow_up_note, NEW.updated_at);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER closing BEFORE UPDATE OF status ON issues FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION keep_closing();

-- What a person found when they looked at old work again: their own word and no evidence. One line for each correction it is about; a later closing asks again.
CREATE TABLE use_rechecks (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, use_id text NOT NULL, issue_id text NOT NULL,
  closed_at timestamptz NOT NULL,                -- which closing of the issue it answers
  result text NOT NULL CHECK (result IN ('no_impact', 'corrected', 'cannot_tell')),
  note text,                                     -- null once its author has left
  at timestamptz NOT NULL,
  PRIMARY KEY (org_id, id), FOREIGN KEY (org_id, use_id) REFERENCES uses(org_id, use_id), FOREIGN KEY (org_id, issue_id) REFERENCES issues(org_id, issue_id)
);
SELECT isolate('use_rechecks', true);
GRANT UPDATE (note) ON use_rechecks TO a2a_app;
CREATE INDEX use_rechecks_of ON use_rechecks (org_id, use_id, issue_id, id);
