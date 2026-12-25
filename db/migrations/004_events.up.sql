-- Uses, feedback, learning, business receipts, observations, pilots.
CREATE TABLE uses (
  org_id text NOT NULL REFERENCES orgs(id), use_id text NOT NULL,
  ref_type text NOT NULL CHECK (ref_type IN ('asset','capability')), ref_id text NOT NULL, ref_rev integer NOT NULL,
  user_id text NOT NULL, connection_id text NOT NULL, client_kind text NOT NULL, env_id text,
  task_alias text NOT NULL, purpose text NOT NULL,
  project text, delivery_id text, delivery_revision integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, use_id),
  FOREIGN KEY (org_id, ref_type, ref_id, ref_rev) REFERENCES nodes(org_id, node_type, node_id, revision),
  FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id),
  FOREIGN KEY (org_id, env_id) REFERENCES environments(org_id, env_id)
);
SELECT isolate('uses');
CREATE TABLE feedback (
  org_id text NOT NULL, feedback_id text NOT NULL, use_id text NOT NULL, note text NOT NULL,
  counterexample jsonb, export_allowed boolean NOT NULL DEFAULT false, author_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, feedback_id), FOREIGN KEY (org_id, use_id) REFERENCES uses(org_id, use_id)
);
SELECT isolate('feedback', true);
CREATE TABLE issues (
  org_id text NOT NULL REFERENCES orgs(id), issue_id text NOT NULL,
  target_type text NOT NULL, target_id text NOT NULL, target_rev integer NOT NULL, env_id text NOT NULL DEFAULT '*',
  issue_type text NOT NULL, trait text NOT NULL DEFAULT '', severity text NOT NULL CHECK (severity IN ('normal','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','reopened')),
  occurrences integer NOT NULL DEFAULT 1, resolution text, follow_up_by text, watch_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, issue_id), UNIQUE (org_id, target_type, target_id, target_rev, env_id, issue_type, trait),
  FOREIGN KEY (org_id, target_type, target_id, target_rev) REFERENCES nodes(org_id, node_type, node_id, revision)
);
SELECT isolate('issues');
CREATE TABLE learning_events (
  org_id text NOT NULL, source text NOT NULL, event_id text NOT NULL, digest text NOT NULL, issue_id text NOT NULL,
  attempt_alias text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', reported_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source, event_id), FOREIGN KEY (org_id, issue_id) REFERENCES issues(org_id, issue_id)
);
SELECT isolate('learning_events', true);

CREATE TABLE connector_grants (
  org_id text NOT NULL REFERENCES orgs(id), connector_id text NOT NULL UNIQUE, source text NOT NULL,
  projects jsonb NOT NULL,                       -- {external project: internal project}
  fields text[] NOT NULL, purpose text NOT NULL, retention_days integer NOT NULL CHECK (retention_days > 0),
  valid_until timestamptz NOT NULL, epoch integer NOT NULL DEFAULT 1, key_version integer NOT NULL DEFAULT 1,
  key_ref text NOT NULL,                         -- reference into key management, never the key
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','revoked')),
  approved_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, connector_id)
);
SELECT isolate('connector_grants');
SELECT allow_owner_lookup('connector_grants');
CREATE FUNCTION find_connector(p_id text) RETURNS connector_grants LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT * FROM connector_grants WHERE connector_id = p_id;
$$;
CREATE TABLE receipt_events (
  org_id text NOT NULL, connector_id text NOT NULL, event_id text NOT NULL, receipt_id text NOT NULL,
  digest text NOT NULL, payload jsonb NOT NULL, connector_epoch integer NOT NULL,
  state text NOT NULL DEFAULT 'received' CHECK (state IN ('received','applied','historical','duplicate','conflict','dropped')),
  received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz,
  PRIMARY KEY (org_id, connector_id, event_id), UNIQUE (org_id, receipt_id),
  FOREIGN KEY (org_id, connector_id) REFERENCES connector_grants(org_id, connector_id)
);
SELECT isolate('receipt_events');
CREATE TABLE delivery_current (
  org_id text NOT NULL, connector_id text NOT NULL, project text NOT NULL, delivery_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  source_revision integer NOT NULL, status text NOT NULL CHECK (status IN ('accepted','rejected','withdrawn')),
  conflicted boolean NOT NULL DEFAULT false,
  event_id text NOT NULL, review_ref text, metrics jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, connector_id, project, delivery_id, revision),
  FOREIGN KEY (org_id, connector_id, event_id) REFERENCES receipt_events(org_id, connector_id, event_id)
);
SELECT isolate('delivery_current');
CREATE TABLE use_delivery_links (
  org_id text NOT NULL, use_id text NOT NULL, connector_id text NOT NULL, project text NOT NULL, delivery_id text NOT NULL, revision integer NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, use_id, connector_id, project, delivery_id, revision),
  FOREIGN KEY (org_id, use_id) REFERENCES uses(org_id, use_id),
  FOREIGN KEY (org_id, connector_id, project, delivery_id, revision) REFERENCES delivery_current(org_id, connector_id, project, delivery_id, revision)
);
SELECT isolate('use_delivery_links');
CREATE TABLE imports (
  org_id text NOT NULL REFERENCES orgs(id), import_id text NOT NULL, connector_id text NOT NULL, digest text NOT NULL,
  rows jsonb, counts jsonb NOT NULL, errors jsonb NOT NULL, status text NOT NULL DEFAULT 'previewed' CHECK (status IN ('previewed','committed','discarded')),
  created_by text NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id), FOREIGN KEY (org_id, connector_id) REFERENCES connector_grants(org_id, connector_id)
);
SELECT isolate('imports');

