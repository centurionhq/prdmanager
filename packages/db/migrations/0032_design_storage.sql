CREATE TYPE "public"."design_kind" AS ENUM('web_prototype', 'mobile_app', 'wireframe', 'dashboard', 'landing', 'document', 'deck', 'graphic', 'email');--> statement-breakpoint
CREATE TYPE "public"."design_revision_origin" AS ENUM('agent', 'manual', 'restore');--> statement-breakpoint
CREATE TABLE "design_file_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"path" text NOT NULL,
	"version" integer NOT NULL,
	"content" text NOT NULL,
	"bytes" integer NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_file_versions_design_path_version_key" UNIQUE("design_id","path","version")
);
--> statement-breakpoint
CREATE TABLE "design_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"path" text NOT NULL,
	"version" integer NOT NULL,
	"content" text NOT NULL,
	"bytes" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_files_design_path_key" UNIQUE("design_id","path"),
	CONSTRAINT "design_files_size" CHECK (octet_length("design_files"."content") <= 1048576)
);
--> statement-breakpoint
CREATE TABLE "design_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"conversation_id" uuid,
	"document_id" uuid,
	"section_anchor" text,
	"title" text NOT NULL,
	"kind" "design_kind" NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_projects_id_org_id_key" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "design_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"design_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"origin" "design_revision_origin" NOT NULL,
	"summary" text NOT NULL,
	"files" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "design_revisions_design_number_key" UNIQUE("design_id","number")
);
--> statement-breakpoint
ALTER TABLE "design_file_versions" ADD CONSTRAINT "design_file_versions_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_file_versions" ADD CONSTRAINT "design_file_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_file_versions" ADD CONSTRAINT "design_file_versions_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_files" ADD CONSTRAINT "design_files_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_files" ADD CONSTRAINT "design_files_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_projects" ADD CONSTRAINT "design_projects_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_projects" ADD CONSTRAINT "design_projects_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_projects" ADD CONSTRAINT "design_projects_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_projects" ADD CONSTRAINT "design_projects_conversation_org_fk" FOREIGN KEY ("conversation_id","org_id") REFERENCES "public"."agent_conversations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_projects" ADD CONSTRAINT "design_projects_document_org_fk" FOREIGN KEY ("document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_revisions" ADD CONSTRAINT "design_revisions_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_revisions" ADD CONSTRAINT "design_revisions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "design_revisions" ADD CONSTRAINT "design_revisions_design_org_fk" FOREIGN KEY ("design_id","org_id") REFERENCES "public"."design_projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "design_file_versions_org_id_idx" ON "design_file_versions" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "design_files_org_id_idx" ON "design_files" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "design_projects_org_id_idx" ON "design_projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "design_projects_project_idx" ON "design_projects" USING btree ("project_id","updated_at");--> statement-breakpoint
CREATE INDEX "design_projects_conversation_id_idx" ON "design_projects" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "design_projects_document_id_idx" ON "design_projects" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "design_revisions_org_id_idx" ON "design_revisions" USING btree ("org_id");--> statement-breakpoint
-- SDD-141/WO-919, hand-appended: same tenant isolation as every other tenant table. File versions and revisions
-- are append-only for prdm_app; a design only moves what it may change.
ALTER TABLE "design_projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_file_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_file_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "design_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "design_projects_tenant_isolation" ON "design_projects"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
CREATE POLICY "design_files_tenant_isolation" ON "design_files"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
CREATE POLICY "design_file_versions_tenant_isolation" ON "design_file_versions"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
CREATE POLICY "design_revisions_tenant_isolation" ON "design_revisions"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_projects" TO prdm_app;--> statement-breakpoint
GRANT UPDATE ("title", "document_id", "section_anchor", "revision", "updated_at") ON TABLE "design_projects" TO prdm_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "design_files" TO prdm_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_file_versions" TO prdm_app;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "design_revisions" TO prdm_app;
