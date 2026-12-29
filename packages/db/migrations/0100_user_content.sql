CREATE TABLE "user_content" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"when_to_use" text NOT NULL,
	"kinds" jsonb NOT NULL,
	"files" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"reason" text,
	CONSTRAINT "user_content_type" CHECK ("user_content"."type" IN ('skill', 'template')),
	CONSTRAINT "user_content_status" CHECK ("user_content"."status" IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "user_content_name_length" CHECK (char_length("user_content"."name") BETWEEN 1 AND 100),
	CONSTRAINT "user_content_when_length" CHECK (char_length("user_content"."when_to_use") BETWEEN 1 AND 300),
	CONSTRAINT "user_content_files_size" CHECK (octet_length("user_content"."files"::text) <= 600000),
	CONSTRAINT "user_content_review" CHECK (("user_content"."status" = 'pending') = ("user_content"."reviewed_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "user_content" ADD CONSTRAINT "user_content_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_content" ADD CONSTRAINT "user_content_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_content" ADD CONSTRAINT "user_content_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_content" ADD CONSTRAINT "user_content_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_content_name_idx" ON "user_content" USING btree ("project_id","type","name");--> statement-breakpoint
CREATE INDEX "user_content_org_id_idx" ON "user_content" USING btree ("org_id");--> statement-breakpoint
-- SDD-154/WO-1036, hand-appended: tenant isolation as everywhere else. Content is replaced and reviewed,
-- never deleted.
ALTER TABLE "user_content" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "user_content" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "user_content_tenant_isolation" ON "user_content"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "user_content" TO prdm_app;
