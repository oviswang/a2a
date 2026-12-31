-- confirmed_by: who looks after this and put it in force by their own press on a page, for a fact, a price or a rule. Nobody checked it independently, and it says so wherever it is shown.
-- It is held by one word against it like any method that is used first, but its use does not prove it.
ALTER TABLE asset_versions ADD COLUMN confirmed_by text,
  ADD CONSTRAINT confirmed_in_use CHECK (confirmed_by IS NULL OR first_use_at IS NOT NULL AND proven_at IS NULL);
-- The person asked for somebody else's approval, or it is a contract or a promise to a customer: then its own author cannot put it in force.
ALTER TABLE submissions ADD COLUMN approval_first boolean NOT NULL DEFAULT false;
