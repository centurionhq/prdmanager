ALTER TABLE "agent_messages" ADD COLUMN "reasoning_content" text;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "cache_hit_tokens" integer;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "cache_miss_tokens" integer;--> statement-breakpoint
ALTER TABLE "agent_messages" ADD COLUMN "reasoning_tokens" integer;