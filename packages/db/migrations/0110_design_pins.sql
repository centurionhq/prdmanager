CREATE TABLE "design_pins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"document_version_id" uuid NOT NULL,
	"design_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"section_anchor" text,
	"design_system_id" text,
	"design_system_version" integer,
	"tokens_css" text NOT NULL,
	"pinned_by" text NOT NULL,
	"pinned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_pins_revision" CHECK ("design_pins"."revision" > 0),
	CONSTRAINT "design_pins_tokens_size" CHECK (octet_length("design_pins"."tokens_css") <= 524288)
);
--> statement-breakpoint
ALTER TABLE "design_pins" ADD CONSTRAINT "design_pins_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_pins" ADD CONSTRAINT "design_pins_pinned_by_user_id_fk" FOREIGN KEY ("pinned_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_pins" ADD CONSTRAINT "design_pins_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_pins" ADD CONSTRAINT "design_pins_document_org_fk" FOREIGN KEY ("document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_pins" ADD CONSTRAINT "design_pins_document_version_fk" FOREIGN KEY ("document_version_id") REFERENCES "public"."document_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_pins" ADD CONSTRAINT "design_pins_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_pins_org_id_idx" ON "design_pins" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "design_pins_document_idx" ON "design_pins" USING btree ("document_id","design_id","seq");--> statement-breakpoint
CREATE INDEX "design_pins_design_idx" ON "design_pins" USING btree ("design_id");--> statement-breakpoint
-- SDD-168/WO-1197, hand-appended: tenant isolation as everywhere else. What was approved is only ever added
-- to: the application can neither rewrite a pin nor take one back.
ALTER TABLE "design_pins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_pins" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_pins_tenant_isolation" ON "design_pins"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_pins" TO prdm_app;
