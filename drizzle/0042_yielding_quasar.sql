CREATE TABLE "pending_registrations" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"property_id" integer NOT NULL,
	"room_id" integer,
	"preferred_bed_id" integer,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"college_or_workplace" text,
	"joining_month" text,
	"password_hash" text,
	"google_uid" text,
	"google_email" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"rejection_reason" text,
	"reviewed_by_user_id" integer,
	"reviewed_at" timestamp,
	"approved_tenant_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pending_registrations_status_check" CHECK ("pending_registrations"."status" IN ('PENDING', 'APPROVED', 'REJECTED')),
	CONSTRAINT "pending_registrations_credential_check" CHECK ("pending_registrations"."password_hash" IS NOT NULL OR "pending_registrations"."google_uid" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "self_registration_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "join_code" text;--> statement-breakpoint
ALTER TABLE "pending_registrations" ADD CONSTRAINT "pending_registrations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_registrations" ADD CONSTRAINT "pending_registrations_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_registrations" ADD CONSTRAINT "pending_registrations_room_id_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."rooms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_registrations" ADD CONSTRAINT "pending_registrations_preferred_bed_id_beds_id_fk" FOREIGN KEY ("preferred_bed_id") REFERENCES "public"."beds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_registrations" ADD CONSTRAINT "pending_registrations_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_registrations" ADD CONSTRAINT "pending_registrations_approved_tenant_id_tenants_id_fk" FOREIGN KEY ("approved_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pending_registrations_org_idx" ON "pending_registrations" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "pending_registrations_prop_status_room_idx" ON "pending_registrations" USING btree ("property_id","status","room_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pending_registrations_prop_phone_pending_idx" ON "pending_registrations" USING btree ("property_id","phone") WHERE "pending_registrations"."status" = 'PENDING';--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_join_code_check" CHECK ("properties"."join_code" IS NULL OR "properties"."join_code" ~ '^[0-9]{4}$');