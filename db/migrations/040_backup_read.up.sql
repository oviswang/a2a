-- A backup without touching the tables. Under FORCE the owner sees almost nothing, so until now every copy lifted FORCE
-- from all tables and put it back: a lock on everything twice, and tables left without it when the copy was cut off.
-- Now the owner may read a table whole, but only in a connection that logged in as the owner and said that it is a copy.
-- Never inside a SECURITY DEFINER function, where the session is the service's, and never as a2a_app: it is not the owner.
CREATE OR REPLACE FUNCTION allow_backup(tbl regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = tbl AND polname = 'backup_read') THEN RETURN; END IF;
  EXECUTE format('CREATE POLICY backup_read ON %s FOR SELECT TO CURRENT_USER USING ((SELECT session_user = current_user AND current_setting(''a2a.backup'', true) = ''on''))', tbl);
END $$;

-- Every table isolated from now on allows it as well. A table that is closed in another way has to call allow_backup() itself.
CREATE OR REPLACE FUNCTION isolate(tbl regclass, append_only boolean DEFAULT false) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('CREATE POLICY org_scope ON %s USING (org_id = app_org()) WITH CHECK (org_id = app_org())', tbl);
  PERFORM allow_backup(tbl);
  IF append_only THEN EXECUTE format('GRANT SELECT, INSERT ON %s TO a2a_app', tbl);
  ELSE EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO a2a_app', tbl); END IF;
END $$;

-- then: one table at a time, each let go before the next. All at once would wait for running requests while they wait for it.
-- FORCE as well: a copy that was cut off before this may have left it lifted.
DO $$ DECLARE t regclass; BEGIN
  FOR t IN SELECT oid FROM pg_class c WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relrowsecurity
      AND NOT (relforcerowsecurity AND EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = c.oid AND polname = 'backup_read')) ORDER BY relname LOOP
    PERFORM allow_backup(t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    COMMIT;
  END LOOP;
END $$;
