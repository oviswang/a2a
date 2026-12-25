-- A preview may quote restricted text. It is shown again only while no right in the org has narrowed.
ALTER TABLE confirmations ADD COLUMN rights_epoch bigint;

-- The service refuses to start on a database that is missing migrations. Names and digests only.
GRANT SELECT ON schema_migrations TO a2a_app;

-- Bytes the current org holds, in every table that carries org_id, now and later. Runs with the caller's rights.
CREATE FUNCTION org_stored_bytes() RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE t regclass; n bigint; total bigint := 0;
BEGIN
  FOR t IN SELECT c.oid::regclass FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
           WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace LOOP
    EXECUTE format('SELECT coalesce(sum(pg_column_size(t.*)), 0) FROM %s t WHERE org_id = app_org()', t) INTO n;
    total := total + n;
  END LOOP;
  RETURN total + (SELECT coalesce(sum(size_bytes), 0) FROM exports WHERE org_id = app_org() AND object_key IS NOT NULL);
END $$;
