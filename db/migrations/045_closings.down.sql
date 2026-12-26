-- Both hold what nothing else does. Older service code runs with them in place, so there is no need to take them back once they are in use.
DO $$ BEGIN
  PERFORM set_config('a2a.backup', 'on', true);    -- see 044
  IF EXISTS (SELECT 1 FROM issue_closings) OR EXISTS (SELECT 1 FROM use_rechecks) THEN RAISE 'issues were opened again or old work was looked at again here; keep this migration, older code runs with it'; END IF;
  PERFORM set_config('a2a.backup', '', true);
END $$;
DROP TABLE use_rechecks;
DROP TRIGGER closing ON issues;
DROP FUNCTION keep_closing();
DROP TABLE issue_closings;
