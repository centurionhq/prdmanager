ALTER TABLE "agent_conversations" ALTER COLUMN "document_id" DROP NOT NULL;--> statement-breakpoint
-- SDD-140/WO-893, hand-edited: project_id is added nullable, filled from each conversation's document and only
-- then made NOT NULL. RLS is forced on both tables, so it is lifted for the backfill in case the migration
-- role does not bypass it; the migrator runs in one transaction, so no one ever observes them unforced.
ALTER TABLE "agent_conversations" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_conversations" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "agent_conversations" SET "project_id" = "documents"."project_id" FROM "documents" WHERE "documents"."id" = "agent_conversations"."document_id";--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_conversations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_conversations" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD COLUMN "card" jsonb;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_project_org_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_conversations_project_owner_idx" ON "agent_conversations" USING btree ("project_id","owner_id","updated_at");