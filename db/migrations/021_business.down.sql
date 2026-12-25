ALTER TABLE submissions DROP COLUMN reason_code;
ALTER TABLE receipt_events DROP COLUMN imported;
ALTER TABLE uses DROP COLUMN trial;
ALTER TABLE delivery_versions DROP COLUMN env_ids, DROP COLUMN context_refs;
