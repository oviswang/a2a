-- Whoever stops a version says whether finished work made with it may need another look. Null: they said nothing, or an older service wrote it; then the kind of reason decides, see packages/domain/assets/past-work.ts.
ALTER TABLE version_stops ADD COLUMN past_work text CHECK (past_work IN ('look_again', 'not_affected'));
-- An answer about old work is about a correction of a reported problem or about the stop of the version, never about both.
ALTER TABLE use_rechecks ALTER COLUMN issue_id DROP NOT NULL,
  ADD COLUMN stop_id bigint,
  -- Only about a stop: the version that held then, which they could compare with. Null: there was none.
  ADD COLUMN against integer CHECK (against > 0),
  ADD CONSTRAINT use_rechecks_about CHECK ((issue_id IS NULL) <> (stop_id IS NULL) AND (against IS NULL OR stop_id IS NOT NULL)),
  ADD CONSTRAINT use_rechecks_stop FOREIGN KEY (org_id, stop_id) REFERENCES version_stops(org_id, id);
CREATE INDEX use_rechecks_of_stop ON use_rechecks (org_id, use_id, stop_id, id) WHERE stop_id IS NOT NULL;
