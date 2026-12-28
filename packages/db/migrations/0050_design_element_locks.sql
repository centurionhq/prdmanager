CREATE TABLE "design_element_locks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"path" text NOT NULL,
	"element_id" text NOT NULL,
	"locked_by" text NOT NULL,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_element_locks_design_path_element_key" UNIQUE("design_id","path","element_id")
);
--> statement-breakpoint
ALTER TABLE "design_element_locks" ADD CONSTRAINT "design_element_locks_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_element_locks" ADD CONSTRAINT "design_element_locks_locked_by_user_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_element_locks" ADD CONSTRAINT "design_element_locks_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_element_locks_org_id_idx" ON "design_element_locks" USING btree ("org_id");--> statement-breakpoint
-- SDD-163/WO-1171, hand-appended: tenant isolation as everywhere else. A lock is added and removed, never
-- rewritten.
ALTER TABLE "design_element_locks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_element_locks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_element_locks_tenant_isolation" ON "design_element_locks"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE "design_element_locks" TO prdm_app;
