ALTER TABLE "organizations" ADD COLUMN "subscription_status" text DEFAULT 'PILOT' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "trial_started_at" timestamp;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "trial_ends_at" timestamp;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "pilot_entitlement" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "subscription_updated_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_subscription_status_check" CHECK ("organizations"."subscription_status" IN ('TRIALING', 'PILOT', 'ACTIVE', 'PAST_DUE', 'EXPIRED', 'CANCELLED'));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_trial_window_check" CHECK ("organizations"."subscription_status" <> 'TRIALING' OR ("organizations"."trial_started_at" IS NOT NULL AND "organizations"."trial_ends_at" > "organizations"."trial_started_at"));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_pilot_entitlement_check" CHECK (NOT "organizations"."pilot_entitlement" OR "organizations"."subscription_status" = 'PILOT');