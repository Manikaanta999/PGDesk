ALTER TABLE "tenants" ALTER COLUMN "monthly_rent" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "record_status" text DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "record_source" text DEFAULT 'LIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "historical_room_number" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "historical_bed_label" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "notes" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "historical_payment_notes" text;--> statement-breakpoint
CREATE INDEX "properties_record_status_idx" ON "properties" USING btree ("record_status");--> statement-breakpoint
CREATE INDEX "tenants_record_source_idx" ON "tenants" USING btree ("record_source");--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_record_status_check" CHECK ("properties"."record_status" IN ('ACTIVE', 'ARCHIVED'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_record_source_check" CHECK ("tenants"."record_source" IN ('LIVE', 'HISTORICAL_IMPORT'));--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_monthly_rent_check" CHECK ("tenants"."monthly_rent" IS NULL OR "tenants"."monthly_rent" >= 0);--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_historical_record_check" CHECK ("tenants"."record_source" <> 'HISTORICAL_IMPORT' OR ("tenants"."status" = 'LEFT' AND "tenants"."bed_id" IS NULL AND "tenants"."email_notification_consent" = false AND "tenants"."whatsapp_notification_consent" = false));