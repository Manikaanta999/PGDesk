CREATE TABLE "email_delivery_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer,
	"actor_user_id" integer,
	"recipient_hash" text NOT NULL,
	"email_type" text DEFAULT 'OTHER' NOT NULL,
	"channel" text DEFAULT 'resend' NOT NULL,
	"status" text DEFAULT 'RESERVED' NOT NULL,
	"provider_message_id" text,
	"error_code" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "email_delivery_logs_status_check" CHECK ("email_delivery_logs"."status" IN ('RESERVED', 'SENT', 'FAILED'))
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "screenshot_sha256" text;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "content_sha256" text;--> statement-breakpoint
ALTER TABLE "email_delivery_logs" ADD CONSTRAINT "email_delivery_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_delivery_logs" ADD CONSTRAINT "email_delivery_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_delivery_logs_created_status_idx" ON "email_delivery_logs" USING btree ("created_at","status");--> statement-breakpoint
CREATE INDEX "email_delivery_logs_org_created_idx" ON "email_delivery_logs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_active_org_screenshot_sha256_unique_idx" ON "payments" USING btree ("organization_id","screenshot_sha256") WHERE "payments"."screenshot_sha256" IS NOT NULL AND "payments"."source" <> 'REVERSAL' AND "payments"."approval_status" IN ('PENDING_APPROVAL', 'APPROVED');--> statement-breakpoint
CREATE INDEX "uploaded_files_org_sha256_idx" ON "uploaded_files" USING btree ("organization_id","content_sha256") WHERE "uploaded_files"."content_sha256" IS NOT NULL;