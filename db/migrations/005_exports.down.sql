-- Rollback of 005_exports.up.sql. Run only after writes and queues are stopped (see reports/rollback.md).
DROP FUNCTION IF EXISTS find_ticket_org CASCADE;
DROP TABLE IF EXISTS download_tickets CASCADE;
DROP TABLE IF EXISTS exports CASCADE;
