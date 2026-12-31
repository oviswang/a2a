-- Who stopped a version, why, and in one sentence what is wrong with it, for colleagues who used it or look for it. The last row of a version counts.
-- Nothing is made up for versions stopped before this: they have no row, so nobody but a maintainer brings them back or replaces them at once.
CREATE TABLE version_stops (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, asset_id text NOT NULL, revision integer NOT NULL,
  actor text NOT NULL, reason text NOT NULL,
  why text CHECK (why IS NULL OR length(why) BETWEEN 1 AND 300),
  swapped boolean NOT NULL DEFAULT false,        -- stopped in the same step in which its correction was handed in
  at timestamptz NOT NULL,
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('version_stops', true);
CREATE INDEX version_stops_of ON version_stops (org_id, asset_id, revision, id DESC);
