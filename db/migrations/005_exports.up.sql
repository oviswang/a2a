CREATE TABLE exports (
  org_id text NOT NULL REFERENCES orgs(id), export_id text NOT NULL, requested_by text NOT NULL, connection_id text NOT NULL,
  scope jsonb NOT NULL, status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','building','ready','blocked','failed','expired')),
  rights_epoch bigint NOT NULL, membership_epoch integer NOT NULL, snapshot_at timestamptz NOT NULL DEFAULT now(),
  versions text[] NOT NULL DEFAULT '{}',        -- exact refs in the package, rechecked at download
  object_key text, package_digest text, size_bytes bigint, stats jsonb NOT NULL DEFAULT '{}', block_reason text,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  PRIMARY KEY (org_id, export_id), FOREIGN KEY (org_id, requested_by) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('exports');
CREATE TABLE download_tickets (
  org_id text NOT NULL, ticket_hash text NOT NULL UNIQUE, export_id text NOT NULL, user_id text NOT NULL,
  expires_at timestamptz NOT NULL, redeemed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, ticket_hash), FOREIGN KEY (org_id, export_id) REFERENCES exports(org_id, export_id)
);
SELECT isolate('download_tickets');
SELECT allow_owner_lookup('download_tickets');
CREATE FUNCTION find_ticket_org(p_hash text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT org_id FROM download_tickets WHERE ticket_hash = p_hash;
$$;
GRANT USAGE ON SCHEMA public TO a2a_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO a2a_app;
-- Functions are executable by PUBLIC by default; narrow that to the runtime role.
DO $$ DECLARE f regprocedure; BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f); EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO a2a_app', f);
  END LOOP;
END $$;
