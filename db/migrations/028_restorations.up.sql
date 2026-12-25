-- Going back to an earlier approved version of one asset after a newer one was stopped. A person confirms it, and it
-- counts only for the stopped versions known then: when another newer one is stopped, it has to be confirmed again.
CREATE TABLE restorations (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, asset_id text NOT NULL, revision integer NOT NULL,
  past integer[] NOT NULL CHECK (cardinality(past) > 0),
  reason text NOT NULL, actor text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('restorations', true);
