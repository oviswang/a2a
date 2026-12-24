-- Rollback of 003_capability.up.sql. Run only after writes and queues are stopped (see reports/rollback.md).
DROP TABLE IF EXISTS adaptation_state CASCADE;
DROP TABLE IF EXISTS adaptation_decisions CASCADE;
DROP TABLE IF EXISTS eval_runs CASCADE;
DROP TABLE IF EXISTS eval_plans CASCADE;
DROP TABLE IF EXISTS default_events CASCADE;
DROP TABLE IF EXISTS defaults CASCADE;
DROP TABLE IF EXISTS adjudications CASCADE;
DROP TABLE IF EXISTS reviews CASCADE;
DROP TABLE IF EXISTS environments CASCADE;
DROP TABLE IF EXISTS impact CASCADE;
DROP TABLE IF EXISTS links CASCADE;
DROP TABLE IF EXISTS delivery_versions CASCADE;
DROP TABLE IF EXISTS capability_versions CASCADE;
DROP TABLE IF EXISTS capabilities CASCADE;
