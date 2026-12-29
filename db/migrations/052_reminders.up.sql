-- What a recurring look that a person set up in their own agent has told them already, so that it says only what is new; and that they were asked once whether they want one.
-- The service itself reminds nobody. It goes with the membership and is in no export.
CREATE TABLE reminders (
  org_id text NOT NULL, user_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('morning','weekly')),
  offered_at timestamptz NOT NULL, seen text[],
  PRIMARY KEY (org_id, user_id, kind),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);
ALTER TABLE reminders ENABLE ROW LEVEL SECURITY; ALTER TABLE reminders FORCE ROW LEVEL SECURITY;
-- Not even a colleague or an owner may know whether somebody has one.
CREATE POLICY self ON reminders USING (org_id = app_org() AND user_id = app_user()) WITH CHECK (org_id = app_org() AND user_id = app_user());
SELECT allow_backup('reminders');
GRANT SELECT, INSERT, UPDATE ON reminders TO a2a_app;
