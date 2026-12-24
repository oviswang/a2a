-- Confirmation, idempotency, audit, outbox, and immutable asset versions.
CREATE TABLE confirmations (
  id text PRIMARY KEY,
  org_id text REFERENCES orgs(id),               -- null for personal actions such as create_org
  user_id text NOT NULL,
  connection_id text NOT NULL,
  connection_epoch integer NOT NULL,
  membership_epoch integer,
  action text NOT NULL,
  payload jsonb,                                 -- erased on cancel, denial and expiry
  preview jsonb,
  digest text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','denied','cancelled','consumed')),
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (connection_id, user_id) REFERENCES connections(id, user_id)
);
ALTER TABLE confirmations ENABLE ROW LEVEL SECURITY; ALTER TABLE confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY self ON confirmations USING (user_id = app_user()) WITH CHECK (user_id = app_user());
GRANT SELECT, INSERT, UPDATE ON confirmations TO a2a_app;

CREATE TABLE idempotency (
  org_id text NOT NULL,                          -- '' for personal operations
  actor text NOT NULL, client text NOT NULL, operation text NOT NULL, key text NOT NULL,
  digest text NOT NULL, response jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, actor, client, operation, key)
);
ALTER TABLE idempotency ENABLE ROW LEVEL SECURITY; ALTER TABLE idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY own_scope ON idempotency USING (actor = app_user() AND org_id = coalesce(app_org(),'')) WITH CHECK (actor = app_user() AND org_id = coalesce(app_org(),''));
GRANT SELECT, INSERT, UPDATE ON idempotency TO a2a_app;

-- Never stores content, private paths or tokens; see core/audit.ts.
CREATE TABLE audit_log (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, actor text NOT NULL, connection_id text,
  action text NOT NULL, object_ref text, request_id text, detail jsonb NOT NULL DEFAULT '{}', at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id)
);
SELECT isolate('audit_log', true);

CREATE TABLE outbox (
  org_id text NOT NULL REFERENCES orgs(id), id bigint GENERATED ALWAYS AS IDENTITY,
  topic text NOT NULL, event_key text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','done','manual_review','cancelled')),
  attempts integer NOT NULL DEFAULT 0, next_at timestamptz NOT NULL DEFAULT now(), last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, id), UNIQUE (org_id, topic, event_key)
);
SELECT isolate('outbox');
SELECT allow_owner_lookup('outbox');
-- Lets the worker learn which orgs have due work, and nothing else about them.
CREATE FUNCTION orgs_with_due_work() RETURNS SETOF text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT org_id FROM outbox WHERE status = 'queued' AND next_at <= now();
$$;

CREATE TABLE org_usage (
  org_id text NOT NULL REFERENCES orgs(id), bucket text NOT NULL, window_start timestamptz NOT NULL, used bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, bucket, window_start)
);
SELECT isolate('org_usage');

CREATE TABLE licenses (
  org_id text NOT NULL REFERENCES orgs(id), license_id text NOT NULL,
  label text NOT NULL,                           -- becomes "rights" in exports
  purposes text[] NOT NULL DEFAULT '{}',
  can_read boolean NOT NULL DEFAULT false, can_modify boolean NOT NULL DEFAULT false,
  can_download boolean NOT NULL DEFAULT false, can_export boolean NOT NULL DEFAULT false,
  valid_from timestamptz NOT NULL DEFAULT now(), valid_until timestamptz,
  epoch integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, license_id)
);
SELECT isolate('licenses');

-- Every versioned thing registers here so links can have real composite foreign keys.
CREATE TABLE nodes (
  org_id text NOT NULL REFERENCES orgs(id),
  node_type text NOT NULL CHECK (node_type IN ('asset','capability','delivery')),
  node_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  PRIMARY KEY (org_id, node_type, node_id, revision)
);
SELECT isolate('nodes', true);

