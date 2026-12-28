CREATE TYPE "public"."agent_job_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "agent_job_events" (
	"org_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_job_events_pkey" PRIMARY KEY("job_id","seq")
);
--> statement-breakpoint
CREATE TABLE "agent_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"status" "agent_job_status" DEFAULT 'queued' NOT NULL,
	"request" jsonb NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"error_code" text,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "agent_jobs_id_org_id_key" UNIQUE("id","org_id")
);
--> statement-breakpoint
ALTER TABLE "agent_job_events" ADD CONSTRAINT "agent_job_events_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_job_events" ADD CONSTRAINT "agent_job_events_job_org_fk" FOREIGN KEY ("job_id","org_id") REFERENCES "public"."agent_jobs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_job_events_org_id_idx" ON "agent_job_events" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_jobs_org_created_idx" ON "agent_jobs" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_jobs_design_id_idx" ON "agent_jobs" USING btree ("design_id");--> statement-breakpoint
CREATE INDEX "agent_jobs_queue_idx" ON "agent_jobs" USING btree ("status","created_at");--> statement-breakpoint
-- SDD-141/WO-928, hand-appended: tenant isolation as everywhere else.
ALTER TABLE "agent_jobs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_jobs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_job_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_job_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "agent_jobs_tenant_isolation" ON "agent_jobs"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
CREATE POLICY "agent_job_events_tenant_isolation" ON "agent_job_events"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "agent_jobs" TO prdm_app;--> statement-breakpoint
GRANT UPDATE ("status", "attempt", "error_code", "cancel_requested", "lease_owner", "lease_expires_at", "started_at", "finished_at") ON TABLE "agent_jobs" TO prdm_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "agent_job_events" TO prdm_app;--> statement-breakpoint

-- The one queue of the server. Claiming crosses organizations, so it is a SECURITY DEFINER function that hands
-- back nothing but the job and its organization: the caller reads the rest inside that tenant. At most
-- p_concurrency jobs hold a live lease; a running job whose lease expired is taken over, or failed once it has
-- used its attempts.
CREATE FUNCTION "claim_agent_job"("p_owner" text, "p_lease_seconds" integer, "p_concurrency" integer)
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
      WHERE c."status" = 'queued' OR (c."status" = 'running' AND c."lease_expires_at" < now())
      ORDER BY c."created_at", c."id"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
   )
  RETURNING j."id", j."org_id";
END;
$$;--> statement-breakpoint

-- Where a queued job stands (1 is next), counted over every organization: only the number leaves.
CREATE FUNCTION "agent_job_queue_position"("p_job_id" uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT count(*)::integer
    FROM "agent_jobs" j, (SELECT "created_at", "id" FROM "agent_jobs" WHERE "id" = p_job_id AND "status" = 'queued') me
   WHERE j."status" = 'queued' AND (j."created_at", j."id") <= (me."created_at", me."id");
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "claim_agent_job"(text, integer, integer) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "agent_job_queue_position"(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "claim_agent_job"(text, integer, integer) TO prdm_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "agent_job_queue_position"(uuid) TO prdm_app;
