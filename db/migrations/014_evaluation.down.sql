DROP FUNCTION visible_targets(text, boolean, timestamptz);
ALTER TABLE issues DROP COLUMN confirmed_at, DROP COLUMN fixed_ref, DROP COLUMN regression_refs, DROP COLUMN closed_by, DROP COLUMN closed_at;
ALTER TABLE eval_runs DROP COLUMN observed_fingerprint, DROP COLUMN injected_skills, DROP COLUMN recorded_by, DROP COLUMN reconciled_by, DROP COLUMN reconcile_ref;
ALTER TABLE environments DROP COLUMN verified_by, DROP COLUMN verified_at, DROP COLUMN verify_evidence;
