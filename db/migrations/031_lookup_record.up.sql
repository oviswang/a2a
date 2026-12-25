-- Every time a person agreed that a client may look things up by itself, or took it back. The column on connections only holds how it is now.
CREATE TABLE lookup_agreements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL, connection_id text NOT NULL, agreed boolean NOT NULL, at timestamptz NOT NULL,
  FOREIGN KEY (connection_id, user_id) REFERENCES connections(id, user_id)
);
INSERT INTO lookup_agreements(user_id, connection_id, agreed, at) SELECT user_id, id, true, auto_lookup_at FROM connections WHERE auto_lookup_at IS NOT NULL ORDER BY auto_lookup_at;
CREATE INDEX ON lookup_agreements(connection_id);
ALTER TABLE lookup_agreements ENABLE ROW LEVEL SECURITY; ALTER TABLE lookup_agreements FORCE ROW LEVEL SECURITY;
CREATE POLICY self ON lookup_agreements USING (user_id = app_user()) WITH CHECK (user_id = app_user());
GRANT SELECT, INSERT ON lookup_agreements TO a2a_app;      -- a record is never changed

-- The verified address of whoever invites. Names of people and organizations can be chosen freely, so they do not tell two invitations apart.
ALTER TABLE invitations ADD COLUMN inviter_email text;
