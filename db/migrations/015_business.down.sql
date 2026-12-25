-- Rollback of 015_business.up.sql. Run only after writes and queues are stopped (see reports/rollback.md).
DROP TABLE IF EXISTS contribution_notices CASCADE;
DROP TABLE IF EXISTS pilot_costs CASCADE;
DROP TABLE IF EXISTS batch_deliveries CASCADE;
ALTER TABLE connector_grants DROP COLUMN IF EXISTS inactive_since, DROP COLUMN IF EXISTS revealed_version;
DROP INDEX IF EXISTS uses_delivery;
DROP INDEX IF EXISTS receipt_events_delivery;
ALTER TABLE receipt_events DROP COLUMN IF EXISTS seq;
