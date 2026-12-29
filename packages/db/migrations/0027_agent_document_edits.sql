ALTER TYPE "public"."document_version_reason" ADD VALUE 'agent_edit';--> statement-breakpoint
CREATE TABLE "agent_document_edits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"anchor_start" text,
	"anchor_end" text,
	"text_before" text,
	"text_after" text,
	"fields" jsonb,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	"undone_by" text,
	CONSTRAINT "agent_document_edits_text_group" CHECK (num_nonnulls("agent_document_edits"."anchor_start", "agent_document_edits"."anchor_end", "agent_document_edits"."text_before", "agent_document_edits"."text_after") IN (0, 4)),
	CONSTRAINT "agent_document_edits_has_change" CHECK ("agent_document_edits"."text_before" IS NOT NULL OR "agent_document_edits"."fields" IS NOT NULL),
	CONSTRAINT "agent_document_edits_undo_group" CHECK (("agent_document_edits"."undone_at" IS NULL) = ("agent_document_edits"."undone_by" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "agent_document_edits" ADD CONSTRAINT "agent_document_edits_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_document_edits" ADD CONSTRAINT "agent_document_edits_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_document_edits" ADD CONSTRAINT "agent_document_edits_undone_by_user_id_fk" FOREIGN KEY ("undone_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_document_edits" ADD CONSTRAINT "agent_document_edits_conversation_org_fk" FOREIGN KEY ("conversation_id","org_id") REFERENCES "public"."agent_conversations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_document_edits" ADD CONSTRAINT "agent_document_edits_document_org_fk" FOREIGN KEY ("document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_document_edits_org_id_idx" ON "agent_document_edits" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "agent_document_edits_conversation_id_idx" ON "agent_document_edits" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "agent_document_edits_document_id_idx" ON "agent_document_edits" USING btree ("document_id");--> statement-breakpoint

-- SDD-140/WO-894, hand-appended: same tenant isolation as every other tenant table. prdm_app inserts a change
-- and may afterwards only set (or clear) its undo marks; it can neither rewrite nor delete it.
ALTER TABLE "agent_document_edits" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "agent_document_edits" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "agent_document_edits_tenant_isolation" ON "agent_document_edits"
  USING ("org_id" = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK ("org_id" = NULLIF(current_setting('app.org_id', true), ''));
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "agent_document_edits" TO prdm_app;
--> statement-breakpoint
GRANT UPDATE ("undone_at", "undone_by") ON TABLE "agent_document_edits" TO prdm_app;
