-- Identity and isolation. Every org-scoped table carries org_id, a composite key that
-- includes it, and FORCED row level security. The runtime role is a2a_app: it owns
-- nothing and cannot bypass policies.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='a2a_app') THEN
    CREATE ROLE a2a_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;
GRANT a2a_app TO CURRENT_USER;

-- Scope of the current transaction, set only by packages/domain/core/db.ts.
CREATE FUNCTION app_org()   RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org',   true),'') $$;
CREATE FUNCTION app_user()  RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user',  true),'') $$;
CREATE FUNCTION app_email() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.email', true),'') $$;

-- Isolate one table by organization. Later migrations call this for every org table.
CREATE FUNCTION isolate(tbl regclass, append_only boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('CREATE POLICY org_scope ON %s USING (org_id = app_org()) WITH CHECK (org_id = app_org())', tbl);
  IF append_only THEN EXECUTE format('GRANT SELECT, INSERT ON %s TO a2a_app', tbl);
  ELSE EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO a2a_app', tbl); END IF;
END $$;

-- The five SECURITY DEFINER lookups below run as the table owner, which FORCE also subjects to
-- policies. This gives the owner, and never a2a_app, a policy on just the tables they read.
CREATE FUNCTION allow_owner_lookup(tbl regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN EXECUTE format('CREATE POLICY owner_lookup ON %s TO CURRENT_USER USING (true) WITH CHECK (true)', tbl); END $$;

CREATE TABLE users (
  id text PRIMARY KEY,
  issuer text NOT NULL,
  subject text NOT NULL,
  alias text NOT NULL,
  verified_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);
ALTER TABLE users ENABLE ROW LEVEL SECURITY; ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY self ON users USING (id = app_user()) WITH CHECK (id = app_user());
GRANT SELECT, INSERT, UPDATE ON users TO a2a_app;

CREATE TABLE orgs (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_by text NOT NULL REFERENCES users(id),
  rights_epoch bigint NOT NULL DEFAULT 1,      -- bumped by any change that narrows rights
  writes_paused boolean NOT NULL DEFAULT false,
  exports_paused boolean NOT NULL DEFAULT false,
  connectors_paused boolean NOT NULL DEFAULT false,
  auto_archive boolean NOT NULL DEFAULT false,
  auto_suggest boolean NOT NULL DEFAULT false,
  background_notices boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  org_id text NOT NULL REFERENCES orgs(id),
  user_id text NOT NULL REFERENCES users(id),
  alias text NOT NULL,
  permissions text[] NOT NULL DEFAULT '{member}' CHECK (permissions <@ ARRAY['member','maintainer','owner'] AND 'member' = ANY(permissions)),
  epoch integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','left','removed')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  PRIMARY KEY (org_id, user_id),
  UNIQUE (org_id, alias)
);
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY; ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
-- Inside an org you see that org's members; outside one you see only your own rows.
CREATE POLICY own_or_org ON memberships
  USING (org_id = app_org() OR (app_org() IS NULL AND user_id = app_user()))
  WITH CHECK (org_id = app_org());
GRANT SELECT, INSERT, UPDATE ON memberships TO a2a_app;

ALTER TABLE orgs ENABLE ROW LEVEL SECURITY; ALTER TABLE orgs FORCE ROW LEVEL SECURITY;
CREATE POLICY visible ON orgs USING (id = app_org() OR (app_org() IS NULL AND EXISTS
  (SELECT 1 FROM memberships m WHERE m.org_id = orgs.id AND m.user_id = app_user() AND m.status = 'active')))
  WITH CHECK (id = app_org());
GRANT SELECT, INSERT, UPDATE ON orgs TO a2a_app;

-- One authorization of one client by one person. Revoking it bumps epoch.
CREATE TABLE connections (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  client_id text NOT NULL,                      -- OAuth client registration
  grant_id text UNIQUE,                         -- OAuth grant backing this connection
  client_kind text NOT NULL CHECK (client_kind IN ('claude_code','codex','muse','cursor','chatgpt','other')),
  mode text NOT NULL CHECK (mode IN ('session','single_org')),
  bound_org text REFERENCES orgs(id),           -- single_org mode only, chosen on the trusted page
  bound_membership_epoch integer,
  scopes text[] NOT NULL DEFAULT '{}',
  epoch integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (id, user_id),
  CHECK (mode = 'single_org' OR bound_org IS NULL)
);
ALTER TABLE connections ENABLE ROW LEVEL SECURITY; ALTER TABLE connections FORCE ROW LEVEL SECURITY;
CREATE POLICY self ON connections USING (user_id = app_user()) WITH CHECK (user_id = app_user());
GRANT SELECT, INSERT, UPDATE ON connections TO a2a_app;

CREATE TABLE invitations (
  org_id text NOT NULL REFERENCES orgs(id),
  invitation_id text NOT NULL UNIQUE,
  org_name text NOT NULL,
  inviter_alias text NOT NULL,
  target_user text REFERENCES users(id),
  target_email text CHECK (target_email = lower(target_email)),
  permissions text[] NOT NULL DEFAULT '{member}' CHECK (permissions <@ ARRAY['member','maintainer','owner'] AND 'member' = ANY(permissions)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','revoked')),
  expires_at timestamptz NOT NULL,
  redeemed_by text REFERENCES users(id),
  redeemed_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, invitation_id),
  CHECK (num_nonnulls(target_user, target_email) = 1)
);
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY; ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON invitations USING (org_id = app_org()) WITH CHECK (org_id = app_org());
CREATE POLICY addressee ON invitations FOR SELECT USING (app_org() IS NULL AND (target_user = app_user() OR target_email = app_email()));
GRANT SELECT, INSERT, UPDATE ON invitations TO a2a_app;

-- A person binds one session of one connection to one org. Only token hashes are stored.
CREATE TABLE context_intents (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  connection_id text NOT NULL,
  org_id text NOT NULL REFERENCES orgs(id),
  challenge text NOT NULL,                      -- S256 of a verifier held only by the local adapter
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','redeemed')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (connection_id, user_id) REFERENCES connections(id, user_id)
);
CREATE TABLE contexts (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  connection_id text NOT NULL,
  user_id text NOT NULL,
  org_id text NOT NULL,
  connection_epoch integer NOT NULL,
  membership_epoch integer NOT NULL,
  channel text NOT NULL CHECK (channel IN ('adapter')),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (connection_id, user_id) REFERENCES connections(id, user_id),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id)
);
ALTER TABLE context_intents ENABLE ROW LEVEL SECURITY; ALTER TABLE context_intents FORCE ROW LEVEL SECURITY;
ALTER TABLE contexts ENABLE ROW LEVEL SECURITY; ALTER TABLE contexts FORCE ROW LEVEL SECURITY;
CREATE POLICY self ON context_intents USING (user_id = app_user()) WITH CHECK (user_id = app_user());
CREATE POLICY self ON contexts USING (user_id = app_user()) WITH CHECK (user_id = app_user());
GRANT SELECT, INSERT, UPDATE ON context_intents, contexts TO a2a_app;

-- Browser session for the trusted pages, and storage for the OAuth server.
CREATE TABLE web_sessions (
  token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), csrf text NOT NULL,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE oauth_store (
  model text NOT NULL, id text NOT NULL, payload jsonb NOT NULL, grant_id text, uid text, user_code text,
  consumed_at timestamptz, expires_at timestamptz, PRIMARY KEY (model, id)
);
CREATE INDEX ON oauth_store (grant_id); CREATE INDEX ON oauth_store (model, uid);
GRANT SELECT, INSERT, UPDATE, DELETE ON web_sessions, oauth_store TO a2a_app;

SELECT allow_owner_lookup('users'), allow_owner_lookup('connections');

-- Lookups that must happen before a user or org scope exists. Each returns one row by an
-- unguessable or issuer-bound key, so it cannot enumerate anything.
CREATE FUNCTION upsert_user(p_id text, p_issuer text, p_subject text, p_alias text, p_email text)
RETURNS users LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO users(id, issuer, subject, alias, verified_email) VALUES (p_id, p_issuer, p_subject, p_alias, lower(p_email))
  ON CONFLICT (issuer, subject) DO UPDATE SET verified_email = excluded.verified_email RETURNING *;
$$;
CREATE FUNCTION find_connection(p_id text) RETURNS connections LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT * FROM connections WHERE id = p_id;
$$;
CREATE FUNCTION find_connection_by_grant(p_grant text) RETURNS connections LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT * FROM connections WHERE grant_id = p_grant;
$$;
