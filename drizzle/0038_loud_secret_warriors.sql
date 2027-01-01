ALTER TABLE "invoices" DROP CONSTRAINT "invoices_source_check";--> statement-breakpoint
DROP INDEX "invoices_tenant_period_normal_idx";--> statement-breakpoint
DROP INDEX "invoices_tenant_opening_balance_unique_idx";--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "is_historical_import" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "original_rent_amount" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_tenant_period_monthly_idx" ON "invoices" USING btree ("tenant_id","period_year","period_month") WHERE "invoices"."source" IN ('NORMAL', 'HISTORICAL_ARREAR');--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_source_check" CHECK ("invoices"."source" IN ('NORMAL', 'OPENING_BALANCE', 'HISTORICAL_ARREAR'));--> statement-breakpoint
UPDATE "properties" SET "automation_enabled" = true, "logbook_activated_at" = COALESCE("logbook_activated_at", now()), "logbook_activated_by_user_id" = COALESCE("logbook_activated_by_user_id", (SELECT "id" FROM "users" WHERE "users"."organization_id" = "properties"."organization_id" ORDER BY "id" ASC LIMIT 1)) WHERE "deleted_at" IS NULL AND "record_status" = 'ACTIVE' AND "automation_enabled" = false AND EXISTS (SELECT 1 FROM "users" WHERE "users"."organization_id" = "properties"."organization_id");