CREATE TABLE assets (
  org_id text NOT NULL REFERENCES orgs(id), asset_id text NOT NULL CHECK (asset_id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  kind text NOT NULL CHECK (kind IN ('knowledge','skill','workflow','judgment','success','failure','decision','outcome','resource','learning')),
  maintainer_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, asset_id), UNIQUE (org_id, asset_id, kind),
  FOREIGN KEY (org_id, maintainer_id) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('assets');

CREATE TABLE submissions (
  org_id text NOT NULL REFERENCES orgs(id), submission_id text NOT NULL,
  submitter_id text NOT NULL, reviewer_id text,  -- null: any maintainer may resolve it
  purpose text NOT NULL CHECK (purpose IN ('share','change')),
  asset_id text NOT NULL, kind text NOT NULL, base_revision integer NOT NULL DEFAULT 0,
  content jsonb,                                 -- title, payload, details, applicability; erased when rejected
  audience text NOT NULL CHECK (audience IN ('org','restricted')),
  license_id text NOT NULL, export_allowed boolean NOT NULL DEFAULT false,
  digest text NOT NULL, confirmation_id text NOT NULL UNIQUE,
  source_ref text, regression_refs text[] NOT NULL DEFAULT '{}', rollback_ref text,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','returned','rejected','withdrawn')),
  reason text, version integer NOT NULL DEFAULT 1, result_revision integer,
  submitted_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz, resolved_by text,
  PRIMARY KEY (org_id, submission_id),
  FOREIGN KEY (org_id, submitter_id) REFERENCES memberships(org_id, user_id),
  FOREIGN KEY (org_id, license_id) REFERENCES licenses(org_id, license_id)
);
SELECT isolate('submissions');

CREATE TABLE asset_versions (
  org_id text NOT NULL, asset_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1), kind text NOT NULL,
  title text NOT NULL, author_id text NOT NULL, author_alias text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('org','restricted')),
  rights text NOT NULL, license_id text NOT NULL, export_allowed boolean NOT NULL DEFAULT false,
  payload jsonb NOT NULL, digest text NOT NULL,
  applicability jsonb NOT NULL DEFAULT '{}',     -- {task_kinds, languages, markets}
  provenance text NOT NULL DEFAULT 'recorded' CHECK (provenance IN ('recorded','unverified')),
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('draft','candidate','verified','suspended','retired')),
  submission_id text, base_revision integer,
  created_at timestamptz NOT NULL DEFAULT now(), verified_at timestamptz, revalidate_at timestamptz,
  PRIMARY KEY (org_id, asset_id, revision),
  FOREIGN KEY (org_id, asset_id, kind) REFERENCES assets(org_id, asset_id, kind),
  FOREIGN KEY (org_id, license_id) REFERENCES licenses(org_id, license_id),
  FOREIGN KEY (org_id, author_id) REFERENCES memberships(org_id, user_id),
  UNIQUE (org_id, submission_id)
);
SELECT isolate('asset_versions');

CREATE TABLE asset_details (
  org_id text NOT NULL, asset_id text NOT NULL, revision integer NOT NULL, details jsonb NOT NULL,
  PRIMARY KEY (org_id, asset_id, revision),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('asset_details', true);

-- Body columns never change once written. Only lifecycle columns may.
CREATE FUNCTION freeze_asset_body() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.org_id,OLD.asset_id,OLD.revision,OLD.kind,OLD.title,OLD.author_id,OLD.author_alias,OLD.scope,OLD.rights,OLD.license_id,OLD.payload,OLD.digest,OLD.applicability,OLD.created_at)
     IS DISTINCT FROM (NEW.org_id,NEW.asset_id,NEW.revision,NEW.kind,NEW.title,NEW.author_id,NEW.author_alias,NEW.scope,NEW.rights,NEW.license_id,NEW.payload,NEW.digest,NEW.applicability,NEW.created_at)
  THEN RAISE EXCEPTION 'asset version body is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freeze_body BEFORE UPDATE ON asset_versions FOR EACH ROW EXECUTE FUNCTION freeze_asset_body();
REVOKE DELETE ON asset_versions FROM a2a_app;

CREATE FUNCTION register_node() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO nodes(org_id, node_type, node_id, revision)
  VALUES (NEW.org_id, TG_ARGV[0], CASE TG_ARGV[0] WHEN 'asset' THEN to_jsonb(NEW)->>'asset_id' WHEN 'capability' THEN to_jsonb(NEW)->>'capability_id' ELSE to_jsonb(NEW)->>'delivery_variant_id' END, NEW.revision);
  RETURN NEW;
END $$;
CREATE TRIGGER node AFTER INSERT ON asset_versions FOR EACH ROW EXECUTE FUNCTION register_node('asset');

-- Per-person access to restricted versions, and to candidates under review.
CREATE TABLE grants (
  org_id text NOT NULL, grant_id text NOT NULL, asset_id text NOT NULL, revision integer, -- null: all revisions
  user_id text NOT NULL, actions text[] NOT NULL CHECK (actions <@ ARRAY['read','download','review']),
  purpose text NOT NULL, valid_until timestamptz, epoch integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, grant_id),
  FOREIGN KEY (org_id, asset_id) REFERENCES assets(org_id, asset_id),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('grants');
