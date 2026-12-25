-- The operator's emergency stop: while a row here is open, the service accepts no new content from anybody.
-- Only the table owner writes it (scripts/service-control.ts). The service can read it and nothing more, so no
-- operation, member or agent can switch it on or off. Closed rows stay as the record of every stop.
CREATE TABLE write_stops (
  stopped_at timestamptz PRIMARY KEY DEFAULT now(),
  resumed_at timestamptz CHECK (resumed_at >= stopped_at)
);
CREATE UNIQUE INDEX write_stops_open ON write_stops ((true)) WHERE resumed_at IS NULL;
GRANT SELECT ON write_stops TO a2a_app;

-- Asked inside the transaction that wants to write. A transaction that is told "no" holds the shared lock until it ends, so
-- once the operator, after opening a stop, gets the exclusive lock, everything that began before the stop is over.
-- VOLATILE: the second look must see a stop that was opened while waiting.
CREATE FUNCTION writes_stopped() RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM write_stops WHERE resumed_at IS NULL) THEN RETURN true; END IF;
  PERFORM pg_advisory_xact_lock_shared(7238);
  RETURN EXISTS (SELECT 1 FROM write_stops WHERE resumed_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION writes_stopped() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION writes_stopped() TO a2a_app;
