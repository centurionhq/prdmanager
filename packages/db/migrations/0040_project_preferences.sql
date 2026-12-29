CREATE TABLE "project_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_preferences_text_length" CHECK (char_length("project_preferences"."text") BETWEEN 1 AND 500)
);
--> statement-breakpoint
ALTER TABLE "project_preferences" ADD CONSTRAINT "project_preferences_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_preferences" ADD CONSTRAINT "project_preferences_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_preferences" ADD CONSTRAINT "project_preferences_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_preferences_project_idx" ON "project_preferences" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "project_preferences_org_id_idx" ON "project_preferences" USING btree ("org_id");--> statement-breakpoint
-- SDD-154/WO-1048, hand-appended: tenant isolation as everywhere else. A preference is saved and deleted,
-- never rewritten, so the server gets no UPDATE.
ALTER TABLE "project_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "project_preferences" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "project_preferences_tenant_isolation" ON "project_preferences"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE "project_preferences" TO prdm_app;
