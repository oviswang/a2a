-- Rollback of 004_events.up.sql. Run only after writes and queues are stopped (see reports/rollback.md).
DROP FUNCTION IF EXISTS find_connector CASCADE;
DROP TABLE IF EXISTS contribution_snapshots CASCADE;
DROP TABLE IF EXISTS contribution_preferences CASCADE;
DROP TABLE IF EXISTS opportunity_results CASCADE;
DROP TABLE IF EXISTS opportunities CASCADE;
DROP TABLE IF EXISTS experiments CASCADE;
DROP TABLE IF EXISTS observations CASCADE;
DROP TABLE IF EXISTS batches CASCADE;
DROP TABLE IF EXISTS imports CASCADE;
DROP TABLE IF EXISTS use_delivery_links CASCADE;
DROP TABLE IF EXISTS delivery_current CASCADE;
DROP TABLE IF EXISTS receipt_events CASCADE;
DROP TABLE IF EXISTS connector_grants CASCADE;
DROP TABLE IF EXISTS learning_events CASCADE;
DROP TABLE IF EXISTS issues CASCADE;
DROP TABLE IF EXISTS feedback CASCADE;
DROP TABLE IF EXISTS uses CASCADE;
