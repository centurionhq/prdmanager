ALTER TABLE "agent_conversations" ADD COLUMN "forked_from_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD COLUMN "document_attached_seq" integer;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_forked_from_org_fk" FOREIGN KEY ("forked_from_id","org_id") REFERENCES "public"."agent_conversations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_conversations_forked_from_id_idx" ON "agent_conversations" USING btree ("forked_from_id");