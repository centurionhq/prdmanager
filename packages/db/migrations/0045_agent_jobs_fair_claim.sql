-- SDD-159 M2, hand-written: one job running per organization, and organizations take turns. Without it one of
-- them could fill the whole queue ahead of everybody else.
CREATE OR REPLACE FUNCTION "claim_agent_job"("p_owner" text, "p_lease_seconds" integer, "p_concurrency" integer)
RETURNS TABLE("job_id" uuid, "org_id" text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('prdm:agent-jobs'));
  UPDATE "agent_jobs" j SET "status" = 'failed', "error_code" = 'interrupted', "finished_at" = now(), "lease_owner" = NULL, "lease_expires_at" = NULL
   WHERE j."status" = 'running' AND j."lease_expires_at" < now() AND j."attempt" >= j."max_attempts";
  IF (SELECT count(*) FROM "agent_jobs" j WHERE j."status" = 'running' AND j."lease_expires_at" >= now()) >= p_concurrency THEN
    RETURN;
  END IF;
  RETURN QUERY
  UPDATE "agent_jobs" j
     SET "status" = 'running', "attempt" = j."attempt" + 1, "lease_owner" = p_owner, "lease_expires_at" = now() + make_interval(secs => p_lease_seconds),
         "started_at" = coalesce(j."started_at", now())
   WHERE j."id" = (
     SELECT c."id" FROM "agent_jobs" c
      WHERE (c."status" = 'queued' OR (c."status" = 'running' AND c."lease_expires_at" < now()))
        AND NOT EXISTS (SELECT 1 FROM "agent_jobs" r WHERE r."org_id" = c."org_id" AND r."status" = 'running' AND r."lease_expires_at" >= now())
      -- Whoever was served longest ago; within an organization, a job left behind goes before a new one.
      ORDER BY (SELECT max(s."started_at") FROM "agent_jobs" s WHERE s."org_id" = c."org_id") NULLS FIRST,
               (c."status" = 'running') DESC, c."created_at", c."id"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
  RETURNING j."id", j."org_id";
END;
$$;--> statement-breakpoint

-- Where a queued job stands (1 is next) with that order: every organization's first job, then every second one.
CREATE OR REPLACE FUNCTION "agent_job_queue_position"("p_job_id" uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce((
    SELECT p."position" FROM (
      SELECT q."id", (row_number() OVER (ORDER BY q."turn", q."served" NULLS FIRST, q."created_at", q."id"))::integer AS "position"
        FROM (
          SELECT j."id", j."created_at",
                 row_number() OVER (PARTITION BY j."org_id" ORDER BY j."created_at", j."id") AS "turn",
                 (SELECT max(s."started_at") FROM "agent_jobs" s WHERE s."org_id" = j."org_id") AS "served"
            FROM "agent_jobs" j
           WHERE j."status" = 'queued'
        ) q
    ) p
    WHERE p."id" = p_job_id
  ), 0);
$$;
