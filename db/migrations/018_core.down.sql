DROP FUNCTION org_stored_bytes();
REVOKE SELECT ON schema_migrations FROM a2a_app;
ALTER TABLE confirmations DROP COLUMN rights_epoch;
