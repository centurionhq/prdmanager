-- Hand-written: a video takes minutes to record, so the exports that record one wait in a line of their own,
-- "video", and keep no picture, PDF or deck waiting. They are still jobs of the `export` kind: only the queue
-- tells them apart, by the format asked. Everything else is as in 0091.
CREATE OR REPLACE FUNCTION "claim_agent_job"("p_owner" text, "p_lease_seconds" integer, "p_concurrency" integer, "p_kind" text DEFAULT 'design')
RETURNS TABLE("job_id" uuid, "org_id" text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('prdm:agent-jobs'));
  UPDATE "agent_jobs" j SET "status" = 'failed', "error_code" = 'interrupted', "finished_at" = now(), "lease_owner" = NULL, "lease_expires_at" = NULL
   WHERE j."status" = 'running' AND j."lease_expires_at" < now() AND j."attempt" >= j."max_attempts";
  IF (SELECT count(*) FROM "agent_jobs" j
       WHERE CASE WHEN j."kind" = 'export' AND j."request"->>'format' = 'webm' THEN 'video' ELSE j."kind" END = p_kind
         AND j."status" = 'running' AND j."lease_expires_at" >= now()) >= p_concurrency THEN
    RETURN;
  END IF;
  RETURN QUERY
  -- Not materialized: each use keeps to the rows and indexes it needs instead of copying the whole table.
  WITH "lane" AS NOT MATERIALIZED (
    SELECT q.*, CASE WHEN q."kind" = 'export' AND q."request"->>'format' = 'webm' THEN 'video' ELSE q."kind" END AS "name"
      FROM "agent_jobs" q
  )
  UPDATE "agent_jobs" j
     SET "status" = 'running', "attempt" = j."attempt" + 1, "lease_owner" = p_owner, "lease_expires_at" = now() + make_interval(secs => p_lease_seconds),
         "started_at" = coalesce(j."started_at", now())
   WHERE j."id" = (
     SELECT c."id" FROM "agent_jobs" c
      WHERE c."id" IN (SELECT l."id" FROM "lane" l WHERE l."name" = p_kind)
        AND (c."status" = 'queued' OR (c."status" = 'running' AND c."lease_expires_at" < now()))
        AND NOT EXISTS (SELECT 1 FROM "lane" r WHERE r."org_id" = c."org_id" AND r."name" = p_kind AND r."status" = 'running' AND r."lease_expires_at" >= now())
      -- Whoever was served longest ago; within an organization, a job left behind goes before a new one.
      ORDER BY (SELECT max(s."started_at") FROM "lane" s WHERE s."org_id" = c."org_id" AND s."name" = p_kind) NULLS FIRST,
               (c."status" = 'running') DESC, c."created_at", c."id"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
  RETURNING j."id", j."org_id";
END;
$$;
