-- Who confirmed which step of a workflow while it was being used. Append-only; the person is the one who was signed in.
CREATE TABLE workflow_checkpoints (
  org_id text NOT NULL, checkpoint_id text NOT NULL, use_id text NOT NULL,
  asset_id text NOT NULL, revision integer NOT NULL, step_id text NOT NULL, basis text NOT NULL,
  confirmed_by text NOT NULL, connection_id text NOT NULL, confirmed_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, checkpoint_id),
  FOREIGN KEY (org_id, use_id) REFERENCES uses(org_id, use_id),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision),
  FOREIGN KEY (org_id, confirmed_by) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('workflow_checkpoints', true);
CREATE INDEX workflow_checkpoints_use ON workflow_checkpoints (org_id, use_id, confirmed_at);

-- What viewers did with a batch, by channel and exposure. Never part of its cost. Null means unknown.
CREATE TABLE channel_observations (
  org_id text NOT NULL, source text NOT NULL, batch_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  metric text NOT NULL, channel text NOT NULL, exposure text NOT NULL, origin text NOT NULL,
  numerator bigint CHECK (numerator >= 0), denominator bigint CHECK (denominator >= 0),
  recorded_by text NOT NULL, recorded_at timestamptz NOT NULL,
  PRIMARY KEY (org_id, source, batch_id, revision, metric, channel, exposure, origin),
  FOREIGN KEY (org_id, source, batch_id) REFERENCES batches(org_id, source, batch_id),
  CHECK (numerator <= denominator)
);
SELECT isolate('channel_observations', true);

-- Trials: strata and known risks are fixed at registration, the rest arrives with the result. Null in old rows: nobody said.
ALTER TABLE experiments DROP CONSTRAINT experiments_purpose_check, ADD CONSTRAINT experiments_purpose_check CHECK (purpose IN ('reuse','work_mode','handoff','propagation','inheritance'));
ALTER TABLE opportunities ADD COLUMN strata jsonb NOT NULL DEFAULT '{}', ADD COLUMN risk_types text[];
ALTER TABLE opportunity_results DROP CONSTRAINT opportunity_results_outcome_check,
  ADD CONSTRAINT opportunity_results_outcome_check CHECK (outcome IN ('passed','failed','timeout','abandoned','not_found','refused')),
  ADD COLUMN completed_at timestamptz, ADD COLUMN rework_minutes numeric, ADD COLUMN confirmation_minutes numeric, ADD COLUMN evaluation_minutes numeric, ADD COLUMN issue_types_seen text[];

-- Why a run produced nothing. Null: it did, or nobody said why not.
ALTER TABLE eval_runs ADD COLUMN no_result_reason text CHECK (no_result_reason IN ('timeout','refused','missing_credential','env_unknown')), ADD CHECK (no_result_reason IS NULL OR passed IS NULL);
