-- The service before knows nothing of this column and runs on this schema, so there is no need to go back. Without it these are confirmed on a page again; the three agreements from before stay.
ALTER TABLE connections DROP COLUMN chat_rules_at;
