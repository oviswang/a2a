-- Older code can neither show nor take them back, and dropping them would lose what people wrote. So none may be left; PLATFORM_FEEDBACK=off stops new ones without this.
-- The owner is bound by row level security too: owner_lookup lets this count them all.
DO $$ BEGIN IF EXISTS (SELECT 1 FROM platform_reports) THEN RAISE 'people have written to the team here; keep this version, or set PLATFORM_FEEDBACK=off to stop new ones'; END IF; END $$;
DROP FUNCTION clean_platform_reports(timestamptz), reports_due(timestamptz), desk_answer(text[], text, text, text, text, numeric), desk_spread(text[]);
DROP VIEW desk_reports;
DROP TABLE platform_report_events, platform_reports, platform_tasks;
ALTER TABLE orgs DROP COLUMN platform_feedback;
-- The role a2a_desk stays: it belongs to the whole server.
