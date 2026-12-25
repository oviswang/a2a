DROP INDEX oauth_store_expiry; DROP INDEX confirmations_open;
DROP FUNCTION expired_exports(timestamptz); DROP FUNCTION sweep_expired(timestamptz);
DROP POLICY sweep_owner ON exports; DROP POLICY sweep_owner ON contexts; DROP POLICY sweep_owner ON context_intents; DROP POLICY sweep_owner ON confirmations;
