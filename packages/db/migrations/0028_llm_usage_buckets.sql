CREATE TYPE "public"."llm_usage_bucket" AS ENUM('chat', 'design');--> statement-breakpoint
ALTER TABLE "llm_usage" ADD COLUMN "bucket" "llm_usage_bucket" DEFAULT 'chat' NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD COLUMN "cache_hit_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD COLUMN "cache_miss_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD COLUMN "reasoning_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_usage" DROP CONSTRAINT "llm_usage_pkey";
--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_pkey" PRIMARY KEY("org_id","usage_date","bucket");