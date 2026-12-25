-- What people agreed to is lost, so automatic lookup is off for everybody until they agree again.
ALTER TABLE connections DROP COLUMN auto_lookup_at;
