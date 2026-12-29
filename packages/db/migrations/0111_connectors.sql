CREATE TABLE "project_connectors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret" text,
	"min_interval_seconds" integer NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempted_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_failure_at" timestamp with time zone,
	"cached_data" jsonb,
	CONSTRAINT "project_connectors_name_length" CHECK (char_length("project_connectors"."name") BETWEEN 1 AND 80),
	CONSTRAINT "project_connectors_interval" CHECK ("project_connectors"."min_interval_seconds" BETWEEN 60 AND 86400),
	CONSTRAINT "project_connectors_cache_size" CHECK (octet_length("project_connectors"."cached_data"::text) <= 600000)
);
--> statement-breakpoint
ALTER TABLE "project_connectors" ADD CONSTRAINT "project_connectors_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_connectors" ADD CONSTRAINT "project_connectors_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_connectors" ADD CONSTRAINT "project_connectors_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_connectors_key_idx" ON "project_connectors" USING btree ("project_id","key");--> statement-breakpoint
CREATE INDEX "project_connectors_org_id_idx" ON "project_connectors" USING btree ("org_id");--> statement-breakpoint
-- SDD-156/WO-1101, hand-appended: tenant isolation as everywhere else. No screen deletes a connector.
ALTER TABLE "project_connectors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_connectors" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "project_connectors_tenant_isolation" ON "project_connectors"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "project_connectors" TO prdm_app;
