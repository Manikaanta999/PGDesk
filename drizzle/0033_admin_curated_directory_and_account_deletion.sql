CREATE TABLE "hostel_claim_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"property_id" integer NOT NULL,
	"organization_id" integer NOT NULL,
	"claimant_name" text NOT NULL,
	"claimant_email" text NOT NULL,
	"claimant_phone" text NOT NULL,
	"verification_note" text DEFAULT '' NOT NULL,
	"requested_account_tier" text DEFAULT 'LISTING_ONLY' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"reviewed_by_user_id" integer,
	"reviewed_at" timestamp with time zone,
	"invitation_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hostel_claim_requests_tier_check" CHECK ("hostel_claim_requests"."requested_account_tier" IN ('LISTING_ONLY', 'LISTING_AND_SOFTWARE')),
	CONSTRAINT "hostel_claim_requests_status_check" CHECK ("hostel_claim_requests"."status" IN ('PENDING', 'INVITATION_SENT', 'APPROVED', 'REJECTED'))
);
--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "listing_origin" text DEFAULT 'OWNER_CREATED' NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "owner_claim_status" text DEFAULT 'CLAIMED' NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "owner_configured_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "delete_account_code_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "delete_account_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "delete_account_failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "delete_account_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "hostel_claim_requests" ADD CONSTRAINT "hostel_claim_requests_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hostel_claim_requests" ADD CONSTRAINT "hostel_claim_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hostel_claim_requests" ADD CONSTRAINT "hostel_claim_requests_reviewed_by_user_id_users_id_fk" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hostel_claim_requests" ADD CONSTRAINT "hostel_claim_requests_invitation_id_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."invitations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hostel_claim_requests_property_idx" ON "hostel_claim_requests" USING btree ("property_id","status");--> statement-breakpoint
CREATE INDEX "hostel_claim_requests_org_idx" ON "hostel_claim_requests" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "hostel_claim_requests_created_idx" ON "hostel_claim_requests" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_listing_origin_check" CHECK ("properties"."listing_origin" IN ('OWNER_CREATED', 'ADMIN_CURATED'));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_owner_claim_status_check" CHECK ("properties"."owner_claim_status" IN ('UNCLAIMED', 'CLAIMED', 'CONFIGURED'));