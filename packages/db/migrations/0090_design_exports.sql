CREATE TABLE "design_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"format" text NOT NULL,
	"file_name" text NOT NULL,
	"media_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"content" "bytea" NOT NULL,
	"notes" jsonb NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "design_exports_job_id_key" UNIQUE("job_id")
);
--> statement-breakpoint
ALTER TABLE "design_exports" ADD CONSTRAINT "design_exports_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_exports" ADD CONSTRAINT "design_exports_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_exports" ADD CONSTRAINT "design_exports_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_exports" ADD CONSTRAINT "design_exports_job_org_fk" FOREIGN KEY ("job_id","org_id") REFERENCES "public"."agent_jobs"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_exports_org_id_idx" ON "design_exports" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "design_exports_expires_idx" ON "design_exports" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "design_exports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_exports" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_exports_tenant_isolation" ON "design_exports"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE "design_exports" TO prdm_app;--> statement-breakpoint
-- Expired files are deleted across organizations; only how many leaves.
CREATE FUNCTION "purge_expired_exports"()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH gone AS (DELETE FROM "design_exports" WHERE "expires_at" <= now() RETURNING 1)
  SELECT count(*)::integer FROM gone;
$$;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "purge_expired_exports"() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "purge_expired_exports"() TO prdm_app;
