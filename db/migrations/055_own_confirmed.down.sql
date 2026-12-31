ALTER TABLE submissions DROP COLUMN approval_first;
ALTER TABLE asset_versions DROP CONSTRAINT confirmed_in_use, DROP COLUMN confirmed_by;
