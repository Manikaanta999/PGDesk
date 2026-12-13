CREATE TABLE "notification_outbox" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"property_id" integer NOT NULL,
	"tenant_id" integer NOT NULL,
	"invoice_id" integer NOT NULL,
	"channel" text NOT NULL,
	"notification_type" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"provider_message_id" text,
	"delivered_at" timestamp,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_outbox_channel_check" CHECK ("notification_outbox"."channel" IN ('EMAIL', 'WHATSAPP')),
	CONSTRAINT "notification_outbox_type_check" CHECK ("notification_outbox"."notification_type" = 'RENT_REMINDER'),
	CONSTRAINT "notification_outbox_status_check" CHECK ("notification_outbox"."status" IN ('PENDING', 'PROCESSING', 'DELIVERED', 'FAILED', 'SKIPPED')),
	CONSTRAINT "notification_outbox_attempt_count_check" CHECK ("notification_outbox"."attempt_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "email_notification_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "email_notification_consent_at" timestamp;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "email_notification_opt_out_at" timestamp;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "whatsapp_notification_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "whatsapp_notification_consent_at" timestamp;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "whatsapp_notification_opt_out_at" timestamp;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_outbox_idempotency_idx" ON "notification_outbox" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "notification_outbox_due_idx" ON "notification_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "notification_outbox_tenant_idx" ON "notification_outbox" USING btree ("tenant_id","created_at");