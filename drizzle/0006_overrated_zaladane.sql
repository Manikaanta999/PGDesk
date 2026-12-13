ALTER TYPE "public"."payment_method" ADD VALUE 'UNKNOWN';--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "source" text DEFAULT 'NORMAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "source" text DEFAULT 'NORMAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "automation_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ALTER COLUMN "automation_enabled" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "logbook_activated_at" timestamp;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "logbook_activated_by_user_id" integer;--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_logbook_activated_by_user_id_users_id_fk" FOREIGN KEY ("logbook_activated_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_source_check" CHECK ("invoices"."source" IN ('NORMAL', 'OPENING_BALANCE'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_source_check" CHECK ("payments"."source" IN ('NORMAL', 'HISTORICAL_IMPORT'));