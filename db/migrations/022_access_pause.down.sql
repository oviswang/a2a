-- Older code does not know this pause and would let everybody in, also those removed after the backup. So it has to be over first.
DO $$ DECLARE o text; BEGIN
  FOR o IN SELECT id FROM orgs LOOP                -- the owner is subject to row level security too, so look org by org
    PERFORM set_config('app.org', o, true);
    IF (SELECT access_paused FROM orgs WHERE id = o) THEN RAISE 'members and rights of % are still being checked after a restore; its owner ends that with set_org_controls', o; END IF;
  END LOOP;
  PERFORM set_config('app.org', '', true);
END $$;
ALTER TABLE orgs DROP COLUMN access_paused;
