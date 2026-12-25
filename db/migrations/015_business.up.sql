-- Receipts, business batches, pilot costs and contribution notices.
ALTER TABLE receipt_events ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;   -- arrival order, for replay
CREATE INDEX receipt_events_delivery ON receipt_events (org_id, connector_id, (payload->>'project'), (payload->>'delivery_id'));
CREATE INDEX uses_delivery ON uses (org_id, project, delivery_id, delivery_revision) WHERE delivery_id IS NOT NULL;

ALTER TABLE connector_grants
  ADD COLUMN revealed_version integer NOT NULL DEFAULT 0,  -- the key of each version is shown to a person once
  ADD COLUMN inactive_since timestamptz;                   -- set by pause and revoke; the mapping links nothing newer

-- Finished pieces a batch revision covers. When present, the accepted count comes from receipts.
CREATE TABLE batch_deliveries (
  org_id text NOT NULL, source text NOT NULL, batch_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  project text NOT NULL, delivery_id text NOT NULL, delivery_revision integer NOT NULL CHECK (delivery_revision >= 1),
  PRIMARY KEY (org_id, source, batch_id, revision, project, delivery_id),
  FOREIGN KEY (org_id, source, batch_id) REFERENCES batches(org_id, source, batch_id)
);
SELECT isolate('batch_deliveries', true);

-- What each arm really cost over the whole window. Zero must be stated; a missing row is unknown.
CREATE TABLE pilot_costs (
  org_id text NOT NULL, experiment_id text NOT NULL, arm text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('production','maintenance','confirmation','review','model','infrastructure')),
  revision integer NOT NULL CHECK (revision >= 1), amount_minor bigint NOT NULL CHECK (amount_minor >= 0), currency text NOT NULL,
  source text NOT NULL, window_from timestamptz NOT NULL, window_to timestamptz NOT NULL,
  digest text NOT NULL, recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, experiment_id, arm, kind, revision),
  FOREIGN KEY (org_id, experiment_id) REFERENCES experiments(org_id, experiment_id)
);
SELECT isolate('pilot_costs', true);

-- A contributor's own inbox. Written only while both the person and the org have notices on.
CREATE TABLE contribution_notices (
  org_id text NOT NULL, user_id text NOT NULL, asset_id text NOT NULL, revision integer NOT NULL, window_start date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id, asset_id, revision, window_start),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id),
  FOREIGN KEY (org_id, asset_id, revision, window_start) REFERENCES contribution_snapshots(org_id, asset_id, revision, window_start)
);
SELECT isolate('contribution_notices');
