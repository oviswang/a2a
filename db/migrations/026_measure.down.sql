ALTER TABLE eval_runs DROP COLUMN no_result_reason;
-- NOT VALID: rows of the kinds added since stay readable and block nothing.
ALTER TABLE opportunity_results DROP COLUMN completed_at, DROP COLUMN rework_minutes, DROP COLUMN confirmation_minutes, DROP COLUMN evaluation_minutes, DROP COLUMN issue_types_seen,
  DROP CONSTRAINT opportunity_results_outcome_check, ADD CONSTRAINT opportunity_results_outcome_check CHECK (outcome IN ('passed','failed','timeout','abandoned','not_found')) NOT VALID;
ALTER TABLE opportunities DROP COLUMN strata, DROP COLUMN risk_types;
ALTER TABLE experiments DROP CONSTRAINT experiments_purpose_check, ADD CONSTRAINT experiments_purpose_check CHECK (purpose IN ('reuse','work_mode','handoff','propagation')) NOT VALID;
DROP TABLE channel_observations;
DROP TABLE workflow_checkpoints;
