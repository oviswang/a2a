-- An issue that mixes two causes can be split. The event itself is never changed: its latest move says where it counts.
CREATE TABLE learning_event_moves (
  org_id text NOT NULL REFERENCES orgs(id), id bigint GENERATED ALWAYS AS IDENTITY,
  source text NOT NULL, event_id text NOT NULL, from_issue text NOT NULL, to_issue text NOT NULL,
  reason text NOT NULL, moved_by text NOT NULL, moved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id), CHECK (from_issue <> to_issue),
  FOREIGN KEY (org_id, source, event_id) REFERENCES learning_events(org_id, source, event_id),
  FOREIGN KEY (org_id, from_issue) REFERENCES issues(org_id, issue_id), FOREIGN KEY (org_id, to_issue) REFERENCES issues(org_id, issue_id)
);
SELECT isolate('learning_event_moves', true);
CREATE INDEX ON learning_event_moves (org_id, source, event_id, id);
CREATE INDEX ON learning_event_moves (org_id, to_issue);
-- Every event with the issue it belongs to now. Runs with the reader's own rights, so row security applies as on the tables.
CREATE VIEW learning_events_now WITH (security_invoker = true) AS
  SELECT e.org_id, e.source, e.event_id, e.digest, e.issue_id, e.attempt_alias, e.detail, e.reported_by, e.created_at FROM learning_events e
  WHERE NOT EXISTS (SELECT 1 FROM learning_event_moves m WHERE m.org_id = e.org_id AND m.source = e.source AND m.event_id = e.event_id)
  UNION ALL
  SELECT e.org_id, e.source, e.event_id, e.digest, m.to_issue, e.attempt_alias, e.detail, e.reported_by, e.created_at
  FROM learning_event_moves m JOIN learning_events e ON e.org_id = m.org_id AND e.source = m.source AND e.event_id = m.event_id
  WHERE NOT EXISTS (SELECT 1 FROM learning_event_moves l WHERE l.org_id = m.org_id AND l.source = m.source AND l.event_id = m.event_id AND l.id > m.id);
GRANT SELECT ON learning_events_now TO a2a_app;
-- What the follow-up of the latest closing found. Null: nobody has looked yet.
ALTER TABLE issues ADD COLUMN follow_up_result text CHECK (follow_up_result IN ('held','recurred','not_observed')),
  ADD COLUMN follow_up_note text, ADD COLUMN followed_up_by text, ADD COLUMN followed_up_at timestamptz;
-- Older proposals keep null in all three: nobody recorded it.
ALTER TABLE submissions
  ADD COLUMN withdraw_reason text CHECK (withdraw_reason IN ('shared_by_mistake')),
  ADD COLUMN confirm_seconds integer CHECK (confirm_seconds >= 0),   -- from opening the preview to the person's approval
  ADD COLUMN content_digest text;                                    -- tells that a refused change is offered again after its text was erased
