CREATE TYPE "public"."design_comment_status" AS ENUM('open', 'resolved');--> statement-breakpoint
CREATE TABLE "design_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"path" text NOT NULL,
	"anchor" jsonb NOT NULL,
	"snapshot" jsonb NOT NULL,
	"body" text NOT NULL,
	"status" "design_comment_status" DEFAULT 'open' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" text,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "design_comments" ADD CONSTRAINT "design_comments_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_comments" ADD CONSTRAINT "design_comments_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_comments" ADD CONSTRAINT "design_comments_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_comments" ADD CONSTRAINT "design_comments_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_comments_org_id_idx" ON "design_comments" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "design_comments_design_idx" ON "design_comments" USING btree ("design_id","created_at");--> statement-breakpoint
-- SDD-142/WO-957, hand-appended: tenant isolation as everywhere else. A comment is never deleted by the
-- application and only its status moves (PRD-046 R11.3).
ALTER TABLE "design_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_comments_tenant_isolation" ON "design_comments"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_comments" TO prdm_app;--> statement-breakpoint
GRANT UPDATE ("status", "resolved_by", "resolved_at") ON TABLE "design_comments" TO prdm_app;
