-- Capabilities, fixed-version links, environments, evaluation, defaults.
CREATE TABLE capabilities (
  org_id text NOT NULL REFERENCES orgs(id), capability_id text NOT NULL CHECK (capability_id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  maintainer_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, capability_id),
  FOREIGN KEY (org_id, maintainer_id) REFERENCES memberships(org_id, user_id)
);
SELECT isolate('capabilities');
CREATE TABLE capability_versions (
  org_id text NOT NULL, capability_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  title text NOT NULL, scope text NOT NULL, author_id text NOT NULL,
  applicability jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('draft','candidate','verified','suspended','retired')),
  created_at timestamptz NOT NULL DEFAULT now(), verified_at timestamptz, revalidate_at timestamptz,
  PRIMARY KEY (org_id, capability_id, revision),
  FOREIGN KEY (org_id, capability_id) REFERENCES capabilities(org_id, capability_id)
);
SELECT isolate('capability_versions');
CREATE TRIGGER node AFTER INSERT ON capability_versions FOR EACH ROW EXECUTE FUNCTION register_node('capability');

-- How a capability is delivered to one kind of model: full skill, compact skill, or context only.
CREATE TABLE delivery_versions (
  org_id text NOT NULL, delivery_variant_id text NOT NULL, revision integer NOT NULL CHECK (revision >= 1),
  capability_id text NOT NULL, capability_revision integer NOT NULL,
  form text NOT NULL CHECK (form IN ('full','compact','context_only')),
  template text NOT NULL DEFAULT '', required_checks text[] NOT NULL DEFAULT '{}', est_tokens integer NOT NULL CHECK (est_tokens >= 0),
  digest text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, delivery_variant_id, revision),
  FOREIGN KEY (org_id, capability_id, capability_revision) REFERENCES capability_versions(org_id, capability_id, revision)
);
SELECT isolate('delivery_versions', true);
CREATE TRIGGER node AFTER INSERT ON delivery_versions FOR EACH ROW EXECUTE FUNCTION register_node('delivery');

CREATE TABLE links (
  org_id text NOT NULL, link_id text NOT NULL,
  src_type text NOT NULL, src_id text NOT NULL, src_rev integer NOT NULL,
  dst_type text NOT NULL, dst_id text NOT NULL, dst_rev integer NOT NULL,
  relation text NOT NULL CHECK (relation IN ('depends_on','governed_by','uses_resource','validated_by','contradicted_by','derived_from','produced_outcome','supersedes')),
  requirement text NOT NULL DEFAULT 'evidence' CHECK (requirement IN ('required','optional','evidence')),
  scope text NOT NULL DEFAULT '', basis text NOT NULL, position integer NOT NULL DEFAULT 0,
  valid_until timestamptz, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, link_id),
  UNIQUE (org_id, src_type, src_id, src_rev, dst_type, dst_id, dst_rev, relation, scope),
  FOREIGN KEY (org_id, src_type, src_id, src_rev) REFERENCES nodes(org_id, node_type, node_id, revision),
  FOREIGN KEY (org_id, dst_type, dst_id, dst_rev) REFERENCES nodes(org_id, node_type, node_id, revision),
  CHECK ((src_type, src_id, src_rev) IS DISTINCT FROM (dst_type, dst_id, dst_rev))
);
SELECT isolate('links');
CREATE INDEX ON links (org_id, dst_type, dst_id, dst_rev);
-- Derived, rebuilt asynchronously. Never consulted for authorization.
CREATE TABLE impact (
  org_id text NOT NULL REFERENCES orgs(id), node_type text NOT NULL, node_id text NOT NULL, revision integer NOT NULL,
  cause_ref text NOT NULL, cause text NOT NULL, noted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, node_type, node_id, revision, cause_ref, cause)
);
SELECT isolate('impact');

CREATE TABLE environments (
  org_id text NOT NULL REFERENCES orgs(id), env_id text NOT NULL,
  provider text NOT NULL, model text NOT NULL, model_revision text, client text NOT NULL, client_version text,
  tools_digest text, config_digest text,
  confidence text NOT NULL CHECK (confidence IN ('unknown','reported','verified')),
  fingerprint text NOT NULL, reported_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, env_id), UNIQUE (org_id, fingerprint)
);
SELECT isolate('environments');

CREATE TABLE reviews (
  org_id text NOT NULL REFERENCES orgs(id), review_id text NOT NULL,
  target_type text NOT NULL, target_id text NOT NULL, target_rev integer NOT NULL,
  baseline_rev integer, env_id text, sample_digest text NOT NULL, rubric_ref text NOT NULL,
  reviewer_id text NOT NULL, reviewer_kind text NOT NULL CHECK (reviewer_kind IN ('human','model','program')),
  independent boolean NOT NULL,                  -- computed by the service, never accepted from the caller
  verdict text NOT NULL CHECK (verdict IN ('pass','fail','not_run')),
  hard_failure boolean NOT NULL DEFAULT false, blind boolean NOT NULL DEFAULT false, holdout boolean NOT NULL DEFAULT false,
  cases jsonb NOT NULL DEFAULT '[]', reasons text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, review_id),
  FOREIGN KEY (org_id, target_type, target_id, target_rev) REFERENCES nodes(org_id, node_type, node_id, revision),
  FOREIGN KEY (org_id, env_id) REFERENCES environments(org_id, env_id)
);
SELECT isolate('reviews', true);
-- A third qualified person settles a disagreement without erasing either opinion.
CREATE TABLE adjudications (
  org_id text NOT NULL REFERENCES orgs(id), adjudication_id text NOT NULL,
  target_type text NOT NULL, target_id text NOT NULL, target_rev integer NOT NULL, sample_digest text NOT NULL,
  adjudicator_id text NOT NULL, verdict text NOT NULL CHECK (verdict IN ('pass','fail')), reasons text NOT NULL,
  settles text[] NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, adjudication_id),
  FOREIGN KEY (org_id, target_type, target_id, target_rev) REFERENCES nodes(org_id, node_type, node_id, revision)
);
SELECT isolate('adjudications', true);

