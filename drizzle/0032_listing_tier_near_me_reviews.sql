CREATE TABLE "property_reviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"property_id" integer NOT NULL,
	"reviewer_user_id" integer,
	"reviewer_name" text NOT NULL,
	"stay_duration_label" text DEFAULT 'Verified Resident' NOT NULL,
	"rating" integer NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"comment" text NOT NULL,
	"is_verified_stay" boolean DEFAULT false NOT NULL,
	"moderation_status" text DEFAULT 'APPROVED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "property_reviews_rating_check" CHECK ("property_reviews"."rating" >= 1 AND "property_reviews"."rating" <= 5),
	CONSTRAINT "property_reviews_moderation_check" CHECK ("property_reviews"."moderation_status" IN ('APPROVED', 'PENDING', 'HIDDEN'))
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "account_tier" text DEFAULT 'LISTING_AND_SOFTWARE' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_demo_leads" ADD COLUMN "requested_account_tier" text DEFAULT 'LISTING_AND_SOFTWARE' NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_settings_versions" ADD COLUMN "listing_monthly_price_paise" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_settings_versions" ADD COLUMN "show_listing_price_publicly" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "latitude" double precision;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "longitude" double precision;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "nearby_landmarks" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "room_pricing_summary" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "property_reviews" ADD CONSTRAINT "property_reviews_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_reviews" ADD CONSTRAINT "property_reviews_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "property_reviews" ADD CONSTRAINT "property_reviews_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "property_reviews_property_status_idx" ON "property_reviews" USING btree ("property_id","moderation_status","created_at");--> statement-breakpoint
CREATE INDEX "property_reviews_org_idx" ON "property_reviews" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_account_tier_check" CHECK ("organizations"."account_tier" IN ('LISTING_ONLY', 'LISTING_AND_SOFTWARE'));--> statement-breakpoint
ALTER TABLE "platform_demo_leads" ADD CONSTRAINT "platform_demo_leads_requested_tier_check" CHECK ("platform_demo_leads"."requested_account_tier" IN ('LISTING_ONLY', 'LISTING_AND_SOFTWARE'));--> statement-breakpoint
ALTER TABLE "platform_settings_versions" ADD CONSTRAINT "platform_settings_listing_price_check" CHECK ("platform_settings_versions"."listing_monthly_price_paise" >= 0);--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_latitude_check" CHECK ("properties"."latitude" IS NULL OR ("properties"."latitude" >= -90 AND "properties"."latitude" <= 90));--> statement-breakpoint
ALTER TABLE "properties" ADD CONSTRAINT "properties_longitude_check" CHECK ("properties"."longitude" IS NULL OR ("properties"."longitude" >= -180 AND "properties"."longitude" <= 180));