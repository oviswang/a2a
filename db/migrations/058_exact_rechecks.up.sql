-- An answer about old work says which closing of the issue it is about, by its number and not only by its time. Null: written by a service before this one, which could take one answer for several corrections.
ALTER TABLE use_rechecks ADD COLUMN closing integer CHECK (closing > 0),
  -- Given together, in one answer.
  ADD COLUMN answer_id text,
  -- Only where they could not tell: from which day on they want to look again, or never. Null: they named none, and none is made up.
  ADD COLUMN look_again text CHECK (look_again IS NULL OR result = 'cannot_tell' AND look_again ~ '^(never|\d{4}-\d\d-\d\d)$'),
  -- Whether they knew of a corrected version then that could be used. Null: not known.
  ADD COLUMN fix_usable boolean;
-- Goes with the note when its author leaves.
GRANT UPDATE (look_again) ON use_rechecks TO a2a_app;
