-- Hand-written (WO-1416, ADR-019 E5): what the screens of one design share (screens, menu, header, state
-- names, CSS and what was assumed). A later job reads it and only adds to it. Nullable: designs made before
-- have none. The tenant isolation of "design_projects" covers it.
ALTER TABLE "design_projects" ADD COLUMN "contract" jsonb;
--> statement-breakpoint
ALTER TABLE "design_projects" ADD CONSTRAINT "design_projects_contract_size" CHECK (octet_length("contract"::text) <= 262144);
--> statement-breakpoint
GRANT UPDATE ("contract") ON TABLE "design_projects" TO prdm_app;
