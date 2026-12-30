-- Hand-written (PRD-050, SDD-179, WO-1345): which server writes the collaborative state, `node` or `rust`.
-- One row. Every write takes the shared side of one advisory lock and reads it; the switch takes the other
-- side, so it waits for the writes under way and no write runs under an owner that has just changed.
CREATE TABLE "collab_owner" (
	"singleton" boolean PRIMARY KEY DEFAULT true CHECK ("singleton"),
	"owner" text DEFAULT 'node' NOT NULL CHECK ("owner" IN ('node', 'rust')),
	"epoch" bigint DEFAULT 1 NOT NULL,
	"switched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
INSERT INTO "collab_owner" DEFAULT VALUES;
--> statement-breakpoint
GRANT SELECT ON TABLE "collab_owner" TO prdm_app;
--> statement-breakpoint
-- For who only leaves work for the owner (`pending_editable_patch`): holds the owner still until commit.
CREATE FUNCTION "collab_lock_owner"() RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('prdm:collab-owner', 0));
  RETURN coalesce((SELECT "owner" FROM "collab_owner"), 'node');
END;
$$;
--> statement-breakpoint
-- For who writes the collaborative state: refuses any server but the owner.
CREATE FUNCTION "collab_assert_owner"("p_writer" text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_owner text := "collab_lock_owner"();
BEGIN
  IF v_owner IS DISTINCT FROM p_writer THEN
    RAISE EXCEPTION 'collaboration is owned by %, not by %', v_owner, p_writer USING ERRCODE = 'PC001';
  END IF;
END;
$$;
--> statement-breakpoint
-- For `prdm_owner` only. The epoch moves when the owner does.
CREATE FUNCTION "collab_switch_owner"("p_owner" text) RETURNS SETOF "collab_owner"
LANGUAGE plpgsql SET search_path = pg_catalog, public SET lock_timeout = '10s' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('prdm:collab-owner', 0));
  INSERT INTO "collab_owner" AS c ("owner") VALUES (p_owner)
    ON CONFLICT ("singleton") DO UPDATE SET "owner" = excluded."owner", "epoch" = c."epoch" + 1, "switched_at" = now()
    WHERE c."owner" <> excluded."owner";
  RETURN QUERY SELECT * FROM "collab_owner";
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "collab_switch_owner"(text) FROM PUBLIC;
