-- SDD-142/WO-949: what undo and redo need to walk the revisions.
--> statement-breakpoint
CREATE TYPE "public"."design_history_step" AS ENUM('undo', 'redo');--> statement-breakpoint
ALTER TABLE "design_revisions" ADD COLUMN "restored_from" integer;--> statement-breakpoint
ALTER TABLE "design_revisions" ADD COLUMN "redo_to" integer;--> statement-breakpoint
ALTER TABLE "design_revisions" ADD COLUMN "history_step" "design_history_step";