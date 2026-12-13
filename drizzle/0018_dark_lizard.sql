CREATE TABLE "pricing_versions" (
	"version_id" text PRIMARY KEY NOT NULL,
	"offer" text NOT NULL,
	"effective_from" date NOT NULL,
	"first_property_monthly_paise" bigint NOT NULL,
	"additional_property_monthly_paise" bigint NOT NULL,
	"per_bed_monthly_paise" bigint NOT NULL,
	"minimum_monthly_paise" bigint NOT NULL,
	"annual_discount_basis_points" integer NOT NULL,
	"trial_duration_days" integer NOT NULL,
	"price_lock_months" integer,
	"whatsapp_utility_per_message_paise" bigint NOT NULL,
	"whatsapp_marketing_per_message_paise" bigint NOT NULL,
	"email_free_per_bed_per_month" integer NOT NULL,
	"in_app_per_message_paise" bigint NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"created_by_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"published_by_user_id" integer,
	"published_at" timestamp,
	CONSTRAINT "pricing_versions_version_id_nonempty_check" CHECK (length(trim("pricing_versions"."version_id")) > 0),
	CONSTRAINT "pricing_versions_offer_check" CHECK ("pricing_versions"."offer" IN ('LAUNCH', 'STANDARD')),
	CONSTRAINT "pricing_versions_status_check" CHECK ("pricing_versions"."status" IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
	CONSTRAINT "pricing_versions_money_nonnegative_check" CHECK ("pricing_versions"."first_property_monthly_paise" >= 0
        AND "pricing_versions"."additional_property_monthly_paise" >= 0
        AND "pricing_versions"."per_bed_monthly_paise" >= 0
        AND "pricing_versions"."minimum_monthly_paise" >= 0
        AND "pricing_versions"."whatsapp_utility_per_message_paise" >= 0
        AND "pricing_versions"."whatsapp_marketing_per_message_paise" >= 0
        AND "pricing_versions"."in_app_per_message_paise" = 0),
	CONSTRAINT "pricing_versions_annual_discount_check" CHECK ("pricing_versions"."annual_discount_basis_points" BETWEEN 0 AND 10000),
	CONSTRAINT "pricing_versions_trial_duration_check" CHECK ("pricing_versions"."trial_duration_days" > 0),
	CONSTRAINT "pricing_versions_price_lock_check" CHECK ("pricing_versions"."price_lock_months" IS NULL OR "pricing_versions"."price_lock_months" >= 0),
	CONSTRAINT "pricing_versions_email_allowance_check" CHECK ("pricing_versions"."email_free_per_bed_per_month" >= 0),
	CONSTRAINT "pricing_versions_publication_metadata_check" CHECK (("pricing_versions"."status" = 'DRAFT' AND "pricing_versions"."published_by_user_id" IS NULL AND "pricing_versions"."published_at" IS NULL)
        OR ("pricing_versions"."status" IN ('PUBLISHED', 'RETIRED') AND "pricing_versions"."published_by_user_id" IS NOT NULL AND "pricing_versions"."published_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD CONSTRAINT "pricing_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD CONSTRAINT "pricing_versions_published_by_user_id_users_id_fk" FOREIGN KEY ("published_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pricing_versions_offer_effective_unique_idx" ON "pricing_versions" USING btree ("offer","effective_from");--> statement-breakpoint
CREATE INDEX "pricing_versions_status_effective_idx" ON "pricing_versions" USING btree ("status","effective_from");--> statement-breakpoint
CREATE INDEX "pricing_versions_created_by_idx" ON "pricing_versions" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE FUNCTION "public"."enforce_pricing_version_lifecycle"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		IF OLD."status" <> 'DRAFT' THEN
			RAISE EXCEPTION 'Published or retired pricing versions cannot be deleted.' USING ERRCODE = '55000';
		END IF;
		RETURN OLD;
	END IF;

	IF TG_OP = 'INSERT' THEN
		IF NEW."status" <> 'DRAFT' THEN
			RAISE EXCEPTION 'Pricing versions must be created as drafts.' USING ERRCODE = '55000';
		END IF;
		IF NOT EXISTS (
			SELECT 1
			FROM "public"."users" AS u
			INNER JOIN "public"."organizations" AS o ON o."id" = u."organization_id"
			WHERE u."id" = NEW."created_by_user_id"
				AND u."role" = 'ADMIN'
				AND u."is_active" IS TRUE
				AND o."slug" = 'pgdesk-platform'
		) THEN
			RAISE EXCEPTION 'Pricing versions must be created by an active platform administrator.' USING ERRCODE = '42501';
		END IF;
		NEW."created_at" := now();
		RETURN NEW;
	END IF;

	IF OLD."status" <> 'DRAFT' THEN
		IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
			RAISE EXCEPTION 'Published pricing fields are immutable.' USING ERRCODE = '55000';
		END IF;
		IF OLD."status" = 'RETIRED' AND NEW."status" <> 'RETIRED' THEN
			RAISE EXCEPTION 'Retired pricing versions cannot be reactivated.' USING ERRCODE = '55000';
		END IF;
		IF OLD."status" = 'PUBLISHED' AND NEW."status" NOT IN ('PUBLISHED', 'RETIRED') THEN
			RAISE EXCEPTION 'Published pricing versions may only be retired.' USING ERRCODE = '55000';
		END IF;
		RETURN NEW;
	END IF;

	IF NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id"
		OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
		RAISE EXCEPTION 'Pricing version creator metadata is immutable.' USING ERRCODE = '55000';
	END IF;

	IF NEW."status" NOT IN ('DRAFT', 'PUBLISHED') THEN
		RAISE EXCEPTION 'Draft pricing versions may only remain drafts or be published.' USING ERRCODE = '55000';
	END IF;

	IF NEW."status" = 'PUBLISHED' THEN
		IF NOT EXISTS (
			SELECT 1
			FROM "public"."users" AS u
			INNER JOIN "public"."organizations" AS o ON o."id" = u."organization_id"
			WHERE u."id" = NEW."published_by_user_id"
				AND u."role" = 'ADMIN'
				AND u."is_active" IS TRUE
				AND o."slug" = 'pgdesk-platform'
		) THEN
			RAISE EXCEPTION 'Pricing versions must be published by an active platform administrator.' USING ERRCODE = '42501';
		END IF;
		NEW."published_at" := now();
	END IF;

	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "pricing_versions_lifecycle_trigger"
	BEFORE INSERT OR UPDATE OR DELETE ON "public"."pricing_versions"
	FOR EACH ROW EXECUTE FUNCTION "public"."enforce_pricing_version_lifecycle"();
--> statement-breakpoint
CREATE FUNCTION "public"."prevent_pricing_versions_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'Pricing versions cannot be truncated.' USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "pricing_versions_no_truncate_trigger"
	BEFORE TRUNCATE ON "public"."pricing_versions"
	FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_pricing_versions_truncate"();