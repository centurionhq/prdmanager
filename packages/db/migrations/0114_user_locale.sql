-- Hand-written (WO-1382): the language each user chose for the interface.
CREATE TABLE "user_locale" (
	"user_id" text PRIMARY KEY NOT NULL,
	"locale" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_locale_locale_check" CHECK ("user_locale"."locale" IN ('en', 'zh', 'es'))
);
--> statement-breakpoint
ALTER TABLE "user_locale" ADD CONSTRAINT "user_locale_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Like `user_work_profile`: a global table 1:1 with `user`, not tenant data, so it has no org_id and no
-- row-level security. No DELETE: the row leaves only through the user's own cascade.
GRANT SELECT, INSERT, UPDATE ON TABLE "user_locale" TO prdm_app;