-- The default pointer decides what is recommended. env_id '*' means "no environment recorded yet".
CREATE TABLE defaults (
  org_id text NOT NULL, capability_id text NOT NULL, task_scope text NOT NULL, env_id text NOT NULL,
  capability_revision integer NOT NULL, delivery_variant_id text, delivery_revision integer,
  generation integer NOT NULL DEFAULT 1, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, capability_id, task_scope, env_id),
  FOREIGN KEY (org_id, capability_id, capability_revision) REFERENCES capability_versions(org_id, capability_id, revision),
  FOREIGN KEY (org_id, env_id) REFERENCES environments(org_id, env_id),
  FOREIGN KEY (org_id, delivery_variant_id, delivery_revision) REFERENCES delivery_versions(org_id, delivery_variant_id, revision)
);
SELECT isolate('defaults');
CREATE TABLE default_events (
  org_id text NOT NULL REFERENCES orgs(id), id bigint GENERATED ALWAYS AS IDENTITY,
  capability_id text NOT NULL, task_scope text NOT NULL, env_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('promote','suspend','rollback','retire')),
  from_revision integer, to_revision integer, generation integer NOT NULL, reason text NOT NULL, actor text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}', at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, id)
);
SELECT isolate('default_events', true);

CREATE TABLE eval_plans (
  org_id text NOT NULL REFERENCES orgs(id), plan_id text NOT NULL, experiment text NOT NULL CHECK (experiment IN ('M','W')),
  capability_id text, doc jsonb NOT NULL, digest text NOT NULL,   -- read-only preregistration snapshot
  env_ids text[] NOT NULL DEFAULT '{}', arms text[] NOT NULL, tasks text[] NOT NULL DEFAULT '{}', repeats integer NOT NULL DEFAULT 1,
  sample_digest text NOT NULL, rubric_ref text NOT NULL,
  max_calls integer NOT NULL CHECK (max_calls > 0), max_cost_minor bigint NOT NULL CHECK (max_cost_minor > 0), currency text NOT NULL, max_minutes integer NOT NULL CHECK (max_minutes > 0),
  used_calls integer NOT NULL DEFAULT 0, used_cost_minor bigint NOT NULL DEFAULT 0, used_minutes numeric NOT NULL DEFAULT 0,
  held_cost_minor bigint NOT NULL DEFAULT 0, held_minutes numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','stopped','closed')), stop_reason text,
  deadline timestamptz NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, plan_id), CHECK (used_calls <= max_calls)
);
SELECT isolate('eval_plans');
CREATE TABLE eval_runs (
  org_id text NOT NULL, plan_id text NOT NULL, env_id text NOT NULL, task text NOT NULL, arm text NOT NULL, repeat integer NOT NULL, attempt integer NOT NULL,
  run_id text NOT NULL, state text NOT NULL CHECK (state IN ('reserved','recorded','failed','cost_unknown')),
  hold_cost_minor bigint NOT NULL DEFAULT 0, hold_minutes numeric NOT NULL DEFAULT 0,
  digest text, input_digest text, passed boolean, hard_failure boolean NOT NULL DEFAULT false, quality numeric,
  minutes numeric, cost_minor bigint, contaminated text, observed jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), recorded_at timestamptz,
  PRIMARY KEY (org_id, plan_id, env_id, task, arm, repeat, attempt), UNIQUE (org_id, run_id),
  FOREIGN KEY (org_id, plan_id) REFERENCES eval_plans(org_id, plan_id),
  FOREIGN KEY (org_id, env_id) REFERENCES environments(org_id, env_id)
);
SELECT isolate('eval_runs');
CREATE TABLE adaptation_decisions (
  org_id text NOT NULL REFERENCES orgs(id), decision_id text NOT NULL, capability_id text NOT NULL, capability_revision integer NOT NULL,
  task_scope text NOT NULL, env_id text NOT NULL, disposition text NOT NULL CHECK (disposition IN ('keep','simplify','rebuild','retire','quarantine','retest')),
  requested text NOT NULL,                       -- what the caller asked for, when evidence forced a weaker outcome
  plan_id text, evidence jsonb NOT NULL, reason text NOT NULL, owner_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, decision_id),
  FOREIGN KEY (org_id, capability_id, capability_revision) REFERENCES capability_versions(org_id, capability_id, revision),
  FOREIGN KEY (org_id, env_id) REFERENCES environments(org_id, env_id)
);
SELECT isolate('adaptation_decisions', true);
CREATE TABLE adaptation_state (
  org_id text NOT NULL, capability_id text NOT NULL, capability_revision integer NOT NULL, task_scope text NOT NULL, env_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('untested','verified','quarantined','retest','retired')), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, capability_id, capability_revision, task_scope, env_id),
  FOREIGN KEY (org_id, capability_id, capability_revision) REFERENCES capability_versions(org_id, capability_id, revision),
  FOREIGN KEY (org_id, env_id) REFERENCES environments(org_id, env_id)
);
SELECT isolate('adaptation_state');
