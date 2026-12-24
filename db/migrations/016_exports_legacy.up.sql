-- What the package will contain, fixed when the owner's confirmation is used: exact references,
-- derived evidence and safe exclusion rows. Asset bodies are not copied here. Emptied when the export ends.
ALTER TABLE exports ADD COLUMN frozen jsonb NOT NULL DEFAULT '{}';

-- Is any of these an organization other than the current one? Answers yes or no only. Lets an export
-- stop when content carries another organization's marker, which row level security hides from the job.
CREATE POLICY marker_lookup ON orgs FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION names_other_org(p_ids text[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app_org() IS NOT NULL AND EXISTS (SELECT 1 FROM orgs WHERE id = ANY(p_ids) AND id <> app_org());
$$;
REVOKE ALL ON FUNCTION names_other_org(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION names_other_org(text[]) TO a2a_app;

-- Parts of an old package that could not be mapped without guessing. No operation reads this table:
-- the rows stay private until a person confirms type, rights and source and submits them normally.
CREATE TABLE legacy_items (
  org_id text NOT NULL REFERENCES orgs(id), package_digest text NOT NULL, item text NOT NULL,
  original_kind text NOT NULL, reason text NOT NULL, body jsonb NOT NULL, body_digest text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','discarded')),
  held_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, package_digest, item)
);
SELECT isolate('legacy_items');
