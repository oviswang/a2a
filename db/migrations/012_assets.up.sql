-- What a reviewer must look at by hand, and the kind a reviewer asked for when sending a proposal back.
ALTER TABLE submissions
  ADD COLUMN flags text[] NOT NULL DEFAULT '{}' CHECK (flags <@ ARRAY['incomplete','origin_unknown','unverified']),
  ADD COLUMN corrected_kind text CHECK (corrected_kind IN ('knowledge','skill','workflow','judgment','success','failure','decision','outcome','resource','learning'));
CREATE INDEX ON submissions (org_id, status, submitted_at);
