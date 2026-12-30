ALTER TABLE "audit_logs" ADD COLUMN "property_id" integer;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "module" text DEFAULT 'SYSTEM' NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "event_category" text DEFAULT 'OPERATION' NOT NULL;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "previous_value" jsonb;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "new_value" jsonb;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "correlation_id" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD COLUMN "entry_status" text DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD COLUMN "corrects_entry_id" integer;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD COLUMN "voided_at" timestamp;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD COLUMN "voided_by_user_id" integer;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD COLUMN "void_reason" text;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD CONSTRAINT "daily_logbook_entries_voided_by_user_id_users_id_fk" FOREIGN KEY ("voided_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_logs_org_property_created_idx" ON "audit_logs" USING btree ("organization_id","property_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_org_module_created_idx" ON "audit_logs" USING btree ("organization_id","module","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_org_category_created_idx" ON "audit_logs" USING btree ("organization_id","event_category","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_org_actor_created_idx" ON "audit_logs" USING btree ("organization_id","actor_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "audit_logs_org_idempotency_idx" ON "audit_logs" USING btree ("organization_id","idempotency_key") WHERE "audit_logs"."idempotency_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD CONSTRAINT "daily_logbook_entries_status_check" CHECK ("daily_logbook_entries"."entry_status" IN ('ACTIVE', 'VOIDED'));