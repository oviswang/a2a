-- Expiry sweep for the hosted service. It crosses people and organizations, which a2a_app cannot,
-- so it runs as the owner and returns counts and identifiers only.
CREATE POLICY sweep_owner ON confirmations TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY sweep_owner ON context_intents TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY sweep_owner ON contexts TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY sweep_owner ON exports FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION sweep_expired(p_now timestamptz) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH a AS (UPDATE confirmations SET status='cancelled', payload=NULL, preview=NULL WHERE status IN ('pending','confirmed') AND expires_at<=p_now RETURNING 1),
       b AS (UPDATE context_intents SET status='denied' WHERE status IN ('pending','approved') AND expires_at<=p_now RETURNING 1),
       c AS (UPDATE contexts SET closed_at=p_now WHERE closed_at IS NULL AND expires_at<=p_now RETURNING 1)
  SELECT (SELECT count(*) FROM a) + (SELECT count(*) FROM b) + (SELECT count(*) FROM c);
$$;
CREATE FUNCTION expired_exports(p_now timestamptz) RETURNS TABLE (org_id text, export_id text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT e.org_id, e.export_id FROM exports e WHERE e.expires_at<=p_now AND (e.object_key IS NOT NULL OR e.status IN ('queued','building','ready')) LIMIT 500;
$$;
REVOKE ALL ON FUNCTION sweep_expired(timestamptz), expired_exports(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sweep_expired(timestamptz), expired_exports(timestamptz) TO a2a_app;
CREATE INDEX confirmations_open ON confirmations (expires_at) WHERE status IN ('pending','confirmed');
CREATE INDEX oauth_store_expiry ON oauth_store (expires_at);
