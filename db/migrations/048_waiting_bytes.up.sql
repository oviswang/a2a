-- What waits for a yes, and what is kept so that a repeated call gets the same answer, belongs to one person: the org as such does not see these rows,
-- so org_stored_bytes() left them out. This adds their size for the current org, and nothing else of them.
CREATE FUNCTION org_waiting_bytes() RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT ((SELECT coalesce(sum(pg_column_size(c.*)), 0) FROM confirmations c WHERE c.org_id = app_org())
    + (SELECT coalesce(sum(pg_column_size(i.*)), 0) FROM idempotency i WHERE i.org_id = app_org()))::bigint;
$$;
CREATE OR REPLACE FUNCTION org_stored_bytes() RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE t regclass; n bigint; total bigint := 0;
BEGIN
  FOR t IN SELECT c.oid::regclass FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
           WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND c.relname NOT IN ('confirmations', 'idempotency') LOOP
    EXECUTE format('SELECT coalesce(sum(pg_column_size(t.*)), 0) FROM %s t WHERE org_id = app_org()', t) INTO n;
    total := total + n;
  END LOOP;
  RETURN total + org_waiting_bytes() + (SELECT coalesce(sum(size_bytes), 0) FROM exports WHERE org_id = app_org() AND object_key IS NOT NULL);
END $$;
REVOKE ALL ON FUNCTION org_waiting_bytes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_waiting_bytes() TO a2a_app;
