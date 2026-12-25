-- Samples whose answers became known, dates for a new review, and which reasons an author may read.

-- What was passed on such a sample proves nothing any more, for any version, and this cannot be taken back.
CREATE TABLE leaked_samples (
  org_id text NOT NULL REFERENCES orgs(id), sample_digest text NOT NULL,
  reason text NOT NULL, marked_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, sample_digest)
);
SELECT isolate('leaked_samples', true);

-- Per task and environment, because a review in one environment says nothing about another. Null: no date was set.
ALTER TABLE defaults ADD COLUMN revalidate_at timestamptz;
-- Every later change of the date on an approved asset version, with the reviews it rests on.
CREATE TABLE revalidations (
  org_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, asset_id text NOT NULL, revision integer NOT NULL,
  previous_at timestamptz, revalidate_at timestamptz NOT NULL, reviews text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL, actor text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, id),
  FOREIGN KEY (org_id, asset_id, revision) REFERENCES asset_versions(org_id, asset_id, revision)
);
SELECT isolate('revalidations', true);

-- The reviewer was told that the author may read the reasons. Earlier reviewers were not, so theirs stay with the keepers.
ALTER TABLE reviews ADD COLUMN shown_to_author boolean NOT NULL DEFAULT false;
