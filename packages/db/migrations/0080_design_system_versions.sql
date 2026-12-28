CREATE TABLE "design_systems" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text NOT NULL,
	"origin" jsonb NOT NULL,
	"version" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_systems_id_org_project_uq" UNIQUE("id","org_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "design_system_versions" (
	"system_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"document" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	CONSTRAINT "design_system_versions_pkey" PRIMARY KEY("system_id","version")
);
--> statement-breakpoint
ALTER TABLE "design_systems" ADD CONSTRAINT "design_systems_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_systems" ADD CONSTRAINT "design_systems_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_systems" ADD CONSTRAINT "design_systems_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_system_versions" ADD CONSTRAINT "design_system_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_system_versions" ADD CONSTRAINT "design_system_versions_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_system_versions" ADD CONSTRAINT "design_system_versions_system_fk" FOREIGN KEY ("system_id","org_id","project_id") REFERENCES "public"."design_systems"("id","org_id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_systems_org_project_idx" ON "design_systems" USING btree ("org_id","project_id","name");--> statement-breakpoint
-- SDD-153/WO-1001, hand-appended: tenant isolation as everywhere else, and versions that are never rewritten.
ALTER TABLE "design_systems" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_systems" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_systems_tenant_isolation" ON "design_systems"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
ALTER TABLE "design_system_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_system_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_system_versions_tenant_isolation" ON "design_system_versions"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_systems" TO prdm_app;--> statement-breakpoint
GRANT UPDATE ("name", "category", "version", "updated_at") ON TABLE "design_systems" TO prdm_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_system_versions" TO prdm_app;--> statement-breakpoint
GRANT UPDATE ("approved_by", "approved_at") ON TABLE "design_system_versions" TO prdm_app;
