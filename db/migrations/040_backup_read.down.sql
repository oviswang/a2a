CREATE OR REPLACE FUNCTION isolate(tbl regclass, append_only boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('CREATE POLICY org_scope ON %s USING (org_id = app_org()) WITH CHECK (org_id = app_org())', tbl);
  IF append_only THEN EXECUTE format('GRANT SELECT, INSERT ON %s TO a2a_app', tbl);
  ELSE EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO a2a_app', tbl); END IF;
END $$;
-- then: one table at a time, as on the way up
DO $$ DECLARE t regclass; BEGIN
  FOR t IN SELECT polrelid FROM pg_policy WHERE polname = 'backup_read' LOOP EXECUTE format('DROP POLICY backup_read ON %s', t); COMMIT; END LOOP;
END $$;
-- then: nothing uses it any more
DROP FUNCTION IF EXISTS allow_backup(regclass);
