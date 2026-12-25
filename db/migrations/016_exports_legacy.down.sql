DROP TABLE legacy_items;
DROP FUNCTION names_other_org(text[]);
DROP POLICY marker_lookup ON orgs;
ALTER TABLE exports DROP COLUMN frozen;
