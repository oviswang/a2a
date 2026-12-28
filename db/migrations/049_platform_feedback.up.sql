-- What a person tells the A2A.FUN team about the service itself. It belongs to the person and not to an organization, so no column is called org_id:
-- it is in no export, no quota and nobody's list there. from_org only says where it was written.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='a2a_desk') THEN CREATE ROLE a2a_desk NOLOGIN; END IF;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;
-- The page of the team steps down to it, see packages/domain/desk.ts: the service's own login may switch to a2a_app, and through it to this. Without SET ROLE it adds nothing.
-- Said only where it is missing: whoever restores beside another database need not be allowed to hand out the role.
DO $$ BEGIN IF NOT pg_has_role('a2a_app', 'a2a_desk', 'SET') THEN GRANT a2a_desk TO a2a_app WITH INHERIT FALSE, SET TRUE; END IF; END $$;

CREATE TABLE platform_reports (
  report_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  from_org text REFERENCES orgs(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('problem', 'idea', 'security')),
  text text, expected text,                      -- erased when it is taken back, and in a restored copy
  client_kind text NOT NULL,
  again_of text REFERENCES platform_reports(report_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL, withdrawn_at timestamptz, operator_told_at timestamptz,
  CHECK (withdrawn_at IS NULL OR (text IS NULL AND expected IS NULL))
);
ALTER TABLE platform_reports ENABLE ROW LEVEL SECURITY; ALTER TABLE platform_reports FORCE ROW LEVEL SECURITY;
-- Their own, from every organization. No operation hands out a text, so an agent in one organization does not get what was written in another.
CREATE POLICY own_read ON platform_reports FOR SELECT USING (user_id = app_user());
CREATE POLICY own_new ON platform_reports FOR INSERT WITH CHECK (user_id = app_user() AND from_org = app_org() AND withdrawn_at IS NULL);
-- The only change the service can make is taking it back.
CREATE POLICY own_back ON platform_reports FOR UPDATE USING (user_id = app_user()) WITH CHECK (user_id = app_user() AND withdrawn_at IS NOT NULL);
SELECT allow_backup('platform_reports'), allow_owner_lookup('platform_reports');
GRANT SELECT (report_id, user_id, from_org, kind, text, expected, client_kind, again_of, created_at, withdrawn_at), INSERT (report_id, user_id, from_org, kind, text, expected, client_kind, again_of, created_at), UPDATE (text, expected, withdrawn_at) ON platform_reports TO a2a_app;
CREATE INDEX platform_reports_own ON platform_reports (user_id, created_at);
CREATE INDEX platform_reports_org ON platform_reports (from_org) WHERE from_org IS NOT NULL;

-- One line for each thing that happened to it afterwards, only added. The state is the newest line, so what the team says never overwrites what the person found.
CREATE TABLE platform_report_events (
  report_id text NOT NULL REFERENCES platform_reports(report_id) ON DELETE CASCADE, id bigint GENERATED ALWAYS AS IDENTITY,
  what text NOT NULL CHECK (what IN ('more_needed', 'planned', 'declined', 'released', 'stopped', 'works', 'still_wrong')),
  -- `commit`: the version of the service that was running when the team said so, NULL where the host names none. It does not prove that the change is in it.
  note text CHECK (length(note) <= 300), commit text CHECK (commit ~ '^[0-9a-f]{40}$'),
  -- Reports answered with "planned" together share a task. At most three are begun a week; security problems are not counted, and no number is used twice.
  task text CHECK (task ~ '^\d{4}-W\d\d-([1-3]|S[1-9])$'), hours numeric(5,1) CHECK (hours >= 0),
  at timestamptz NOT NULL,
  PRIMARY KEY (report_id, id), CHECK (what NOT IN ('works', 'still_wrong', 'stopped') OR (note IS NULL AND commit IS NULL AND task IS NULL)),
  CHECK (commit IS NULL OR what IN ('planned', 'released')), CHECK ((what IN ('planned', 'released')) = (task IS NOT NULL)), CHECK (hours IS NULL OR what = 'released')
);
ALTER TABLE platform_report_events ENABLE ROW LEVEL SECURITY; ALTER TABLE platform_report_events FORCE ROW LEVEL SECURITY;
CREATE POLICY own_read ON platform_report_events FOR SELECT USING (EXISTS (SELECT 1 FROM platform_reports r WHERE r.report_id = platform_report_events.report_id));
-- The service passes on what the person found. That something is planned or released it can never say.
CREATE POLICY own_new ON platform_report_events FOR INSERT WITH CHECK (what IN ('works', 'still_wrong') AND EXISTS (SELECT 1 FROM platform_reports r WHERE r.report_id = platform_report_events.report_id AND r.withdrawn_at IS NULL));
CREATE POLICY own_erase ON platform_report_events FOR UPDATE USING (EXISTS (SELECT 1 FROM platform_reports r WHERE r.report_id = platform_report_events.report_id)) WITH CHECK (note IS NULL);
SELECT allow_backup('platform_report_events'), allow_owner_lookup('platform_report_events');
GRANT SELECT (report_id, id, what, note, at), INSERT (report_id, what, at), UPDATE (note) ON platform_report_events TO a2a_app;

-- Every number that was ever given out, and nothing else: it stays when the reports behind it are gone, so that no other work gets it.
-- The service may ask, as of every closed table (the rehearsal of a restore does), and finds no row: the rule is for the desk alone.
CREATE TABLE platform_tasks (task text PRIMARY KEY);
ALTER TABLE platform_tasks ENABLE ROW LEVEL SECURITY; ALTER TABLE platform_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY desk_read ON platform_tasks FOR SELECT TO a2a_desk USING (true);
SELECT allow_backup('platform_tasks'), allow_owner_lookup('platform_tasks');

-- An owner can forbid it for what their members send from this organization. NULL: no owner has decided, and it is not forbidden.
ALTER TABLE orgs ADD COLUMN platform_feedback boolean;

-- What the team reads. No name, no organization, a day and no moment. `needs`: what waits for the team, NULL if nothing does.
-- `commit`: what ran when the newest task began or was released. `note` and `said_on`: the team's last word and its day. `released_task` with its hours and day: the last release,
-- also after the report was taken up again, but not one that was a slip and taken back. `followed`: another example was asked for, and one was sent since and is still there, also over several steps.
CREATE VIEW desk_reports WITH (security_barrier) AS
  SELECT r.report_id, r.kind, r.client_kind, r.text, r.expected, r.again_of, r.withdrawn_at IS NOT NULL AS taken_back, to_char(r.created_at AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD') AS day,
    CASE WHEN r.withdrawn_at IS NOT NULL THEN CASE WHEN t.what = 'planned' THEN 'stop' END WHEN l.what IS NULL THEN 'new' WHEN l.what = 'still_wrong' THEN 'again' WHEN l.what = 'planned' THEN 'live' END AS needs,
    l.what AS last, t.task, t.commit, t.note, to_char(t.at AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD') AS said_on, x.task AS released_task, x.hours, to_char(x.at AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD') AS released_on,
    EXISTS (SELECT 1 FROM platform_report_events e WHERE e.report_id = r.report_id AND e.what = 'still_wrong') AS came_back,
    l.what IS NOT DISTINCT FROM 'more_needed' AND EXISTS (WITH RECURSIVE f AS (SELECT x.report_id, x.created_at, x.withdrawn_at FROM platform_reports x WHERE x.again_of = r.report_id
      UNION SELECT x.report_id, x.created_at, x.withdrawn_at FROM platform_reports x JOIN f ON x.again_of = f.report_id) SELECT 1 FROM f WHERE f.withdrawn_at IS NULL AND f.created_at > t.at) AS followed
  FROM platform_reports r
    LEFT JOIN LATERAL (SELECT e.what FROM platform_report_events e WHERE e.report_id = r.report_id ORDER BY e.id DESC LIMIT 1) l ON true
    LEFT JOIN LATERAL (SELECT e.what, e.task, e.commit, e.note, e.at FROM platform_report_events e WHERE e.report_id = r.report_id AND e.what NOT IN ('works', 'still_wrong') ORDER BY e.id DESC LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT e.task, e.hours, e.at FROM platform_report_events e WHERE e.report_id = r.report_id AND e.what = 'released'
      AND NOT EXISTS (SELECT 1 FROM platform_report_events u WHERE u.report_id = e.report_id AND u.id > e.id AND u.what = 'planned' AND u.task = e.task) ORDER BY e.id DESC LIMIT 1) x ON true;

-- Whether these come from one person and one organization or from several. Never a count.
CREATE FUNCTION desk_spread(p_reports text[]) RETURNS TABLE (people text, orgs text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN count(DISTINCT user_id) > 1 THEN 'several' ELSE 'one' END, CASE WHEN count(DISTINCT from_org) > 1 THEN 'several' ELSE 'one_or_unknown' END FROM platform_reports WHERE report_id = ANY(p_reports) AND withdrawn_at IS NULL $$;

-- The team's answer to one or several reports. Answers how many it was written for: the same answer twice is written once. Another note is another answer, and so is asking again once an example was sent.
-- "released" pressed by mistake goes back to "planned" under the same task, as long as the person has not answered it.
CREATE FUNCTION desk_answer(p_reports text[], p_what text, p_note text DEFAULT NULL, p_task text DEFAULT NULL, p_commit text DEFAULT NULL, p_hours numeric DEFAULT NULL) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer; BEGIN
  IF p_what NOT IN ('more_needed', 'planned', 'declined', 'released', 'stopped') THEN RAISE 'not a word of the team'; END IF;
  PERFORM 1 FROM platform_reports WHERE report_id = ANY(p_reports) ORDER BY report_id FOR UPDATE;      -- somebody may be taking one back
  -- What fixes a hole is worked on out of sight, so the two never share a task.
  IF p_what = 'planned' AND EXISTS (SELECT 1 FROM platform_reports WHERE report_id = ANY(p_reports) AND kind = 'security') AND p_task !~ '-S' THEN RAISE 'a security report needs a task of its own kind'; END IF;
  INSERT INTO platform_report_events(report_id, what, note, task, commit, hours, at)
    SELECT d.report_id, p_what, p_note, CASE p_what WHEN 'planned' THEN p_task WHEN 'released' THEN d.task END, p_commit, p_hours, now() FROM desk_reports d
    WHERE d.report_id = ANY(p_reports) AND CASE WHEN d.taken_back THEN p_what = 'stopped' AND d.needs = 'stop' WHEN p_what = 'stopped' THEN false WHEN p_what = 'released' THEN d.needs = 'live'
      WHEN d.last = 'released' THEN p_what = 'planned' AND d.task = p_task
      ELSE (d.last IS NULL OR d.last IN ('still_wrong', 'more_needed', 'declined', 'planned')) AND (d.last IS DISTINCT FROM p_what OR CASE p_what WHEN 'planned' THEN d.task IS DISTINCT FROM p_task ELSE d.note IS DISTINCT FROM p_note OR p_what = 'more_needed' AND d.followed END) END;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF p_what = 'planned' AND n > 0 THEN INSERT INTO platform_tasks VALUES (p_task) ON CONFLICT DO NOTHING; END IF;
  RETURN n;
END $$;

-- What the operator's phone is told, as names of events only, in the way of closures_due (047). A security report at once and then daily until it is answered;
-- "still wrong" rings at once only the first time after the team's last word, so that pressing the two answers in turn does not ring each time.
-- Everything else once a week, from Monday nine in Singapore, or later that week if the service was down, and only for what was there before Monday.
CREATE FUNCTION reports_due(p_now timestamptz) RETURNS TABLE (event text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH w AS (SELECT date_trunc('week', p_now AT TIME ZONE 'Asia/Singapore') AT TIME ZONE 'Asia/Singapore' AS monday),
  open AS (SELECT r.report_id, d.kind = 'security' AND d.needs IN ('new', 'again') AS urgent,
      greatest(r.created_at, (SELECT min(e.at) FROM platform_report_events e WHERE e.report_id = r.report_id AND e.what = 'still_wrong' AND NOT EXISTS (SELECT 1 FROM platform_report_events t WHERE t.report_id = e.report_id AND t.id > e.id AND t.what NOT IN ('works', 'still_wrong')))) AS first,
      greatest(r.created_at, r.withdrawn_at, (SELECT max(e.at) FROM platform_report_events e WHERE e.report_id = r.report_id)) AS since FROM platform_reports r JOIN desk_reports d USING (report_id) WHERE d.needs IS NOT NULL),
  told AS (UPDATE platform_reports r SET operator_told_at = p_now FROM open o, w WHERE o.report_id = r.report_id AND CASE WHEN o.urgent THEN r.operator_told_at IS NULL OR r.operator_told_at < o.first OR r.operator_told_at <= p_now - interval '1 day'
      ELSE p_now >= w.monday + interval '9 hours' AND o.since < w.monday AND (r.operator_told_at IS NULL OR r.operator_told_at < w.monday) END RETURNING o.urgent)
  SELECT DISTINCT CASE WHEN urgent THEN 'report.private' ELSE 'report.week' END FROM told ORDER BY 1 $$;

-- What the privacy policy says about time.
CREATE FUNCTION clean_platform_reports(p_now timestamptz) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n bigint; BEGIN
  DELETE FROM platform_reports r WHERE r.withdrawn_at < p_now - interval '30 days' OR r.created_at < p_now - interval '365 days'
    OR EXISTS (SELECT 1 FROM users u WHERE u.id = r.user_id AND u.issuer = 'deleted')      -- an account deleted with code from before this table left them behind
    OR EXISTS (SELECT 1 FROM platform_report_events e WHERE e.report_id = r.report_id AND e.what IN ('declined', 'works') AND e.at < p_now - interval '180 days' AND e.id = (SELECT max(x.id) FROM platform_report_events x WHERE x.report_id = r.report_id));
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

REVOKE ALL ON FUNCTION desk_spread(text[]), desk_answer(text[], text, text, text, text, numeric), reports_due(timestamptz), clean_platform_reports(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reports_due(timestamptz), clean_platform_reports(timestamptz) TO a2a_app;
GRANT EXECUTE ON FUNCTION desk_spread(text[]), desk_answer(text[], text, text, text, text, numeric) TO a2a_desk;
GRANT SELECT ON desk_reports, platform_tasks TO a2a_desk; GRANT SELECT ON platform_tasks TO a2a_app;
