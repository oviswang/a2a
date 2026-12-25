ALTER TABLE submissions DROP COLUMN content_digest, DROP COLUMN confirm_seconds, DROP COLUMN withdraw_reason;
ALTER TABLE issues DROP COLUMN followed_up_at, DROP COLUMN followed_up_by, DROP COLUMN follow_up_note, DROP COLUMN follow_up_result;
DROP VIEW learning_events_now;
-- Events count for their first issue again; the moves are lost.
DROP TABLE learning_event_moves;
