ALTER TABLE "agent_conversations" ADD COLUMN "forked_from_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD COLUMN "document_attached_seq" integer;--> statement-breakpoint
ALTER TABLE "agent_conversations" ADD CONSTRAINT "agent_conversations_forked_from_org_fk" FOREIGN KEY ("forked_from_id","org_id") REFERENCES "public"."agent_conversations"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_conversations_forked_from_id_idx" ON "agent_conversations" USING btree ("forked_from_id");--> statement-breakpoint
-- SDD-154/WO-1051, hand-appended: a conversation that already had its document got it with the confirmation
-- message of its draft card; a fork from before that message does not take the document.
UPDATE "agent_conversations" c SET "document_attached_seq" = m."seq" - 1
  FROM (
    SELECT DISTINCT ON ("conversation_id") "conversation_id", "seq" FROM "agent_messages"
     WHERE "role" = 'user' AND "content" LIKE 'Confirmé: se creó el borrador %'
     ORDER BY "conversation_id", "seq"
  ) m
 WHERE m."conversation_id" = c."id" AND c."origin" = 'construir' AND c."document_id" IS NOT NULL;