CREATE TABLE batches (
  org_id text NOT NULL REFERENCES orgs(id), source text NOT NULL, batch_id text NOT NULL,
  method_type text NOT NULL, method_id text NOT NULL, method_rev integer NOT NULL,
  currency text NOT NULL, definition text NOT NULL, market text NOT NULL, cohort text NOT NULL,
  window_from timestamptz, window_to timestamptz, window_days integer NOT NULL CHECK (window_days > 0),
  detail_export_allowed boolean NOT NULL DEFAULT false, synthetic boolean NOT NULL DEFAULT false,
  digest text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source, batch_id),
  FOREIGN KEY (org_id, method_type, method_id, method_rev) REFERENCES nodes(org_id, node_type, node_id, revision)
);
SELECT isolate('batches');
-- One row per metric revision; amounts are integer minor units. Corrections append and point back.
CREATE TABLE observations (
  org_id text NOT NULL, source text NOT NULL, batch_id text NOT NULL, metric text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  value bigint, unit text NOT NULL,             -- null value means unknown, never zero
  supersedes integer, digest text NOT NULL, recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, source, batch_id, metric, revision),
  FOREIGN KEY (org_id, source, batch_id) REFERENCES batches(org_id, source, batch_id)
);
SELECT isolate('observations', true);

CREATE TABLE experiments (
  org_id text NOT NULL REFERENCES orgs(id), experiment_id text NOT NULL, purpose text NOT NULL CHECK (purpose IN ('reuse','work_mode','handoff','propagation')),
  arms text[] NOT NULL, rule_version text NOT NULL, observe_from timestamptz NOT NULL, observe_until timestamptz NOT NULL,
  synthetic boolean NOT NULL DEFAULT false, doc jsonb NOT NULL DEFAULT '{}', digest text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, experiment_id), CHECK (observe_until > observe_from)
);
SELECT isolate('experiments', true);
CREATE TABLE opportunities (
  org_id text NOT NULL, experiment_id text NOT NULL, opportunity_id text NOT NULL,
  arm text NOT NULL, author_id text, user_id text NOT NULL, method_ref text, -- null when the arm has no platform version
  sample_alias text NOT NULL, task_class text NOT NULL, deadline timestamptz NOT NULL, digest text NOT NULL,
  contaminated text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, experiment_id, opportunity_id),
  FOREIGN KEY (org_id, experiment_id) REFERENCES experiments(org_id, experiment_id)
);
SELECT isolate('opportunities');
CREATE TABLE opportunity_results (
  org_id text NOT NULL, experiment_id text NOT NULL, opportunity_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('passed','failed','timeout','abandoned','not_found')),
  author_help boolean NOT NULL, on_time boolean NOT NULL, blind boolean NOT NULL DEFAULT false, reviewer_id text, method_used text, use_id text,
  minutes numeric, review_minutes numeric, maintenance_minutes numeric, cost_minor bigint, currency text, hard_failure boolean NOT NULL DEFAULT false,
  reason text, digest text NOT NULL, recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, experiment_id, opportunity_id),
  FOREIGN KEY (org_id, experiment_id, opportunity_id) REFERENCES opportunities(org_id, experiment_id, opportunity_id)
);
SELECT isolate('opportunity_results', true);

CREATE TABLE contribution_preferences (
  org_id text NOT NULL, user_id text NOT NULL, notices boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id), FOREIGN KEY (org_id, user_id) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('contribution_preferences');
-- Published once per fixed window so repeated queries cannot be differenced.
CREATE TABLE contribution_snapshots (
  org_id text NOT NULL REFERENCES orgs(id), asset_id text NOT NULL, revision integer NOT NULL, window_start date NOT NULL,
  distinct_reusers integer NOT NULL, disclosed_count integer, computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, asset_id, revision, window_start),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('contribution_snapshots');
