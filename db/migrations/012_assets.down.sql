DROP INDEX submissions_org_id_status_submitted_at_idx;
ALTER TABLE submissions DROP COLUMN flags, DROP COLUMN corrected_kind;
