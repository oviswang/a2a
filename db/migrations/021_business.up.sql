-- What a delivery form is loaded with, and the environments it was made for. Empty means all.
ALTER TABLE delivery_versions ADD COLUMN context_refs text[] NOT NULL DEFAULT '{}', ADD COLUMN env_ids text[] NOT NULL DEFAULT '{}';
-- A reviewer trying out an unapproved version. Never counts as reuse.
ALTER TABLE uses ADD COLUMN trial boolean NOT NULL DEFAULT false;
-- A maintainer confirmed this record in an import, so it applies even where automatic archiving is off.
ALTER TABLE receipt_events ADD COLUMN imported boolean NOT NULL DEFAULT false;
-- Why a proposal was sent back. Null: nobody said, which is not the same as "nothing was wrong".
ALTER TABLE submissions ADD COLUMN reason_code text CHECK (reason_code IN ('wrong','incomplete','duplicate','out_of_scope','other'));
