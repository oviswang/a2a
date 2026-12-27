-- Searching and reading looked through every review of the organization, several times per call.
CREATE INDEX reviews_target ON reviews (org_id, target_type, target_id, target_rev);
-- Asked of every version on every read, and most have no date. The answer for none was none already; now nothing is started to give it.
ALTER FUNCTION as_deadline(text) STRICT;
ALTER FUNCTION as_start(text) STRICT;
