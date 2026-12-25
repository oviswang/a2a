-- The person agreed that this client may look up approved methods by itself, and when. Null: not agreed, as for every connection made before.
ALTER TABLE connections ADD COLUMN auto_lookup_at timestamptz;
