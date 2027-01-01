DROP INDEX IF EXISTS "invitations_active_org_email_role_unique_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "users_email_idx";--> statement-breakpoint
DROP INDEX IF EXISTS "users_lower_email_unique_idx";--> statement-breakpoint
ALTER TABLE "invitations" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN IF NOT EXISTS "delivery_channel" text DEFAULT 'EMAIL' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "default_tenant_invite_channel" text DEFAULT 'WHATSAPP' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "ocr_extracted_amount" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "ocr_confidence" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "amount_mismatch_flag" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "users"
SET "phone" = CASE
  WHEN regexp_replace(coalesce("phone", ''), '\D', '', 'g') = '' THEN NULL
  WHEN length(regexp_replace("phone", '\D', '', 'g')) = 12 AND left(regexp_replace("phone", '\D', '', 'g'), 2) = '91'
    THEN substr(regexp_replace("phone", '\D', '', 'g'), 3, 10)
  WHEN length(regexp_replace("phone", '\D', '', 'g')) = 11 AND left(regexp_replace("phone", '\D', '', 'g'), 1) = '0'
    THEN substr(regexp_replace("phone", '\D', '', 'g'), 2, 10)
  WHEN length(regexp_replace("phone", '\D', '', 'g')) >= 10
    THEN right(regexp_replace("phone", '\D', '', 'g'), 10)
  ELSE NULLIF(btrim("phone"), '')
END
WHERE "phone" IS NOT NULL;--> statement-breakpoint
UPDATE "invitations"
SET "phone" = CASE
  WHEN regexp_replace(coalesce("phone", ''), '\D', '', 'g') = '' THEN NULL
  WHEN length(regexp_replace("phone", '\D', '', 'g')) = 12 AND left(regexp_replace("phone", '\D', '', 'g'), 2) = '91'
    THEN substr(regexp_replace("phone", '\D', '', 'g'), 3, 10)
  WHEN length(regexp_replace("phone", '\D', '', 'g')) = 11 AND left(regexp_replace("phone", '\D', '', 'g'), 1) = '0'
    THEN substr(regexp_replace("phone", '\D', '', 'g'), 2, 10)
  WHEN length(regexp_replace("phone", '\D', '', 'g')) >= 10
    THEN right(regexp_replace("phone", '\D', '', 'g'), 10)
  ELSE NULLIF(btrim("phone"), '')
END
WHERE "phone" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "users"
    WHERE "phone" IS NOT NULL AND "is_active" = true
    GROUP BY "phone"
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "users_active_phone_unique_idx" ON "users" USING btree ("phone") WHERE "users"."phone" IS NOT NULL AND "users"."is_active" = true;
  ELSE
    RAISE NOTICE 'Skipping users_active_phone_unique_idx because duplicate active phone rows exist in users.';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "invitations_active_org_email_role_unique_idx" ON "invitations" USING btree ("organization_id",lower(trim("email")),"role") WHERE "invitations"."email" IS NOT NULL AND "invitations"."accepted_at" IS NULL AND "invitations"."revoked_at" IS NULL AND "invitations"."expired_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_idx" ON "users" USING btree ("email") WHERE "users"."email" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_lower_email_unique_idx" ON "users" USING btree (lower(trim("email"))) WHERE "users"."email" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_delivery_channel_check') THEN
    ALTER TABLE "invitations" ADD CONSTRAINT "invitations_delivery_channel_check" CHECK ("invitations"."delivery_channel" IN ('WHATSAPP', 'EMAIL', 'BOTH', 'LINK_ONLY'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_contact_required_check') THEN
    ALTER TABLE "invitations" ADD CONSTRAINT "invitations_contact_required_check" CHECK ("invitations"."email" IS NOT NULL OR "invitations"."phone" IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organizations_default_tenant_invite_channel_check') THEN
    ALTER TABLE "organizations" ADD CONSTRAINT "organizations_default_tenant_invite_channel_check" CHECK ("organizations"."default_tenant_invite_channel" IN ('WHATSAPP', 'EMAIL', 'BOTH'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_ocr_confidence_check') THEN
    ALTER TABLE "payments" ADD CONSTRAINT "payments_ocr_confidence_check" CHECK ("payments"."ocr_confidence" IS NULL OR "payments"."ocr_confidence" IN ('HIGH', 'MEDIUM', 'LOW', 'NONE'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_email_or_phone_check') THEN
    ALTER TABLE "users" ADD CONSTRAINT "users_email_or_phone_check" CHECK ("users"."email" IS NOT NULL OR "users"."phone" IS NOT NULL);
  END IF;
END $$;
