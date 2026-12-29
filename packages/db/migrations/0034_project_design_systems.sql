CREATE TABLE "project_design_systems" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"system_id" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_design_systems" ADD CONSTRAINT "project_design_systems_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_design_systems" ADD CONSTRAINT "project_design_systems_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_design_systems" ADD CONSTRAINT "project_design_systems_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_design_systems_org_id_idx" ON "project_design_systems" USING btree ("org_id");--> statement-breakpoint
-- SDD-141/WO-939, hand-appended: tenant isolation as everywhere else.
ALTER TABLE "project_design_systems" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_design_systems" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "project_design_systems_tenant_isolation" ON "project_design_systems"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "project_design_systems" TO prdm_app;--> statement-breakpoint
GRANT UPDATE ("system_id", "updated_by", "updated_at") ON TABLE "project_design_systems" TO prdm_app;
