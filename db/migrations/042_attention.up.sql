-- When a person was last told, while working, what waits for them in one organization: a time and nothing else.
-- It goes with the membership, so whoever deletes an organization has nothing more to think of, and it is in no export.
CREATE TABLE attention_told (
  org_id text NOT NULL, user_id text NOT NULL, told_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);
ALTER TABLE attention_told ENABLE ROW LEVEL SECURITY; ALTER TABLE attention_told FORCE ROW LEVEL SECURITY;
-- Not even a colleague or an owner may know when somebody was at work.
CREATE POLICY self ON attention_told USING (org_id = app_org() AND user_id = app_user()) WITH CHECK (org_id = app_org() AND user_id = app_user());
SELECT allow_backup('attention_told');
GRANT SELECT, INSERT, UPDATE ON attention_told TO a2a_app;

-- Whether this person has read one version before. Asked when they ask for one that was stopped.
CREATE INDEX audit_log_reads ON audit_log (org_id, actor, object_ref) WHERE action = 'asset.read';
