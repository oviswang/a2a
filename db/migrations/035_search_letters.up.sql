-- Lower case for every alphabet, whatever locale the database was created with: lower() alone knows only A to Z in some of them.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_collation WHERE collname = 'und-x-icu' AND collnamespace = 'pg_catalog'::regnamespace) THEN
    EXECUTE $f$ CREATE FUNCTION folded(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS 'SELECT lower(t COLLATE "und-x-icu") COLLATE "C"' $f$;
  ELSE
    EXECUTE $f$ CREATE FUNCTION folded(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS 'SELECT lower(t) COLLATE "C"' $f$;
  END IF;
END $$;
