CREATE TABLE "organization_whatsapp_configs" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"waba_id" text NOT NULL,
	"phone_number_id" text NOT NULL,
	"display_phone_number" text DEFAULT '' NOT NULL,
	"verified_name" text,
	"encrypted_access_token" text NOT NULL,
	"is_coexistence" boolean DEFAULT false NOT NULL,
	"use_platform_fallback" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'CONNECTED' NOT NULL,
	"quality_rating" text DEFAULT 'UNKNOWN' NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_whatsapp_configs_status_check" CHECK ("organization_whatsapp_configs"."status" IN ('CONNECTED', 'DISCONNECTED', 'RESTRICTED', 'ERROR')),
	CONSTRAINT "organization_whatsapp_configs_quality_check" CHECK ("organization_whatsapp_configs"."quality_rating" IN ('GREEN', 'YELLOW', 'RED', 'UNKNOWN'))
);
--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD COLUMN "provider_error_code" text;--> statement-breakpoint
ALTER TABLE "organization_whatsapp_configs" ADD CONSTRAINT "organization_whatsapp_configs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_whatsapp_configs_org_unique_idx" ON "organization_whatsapp_configs" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_whatsapp_configs_phone_unique_idx" ON "organization_whatsapp_configs" USING btree ("phone_number_id");--> statement-breakpoint
CREATE INDEX "organization_whatsapp_configs_waba_idx" ON "organization_whatsapp_configs" USING btree ("waba_id");