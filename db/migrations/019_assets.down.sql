DROP TRIGGER superseded ON asset_versions;
DROP FUNCTION note_superseded();
ALTER TABLE submissions DROP COLUMN member_since;
