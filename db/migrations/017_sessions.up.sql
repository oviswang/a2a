-- A confirmation belongs to the window that opened it, so closing one window leaves the others alone.
ALTER TABLE confirmations ADD COLUMN context_id text;
CREATE INDEX confirmations_context ON confirmations (context_id) WHERE context_id IS NOT NULL;
