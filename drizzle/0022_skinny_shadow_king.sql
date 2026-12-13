CREATE TABLE "coupon_redemptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"coupon_id" integer NOT NULL,
	"organization_id" integer NOT NULL,
	"subscription_id" integer,
	"subscription_invoice_id" integer,
	"discount_applied_paise" bigint NOT NULL,
	"subtotal_before_discount_paise" bigint NOT NULL,
	"status" text DEFAULT 'APPLIED' NOT NULL,
	"idempotency_key" text NOT NULL,
	"redeemed_by_user_id" integer,
	"redeemed_at" timestamp DEFAULT now() NOT NULL,
	"reversed_at" timestamp,
	"reversal_reason" text,
	CONSTRAINT "coupon_redemptions_money_check" CHECK ("coupon_redemptions"."discount_applied_paise" >= 0
        AND "coupon_redemptions"."subtotal_before_discount_paise" >= 0
        AND "coupon_redemptions"."discount_applied_paise" <= "coupon_redemptions"."subtotal_before_discount_paise"),
	CONSTRAINT "coupon_redemptions_status_check" CHECK ("coupon_redemptions"."status" IN ('APPLIED', 'REVERSED'))
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"discount_type" text NOT NULL,
	"discount_value" bigint NOT NULL,
	"max_discount_cap_paise" bigint,
	"min_invoice_subtotal_paise" bigint DEFAULT 0 NOT NULL,
	"starts_at" timestamp NOT NULL,
	"expires_at" timestamp,
	"is_active" boolean DEFAULT true NOT NULL,
	"retired_at" timestamp,
	"retired_by_user_id" integer,
	"max_total_redemptions" integer,
	"max_redemptions_per_org" integer,
	"current_redemptions_count" integer DEFAULT 0 NOT NULL,
	"eligible_plans" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"allowed_billing_periods" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"new_customer_eligible" boolean DEFAULT true NOT NULL,
	"existing_customer_eligible" boolean DEFAULT true NOT NULL,
	"first_subscription_eligible" boolean DEFAULT true NOT NULL,
	"renewal_eligible" boolean DEFAULT true NOT NULL,
	"min_bed_count" integer,
	"max_bed_count" integer,
	"min_tenant_count" integer,
	"max_tenant_count" integer,
	"restrict_to_assigned_orgs" boolean DEFAULT false NOT NULL,
	"stackable" boolean DEFAULT false NOT NULL,
	"created_by_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_nonempty_check" CHECK (length(trim("coupons"."code")) > 0),
	CONSTRAINT "coupons_discount_type_check" CHECK ("coupons"."discount_type" IN ('PERCENTAGE', 'FIXED_AMOUNT')),
	CONSTRAINT "coupons_discount_value_check" CHECK ("coupons"."discount_value" > 0 AND ("coupons"."discount_type" <> 'PERCENTAGE' OR "coupons"."discount_value" <= 10000)),
	CONSTRAINT "coupons_money_nonnegative_check" CHECK (("coupons"."max_discount_cap_paise" IS NULL OR "coupons"."max_discount_cap_paise" >= 0)
        AND "coupons"."min_invoice_subtotal_paise" >= 0),
	CONSTRAINT "coupons_date_window_check" CHECK ("coupons"."expires_at" IS NULL OR "coupons"."expires_at" > "coupons"."starts_at"),
	CONSTRAINT "coupons_redemption_limits_check" CHECK (("coupons"."max_total_redemptions" IS NULL OR "coupons"."max_total_redemptions" > 0)
        AND ("coupons"."max_redemptions_per_org" IS NULL OR "coupons"."max_redemptions_per_org" > 0)
        AND "coupons"."current_redemptions_count" >= 0),
	CONSTRAINT "coupons_bed_bounds_check" CHECK (("coupons"."min_bed_count" IS NULL OR "coupons"."min_bed_count" >= 0)
        AND ("coupons"."max_bed_count" IS NULL OR "coupons"."max_bed_count" >= 0)
        AND ("coupons"."min_bed_count" IS NULL OR "coupons"."max_bed_count" IS NULL OR "coupons"."max_bed_count" >= "coupons"."min_bed_count")),
	CONSTRAINT "coupons_tenant_bounds_check" CHECK (("coupons"."min_tenant_count" IS NULL OR "coupons"."min_tenant_count" >= 0)
        AND ("coupons"."max_tenant_count" IS NULL OR "coupons"."max_tenant_count" >= 0)
        AND ("coupons"."min_tenant_count" IS NULL OR "coupons"."max_tenant_count" IS NULL OR "coupons"."max_tenant_count" >= "coupons"."min_tenant_count"))
);
--> statement-breakpoint
CREATE TABLE "notification_pricing_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer,
	"provider" text NOT NULL,
	"channel" text NOT NULL,
	"message_category" text NOT NULL,
	"funding_source" text DEFAULT 'PLATFORM' NOT NULL,
	"unit_cost_paise" bigint DEFAULT 0 NOT NULL,
	"customer_charge_paise" bigint DEFAULT 0 NOT NULL,
	"included_allowance_per_month" integer DEFAULT 0 NOT NULL,
	"free_quota_per_bed_per_month" integer DEFAULT 0 NOT NULL,
	"overage_pricing_confirmed" boolean DEFAULT false NOT NULL,
	"effective_from" timestamp DEFAULT now() NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_pricing_provider_check" CHECK ("notification_pricing_rules"."provider" IN ('RESEND', 'META_WHATSAPP', 'IN_APP')),
	CONSTRAINT "notification_pricing_channel_check" CHECK ("notification_pricing_rules"."channel" IN ('EMAIL', 'WHATSAPP', 'IN_APP')),
	CONSTRAINT "notification_pricing_funding_check" CHECK ("notification_pricing_rules"."funding_source" IN ('PLATFORM', 'OWNER', 'FREE')),
	CONSTRAINT "notification_pricing_money_check" CHECK ("notification_pricing_rules"."unit_cost_paise" >= 0
        AND "notification_pricing_rules"."customer_charge_paise" >= 0
        AND "notification_pricing_rules"."included_allowance_per_month" >= 0
        AND "notification_pricing_rules"."free_quota_per_bed_per_month" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_usage_ledger" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"outbox_id" integer,
	"channel" text NOT NULL,
	"provider" text NOT NULL,
	"message_category" text NOT NULL,
	"funding_source" text NOT NULL,
	"unit_quantity" integer DEFAULT 1 NOT NULL,
	"provider_cost_paise" bigint DEFAULT 0 NOT NULL,
	"customer_charge_paise" bigint DEFAULT 0 NOT NULL,
	"delivery_state" text NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"billing_status" text DEFAULT 'RECORDED' NOT NULL,
	"idempotency_key" text NOT NULL,
	"recorded_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_usage_channel_check" CHECK ("notification_usage_ledger"."channel" IN ('EMAIL', 'WHATSAPP', 'IN_APP')),
	CONSTRAINT "notification_usage_provider_check" CHECK ("notification_usage_ledger"."provider" IN ('RESEND', 'META_WHATSAPP', 'IN_APP')),
	CONSTRAINT "notification_usage_funding_check" CHECK ("notification_usage_ledger"."funding_source" IN ('PLATFORM', 'OWNER', 'FREE')),
	CONSTRAINT "notification_usage_money_check" CHECK ("notification_usage_ledger"."unit_quantity" >= 0
        AND "notification_usage_ledger"."provider_cost_paise" >= 0
        AND "notification_usage_ledger"."customer_charge_paise" >= 0
        AND "notification_usage_ledger"."retry_count" >= 0),
	CONSTRAINT "notification_usage_billing_status_check" CHECK ("notification_usage_ledger"."billing_status" IN ('RECORDED', 'DEDUCTED', 'FREE_QUOTA', 'PLATFORM_FUNDED', 'INSUFFICIENT_BALANCE', 'WAIVED'))
);
--> statement-breakpoint
CREATE TABLE "organization_coupon_assignments" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"coupon_id" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"assigned_by_user_id" integer NOT NULL,
	"removed_by_user_id" integer,
	"removed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organization_pricing_assignments" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"rule_id" text NOT NULL,
	"assignment_type" text DEFAULT 'ORG_OVERRIDE' NOT NULL,
	"custom_per_bed_paise" bigint,
	"custom_fixed_platform_paise" bigint,
	"custom_minimum_monthly_paise" bigint,
	"effective_from" timestamp DEFAULT now() NOT NULL,
	"effective_to" timestamp,
	"price_lock_until" timestamp,
	"is_active" boolean DEFAULT true NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"assigned_by_user_id" integer NOT NULL,
	"revoked_by_user_id" integer,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "org_pricing_assignments_type_check" CHECK ("organization_pricing_assignments"."assignment_type" IN ('ORG_OVERRIDE', 'CUSTOM_NEGOTIATED', 'ORG_PROMOTIONAL')),
	CONSTRAINT "org_pricing_assignments_custom_money_check" CHECK (("organization_pricing_assignments"."custom_per_bed_paise" IS NULL OR "organization_pricing_assignments"."custom_per_bed_paise" >= 0)
        AND ("organization_pricing_assignments"."custom_fixed_platform_paise" IS NULL OR "organization_pricing_assignments"."custom_fixed_platform_paise" >= 0)
        AND ("organization_pricing_assignments"."custom_minimum_monthly_paise" IS NULL OR "organization_pricing_assignments"."custom_minimum_monthly_paise" >= 0)),
	CONSTRAINT "org_pricing_assignments_window_check" CHECK ("organization_pricing_assignments"."effective_to" IS NULL OR "organization_pricing_assignments"."effective_to" > "organization_pricing_assignments"."effective_from")
);
--> statement-breakpoint
CREATE TABLE "owner_wallets" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"balance_paise" bigint DEFAULT 0 NOT NULL,
	"minimum_balance_paise" bigint DEFAULT 10000 NOT NULL,
	"low_balance_threshold_paise" bigint DEFAULT 10000 NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "owner_wallets_balance_nonnegative_check" CHECK ("owner_wallets"."balance_paise" >= 0
        AND "owner_wallets"."minimum_balance_paise" >= 0
        AND "owner_wallets"."low_balance_threshold_paise" >= 0),
	CONSTRAINT "owner_wallets_status_check" CHECK ("owner_wallets"."status" IN ('ACTIVE', 'PAUSED', 'FROZEN'))
);
--> statement-breakpoint
CREATE TABLE "payment_webhook_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"signature_verified" boolean DEFAULT false NOT NULL,
	"processing_status" text DEFAULT 'RECEIVED' NOT NULL,
	"payload_hash" text NOT NULL,
	"payload_json" jsonb NOT NULL,
	"error_message" text,
	"received_at" timestamp DEFAULT now() NOT NULL,
	"processed_at" timestamp,
	CONSTRAINT "payment_webhook_events_provider_check" CHECK ("payment_webhook_events"."provider" IN ('SANDBOX', 'RAZORPAY')),
	CONSTRAINT "payment_webhook_events_status_check" CHECK ("payment_webhook_events"."processing_status" IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED'))
);
--> statement-breakpoint
CREATE TABLE "platform_demo_lead_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"lead_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"note" text,
	"actor_user_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_demo_leads" (
	"id" serial PRIMARY KEY NOT NULL,
	"hostel_name" text NOT NULL,
	"contact_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"city" text NOT NULL,
	"estimated_bed_count" integer NOT NULL,
	"contact_preference" text DEFAULT 'PHONE' NOT NULL,
	"status" text DEFAULT 'NEW' NOT NULL,
	"follow_up_status" text DEFAULT 'PENDING' NOT NULL,
	"follow_up_at" timestamp,
	"internal_notes" text DEFAULT '' NOT NULL,
	"source" text DEFAULT 'PUBLIC_DEMO_FORM' NOT NULL,
	"submission_fingerprint" text NOT NULL,
	"converted_organization_id" integer,
	"converted_by_user_id" integer,
	"converted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_demo_leads_beds_check" CHECK ("platform_demo_leads"."estimated_bed_count" >= 0),
	CONSTRAINT "platform_demo_leads_contact_pref_check" CHECK ("platform_demo_leads"."contact_preference" IN ('PHONE', 'WHATSAPP', 'EMAIL')),
	CONSTRAINT "platform_demo_leads_status_check" CHECK ("platform_demo_leads"."status" IN ('NEW', 'CONTACTED', 'DEMO_SCHEDULED', 'CONVERTED', 'REJECTED', 'LOST'))
);
--> statement-breakpoint
CREATE TABLE "platform_settings_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"version_number" integer NOT NULL,
	"trial_duration_days" integer DEFAULT 30 NOT NULL,
	"grace_period_days" integer DEFAULT 7 NOT NULL,
	"default_billing_period" text DEFAULT 'UNCONFIRMED' NOT NULL,
	"commercial_rule_confirmed" boolean DEFAULT false NOT NULL,
	"intro_eligibility_unit" text DEFAULT 'NONE' NOT NULL,
	"intro_eligibility_threshold" integer,
	"payment_retry_max_attempts" integer DEFAULT 3 NOT NULL,
	"payment_retry_backoff_hours" integer DEFAULT 24 NOT NULL,
	"expiry_behavior" text DEFAULT 'READ_ONLY_GRACE' NOT NULL,
	"suspension_policy" text DEFAULT 'MANUAL_AND_AUTO_PAST_DUE' NOT NULL,
	"wallet_low_balance_threshold_paise" bigint DEFAULT 10000 NOT NULL,
	"wallet_insufficient_balance_policy" text DEFAULT 'PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP' NOT NULL,
	"plan_entitlements_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"notification_funding_policy_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"commercial_descriptions_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_user_id" integer NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"effective_from" timestamp DEFAULT now() NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "platform_settings_version_number_check" CHECK ("platform_settings_versions"."version_number" >= 1),
	CONSTRAINT "platform_settings_trial_days_check" CHECK ("platform_settings_versions"."trial_duration_days" > 0),
	CONSTRAINT "platform_settings_grace_days_check" CHECK ("platform_settings_versions"."grace_period_days" >= 0),
	CONSTRAINT "platform_settings_billing_period_check" CHECK ("platform_settings_versions"."default_billing_period" IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM', 'UNCONFIRMED')),
	CONSTRAINT "platform_settings_intro_unit_check" CHECK ("platform_settings_versions"."intro_eligibility_unit" IN ('NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS')),
	CONSTRAINT "platform_settings_intro_threshold_check" CHECK ("platform_settings_versions"."intro_eligibility_threshold" IS NULL OR "platform_settings_versions"."intro_eligibility_threshold" >= 0),
	CONSTRAINT "platform_settings_retry_attempts_check" CHECK ("platform_settings_versions"."payment_retry_max_attempts" >= 0),
	CONSTRAINT "platform_settings_retry_backoff_check" CHECK ("platform_settings_versions"."payment_retry_backoff_hours" >= 0),
	CONSTRAINT "platform_settings_expiry_behavior_check" CHECK ("platform_settings_versions"."expiry_behavior" IN ('READ_ONLY_GRACE', 'SUSPEND_WRITES', 'LOCK_PORTAL')),
	CONSTRAINT "platform_settings_wallet_threshold_check" CHECK ("platform_settings_versions"."wallet_low_balance_threshold_paise" >= 0),
	CONSTRAINT "platform_settings_wallet_policy_check" CHECK ("platform_settings_versions"."wallet_insufficient_balance_policy" IN ('PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP', 'BLOCK_OWNER_FUNDED', 'ALLOW_POSTPAID_GRACE'))
);
--> statement-breakpoint
CREATE TABLE "pricing_rules" (
	"rule_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"scope" text DEFAULT 'GLOBAL_DEFAULT' NOT NULL,
	"pricing_model" text DEFAULT 'PER_BED_PLUS_PLATFORM' NOT NULL,
	"offer" text,
	"plan_tier" text,
	"billing_period" text DEFAULT 'MONTHLY' NOT NULL,
	"custom_billing_months" integer,
	"per_bed_charge_paise" bigint DEFAULT 0 NOT NULL,
	"fixed_platform_charge_paise" bigint DEFAULT 0 NOT NULL,
	"additional_property_charge_paise" bigint DEFAULT 0 NOT NULL,
	"minimum_monthly_paise" bigint DEFAULT 0 NOT NULL,
	"annual_discount_basis_points" integer DEFAULT 0 NOT NULL,
	"gst_rate_basis_points" integer DEFAULT 0 NOT NULL,
	"gst_enabled" boolean DEFAULT false NOT NULL,
	"min_bed_count" integer,
	"max_bed_count" integer,
	"min_tenant_count" integer,
	"max_tenant_count" integer,
	"intro_eligibility_unit" text DEFAULT 'NONE' NOT NULL,
	"intro_eligibility_threshold" integer,
	"first_year_eligible" boolean DEFAULT true NOT NULL,
	"renewal_eligible" boolean DEFAULT true NOT NULL,
	"introductory_eligible" boolean DEFAULT false NOT NULL,
	"commercial_rule_confirmed" boolean DEFAULT false NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"replaces_rule_id" text,
	"created_by_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"published_by_user_id" integer,
	"published_at" timestamp,
	"retired_by_user_id" integer,
	"retired_at" timestamp,
	CONSTRAINT "pricing_rules_id_nonempty_check" CHECK (length(trim("pricing_rules"."rule_id")) > 0),
	CONSTRAINT "pricing_rules_name_nonempty_check" CHECK (length(trim("pricing_rules"."name")) > 0),
	CONSTRAINT "pricing_rules_scope_check" CHECK ("pricing_rules"."scope" IN ('GLOBAL_DEFAULT', 'PLAN_SPECIFIC', 'NEW_ORG', 'EXISTING_ORG', 'GLOBAL_PROMOTIONAL', 'ORG_PROMOTIONAL', 'ORG_OVERRIDE', 'CUSTOM_NEGOTIATED')),
	CONSTRAINT "pricing_rules_model_check" CHECK ("pricing_rules"."pricing_model" IN ('PER_BED_PLUS_PLATFORM', 'FLAT_RATE', 'TIERED', 'CUSTOM')),
	CONSTRAINT "pricing_rules_offer_check" CHECK ("pricing_rules"."offer" IS NULL OR "pricing_rules"."offer" IN ('LAUNCH', 'STANDARD')),
	CONSTRAINT "pricing_rules_plan_tier_check" CHECK ("pricing_rules"."plan_tier" IS NULL OR "pricing_rules"."plan_tier" IN ('FREE', 'STARTER', 'GROWTH', 'ENTERPRISE')),
	CONSTRAINT "pricing_rules_billing_period_check" CHECK ("pricing_rules"."billing_period" IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')),
	CONSTRAINT "pricing_rules_custom_months_check" CHECK (("pricing_rules"."billing_period" <> 'CUSTOM' AND "pricing_rules"."custom_billing_months" IS NULL) OR ("pricing_rules"."billing_period" = 'CUSTOM' AND "pricing_rules"."custom_billing_months" IS NOT NULL AND "pricing_rules"."custom_billing_months" > 0)),
	CONSTRAINT "pricing_rules_money_nonnegative_check" CHECK ("pricing_rules"."per_bed_charge_paise" >= 0
        AND "pricing_rules"."fixed_platform_charge_paise" >= 0
        AND "pricing_rules"."additional_property_charge_paise" >= 0
        AND "pricing_rules"."minimum_monthly_paise" >= 0),
	CONSTRAINT "pricing_rules_discount_bps_check" CHECK ("pricing_rules"."annual_discount_basis_points" BETWEEN 0 AND 10000 AND "pricing_rules"."gst_rate_basis_points" BETWEEN 0 AND 10000),
	CONSTRAINT "pricing_rules_bed_bounds_check" CHECK (("pricing_rules"."min_bed_count" IS NULL OR "pricing_rules"."min_bed_count" >= 0)
        AND ("pricing_rules"."max_bed_count" IS NULL OR "pricing_rules"."max_bed_count" >= 0)
        AND ("pricing_rules"."min_bed_count" IS NULL OR "pricing_rules"."max_bed_count" IS NULL OR "pricing_rules"."max_bed_count" >= "pricing_rules"."min_bed_count")),
	CONSTRAINT "pricing_rules_tenant_bounds_check" CHECK (("pricing_rules"."min_tenant_count" IS NULL OR "pricing_rules"."min_tenant_count" >= 0)
        AND ("pricing_rules"."max_tenant_count" IS NULL OR "pricing_rules"."max_tenant_count" >= 0)
        AND ("pricing_rules"."min_tenant_count" IS NULL OR "pricing_rules"."max_tenant_count" IS NULL OR "pricing_rules"."max_tenant_count" >= "pricing_rules"."min_tenant_count")),
	CONSTRAINT "pricing_rules_intro_unit_check" CHECK ("pricing_rules"."intro_eligibility_unit" IN ('NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS')),
	CONSTRAINT "pricing_rules_intro_threshold_check" CHECK ("pricing_rules"."intro_eligibility_threshold" IS NULL OR "pricing_rules"."intro_eligibility_threshold" >= 0),
	CONSTRAINT "pricing_rules_effective_window_check" CHECK ("pricing_rules"."effective_to" IS NULL OR "pricing_rules"."effective_to" >= "pricing_rules"."effective_from"),
	CONSTRAINT "pricing_rules_status_check" CHECK ("pricing_rules"."status" IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
	CONSTRAINT "pricing_rules_revision_check" CHECK ("pricing_rules"."revision" >= 1)
);
--> statement-breakpoint
CREATE TABLE "subscription_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"subscription_id" integer NOT NULL,
	"organization_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_user_id" integer,
	"reason" text,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscription_invoice_line_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"subscription_invoice_id" integer NOT NULL,
	"line_type" text NOT NULL,
	"description" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_amount_paise" bigint NOT NULL,
	"amount_paise" bigint NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_invoice_line_items_qty_check" CHECK ("subscription_invoice_line_items"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "subscription_invoices" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"subscription_id" integer NOT NULL,
	"invoice_number" text NOT NULL,
	"billing_period" text NOT NULL,
	"period_start" timestamp NOT NULL,
	"period_end" timestamp NOT NULL,
	"due_date" timestamp NOT NULL,
	"status" text DEFAULT 'ISSUED' NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"billable_properties_count" integer DEFAULT 1 NOT NULL,
	"billable_beds_count" integer DEFAULT 0 NOT NULL,
	"subtotal_paise" bigint NOT NULL,
	"annual_discount_paise" bigint DEFAULT 0 NOT NULL,
	"coupon_discount_paise" bigint DEFAULT 0 NOT NULL,
	"taxable_amount_paise" bigint NOT NULL,
	"tax_paise" bigint DEFAULT 0 NOT NULL,
	"total_paise" bigint NOT NULL,
	"paid_paise" bigint DEFAULT 0 NOT NULL,
	"pricing_snapshot_json" jsonb NOT NULL,
	"coupon_snapshot_json" jsonb,
	"idempotency_key" text NOT NULL,
	"issued_at" timestamp DEFAULT now() NOT NULL,
	"paid_at" timestamp,
	"voided_at" timestamp,
	"notes" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_invoices_billing_period_check" CHECK ("subscription_invoices"."billing_period" IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')),
	CONSTRAINT "subscription_invoices_status_check" CHECK ("subscription_invoices"."status" IN ('DRAFT', 'ISSUED', 'PAID', 'PARTIALLY_PAID', 'PAST_DUE', 'VOID', 'REFUNDED')),
	CONSTRAINT "subscription_invoices_counts_check" CHECK ("subscription_invoices"."billable_properties_count" >= 0 AND "subscription_invoices"."billable_beds_count" >= 0),
	CONSTRAINT "subscription_invoices_money_nonnegative_check" CHECK ("subscription_invoices"."subtotal_paise" >= 0
        AND "subscription_invoices"."annual_discount_paise" >= 0
        AND "subscription_invoices"."coupon_discount_paise" >= 0
        AND "subscription_invoices"."taxable_amount_paise" >= 0
        AND "subscription_invoices"."tax_paise" >= 0
        AND "subscription_invoices"."total_paise" >= 0
        AND "subscription_invoices"."paid_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "subscription_payment_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"subscription_id" integer NOT NULL,
	"subscription_invoice_id" integer NOT NULL,
	"provider" text DEFAULT 'SANDBOX' NOT NULL,
	"provider_order_id" text,
	"provider_payment_id" text,
	"amount_paise" bigint NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"status" text DEFAULT 'CREATED' NOT NULL,
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"failure_code" text,
	"failure_reason" text,
	"next_retry_at" timestamp,
	"idempotency_key" text NOT NULL,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"initiated_by_user_id" integer,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sub_payment_attempts_provider_check" CHECK ("subscription_payment_attempts"."provider" IN ('SANDBOX', 'RAZORPAY', 'MANUAL_ADMIN')),
	CONSTRAINT "sub_payment_attempts_amount_check" CHECK ("subscription_payment_attempts"."amount_paise" > 0),
	CONSTRAINT "sub_payment_attempts_status_check" CHECK ("subscription_payment_attempts"."status" IN ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REFUNDED')),
	CONSTRAINT "sub_payment_attempts_attempt_num_check" CHECK ("subscription_payment_attempts"."attempt_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "subscription_refunds" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"subscription_invoice_id" integer NOT NULL,
	"payment_attempt_id" integer NOT NULL,
	"provider" text DEFAULT 'SANDBOX' NOT NULL,
	"provider_refund_id" text,
	"amount_paise" bigint NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"reason" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"initiated_by_user_id" integer,
	"processed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_refunds_amount_check" CHECK ("subscription_refunds"."amount_paise" > 0),
	CONSTRAINT "subscription_refunds_status_check" CHECK ("subscription_refunds"."status" IN ('PENDING', 'SUCCEEDED', 'FAILED'))
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"plan_tier" text DEFAULT 'GROWTH' NOT NULL,
	"status" text DEFAULT 'PILOT' NOT NULL,
	"billing_period" text DEFAULT 'MONTHLY' NOT NULL,
	"pricing_rule_id" text,
	"pricing_version_id" text,
	"activation_event" text,
	"activated_at" timestamp,
	"trial_started_at" timestamp,
	"trial_ends_at" timestamp,
	"current_period_start" timestamp,
	"current_period_end" timestamp,
	"renewal_at" timestamp,
	"grace_ends_at" timestamp,
	"price_lock_until" timestamp,
	"cancelled_at" timestamp,
	"cancellation_reason" text,
	"suspended_at" timestamp,
	"suspension_reason" text,
	"expired_at" timestamp,
	"auto_renew" boolean DEFAULT true NOT NULL,
	"is_first_subscription" boolean DEFAULT true NOT NULL,
	"created_by_user_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_plan_tier_check" CHECK ("subscriptions"."plan_tier" IN ('FREE', 'STARTER', 'GROWTH', 'ENTERPRISE')),
	CONSTRAINT "subscriptions_status_check" CHECK ("subscriptions"."status" IN ('PILOT', 'TRIALING', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED')),
	CONSTRAINT "subscriptions_billing_period_check" CHECK ("subscriptions"."billing_period" IN ('MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM')),
	CONSTRAINT "subscriptions_trial_window_check" CHECK ("subscriptions"."trial_started_at" IS NULL OR "subscriptions"."trial_ends_at" IS NULL OR "subscriptions"."trial_ends_at" > "subscriptions"."trial_started_at")
);
--> statement-breakpoint
CREATE TABLE "wallet_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"wallet_id" integer NOT NULL,
	"organization_id" integer NOT NULL,
	"transaction_type" text NOT NULL,
	"direction" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"balance_after_paise" bigint NOT NULL,
	"reason" text NOT NULL,
	"usage_ledger_id" integer,
	"idempotency_key" text NOT NULL,
	"actor_user_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_transactions_type_check" CHECK ("wallet_transactions"."transaction_type" IN ('CREDIT', 'DEBIT', 'ADMIN_ADJUSTMENT', 'REFUND', 'USAGE_DEDUCTION')),
	CONSTRAINT "wallet_transactions_direction_check" CHECK ("wallet_transactions"."direction" IN ('CREDIT', 'DEBIT')),
	CONSTRAINT "wallet_transactions_money_check" CHECK ("wallet_transactions"."amount_paise" > 0 AND "wallet_transactions"."balance_after_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_type_check";--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_subscription_invoice_id_subscription_invoices_id_fk" FOREIGN KEY ("subscription_invoice_id") REFERENCES "public"."subscription_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_redeemed_by_user_id_users_id_fk" FOREIGN KEY ("redeemed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_retired_by_user_id_users_id_fk" FOREIGN KEY ("retired_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_pricing_rules" ADD CONSTRAINT "notification_pricing_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_pricing_rules" ADD CONSTRAINT "notification_pricing_rules_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_usage_ledger" ADD CONSTRAINT "notification_usage_ledger_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_usage_ledger" ADD CONSTRAINT "notification_usage_ledger_outbox_id_notification_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."notification_outbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_coupon_assignments" ADD CONSTRAINT "organization_coupon_assignments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_coupon_assignments" ADD CONSTRAINT "organization_coupon_assignments_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_coupon_assignments" ADD CONSTRAINT "organization_coupon_assignments_assigned_by_user_id_users_id_fk" FOREIGN KEY ("assigned_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_coupon_assignments" ADD CONSTRAINT "organization_coupon_assignments_removed_by_user_id_users_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_pricing_assignments" ADD CONSTRAINT "organization_pricing_assignments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_pricing_assignments" ADD CONSTRAINT "organization_pricing_assignments_rule_id_pricing_rules_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."pricing_rules"("rule_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_pricing_assignments" ADD CONSTRAINT "organization_pricing_assignments_assigned_by_user_id_users_id_fk" FOREIGN KEY ("assigned_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_pricing_assignments" ADD CONSTRAINT "organization_pricing_assignments_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_wallets" ADD CONSTRAINT "owner_wallets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_demo_lead_events" ADD CONSTRAINT "platform_demo_lead_events_lead_id_platform_demo_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."platform_demo_leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_demo_lead_events" ADD CONSTRAINT "platform_demo_lead_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_demo_leads" ADD CONSTRAINT "platform_demo_leads_converted_organization_id_organizations_id_fk" FOREIGN KEY ("converted_organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_demo_leads" ADD CONSTRAINT "platform_demo_leads_converted_by_user_id_users_id_fk" FOREIGN KEY ("converted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_settings_versions" ADD CONSTRAINT "platform_settings_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_published_by_user_id_users_id_fk" FOREIGN KEY ("published_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_retired_by_user_id_users_id_fk" FOREIGN KEY ("retired_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_invoice_line_items" ADD CONSTRAINT "subscription_invoice_line_items_subscription_invoice_id_subscription_invoices_id_fk" FOREIGN KEY ("subscription_invoice_id") REFERENCES "public"."subscription_invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_payment_attempts" ADD CONSTRAINT "subscription_payment_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_payment_attempts" ADD CONSTRAINT "subscription_payment_attempts_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_payment_attempts" ADD CONSTRAINT "subscription_payment_attempts_subscription_invoice_id_subscription_invoices_id_fk" FOREIGN KEY ("subscription_invoice_id") REFERENCES "public"."subscription_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_payment_attempts" ADD CONSTRAINT "subscription_payment_attempts_initiated_by_user_id_users_id_fk" FOREIGN KEY ("initiated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_refunds" ADD CONSTRAINT "subscription_refunds_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_refunds" ADD CONSTRAINT "subscription_refunds_subscription_invoice_id_subscription_invoices_id_fk" FOREIGN KEY ("subscription_invoice_id") REFERENCES "public"."subscription_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_refunds" ADD CONSTRAINT "subscription_refunds_payment_attempt_id_subscription_payment_attempts_id_fk" FOREIGN KEY ("payment_attempt_id") REFERENCES "public"."subscription_payment_attempts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_refunds" ADD CONSTRAINT "subscription_refunds_initiated_by_user_id_users_id_fk" FOREIGN KEY ("initiated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pricing_rule_id_pricing_rules_rule_id_fk" FOREIGN KEY ("pricing_rule_id") REFERENCES "public"."pricing_rules"("rule_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pricing_version_id_pricing_versions_version_id_fk" FOREIGN KEY ("pricing_version_id") REFERENCES "public"."pricing_versions"("version_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_wallet_id_owner_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."owner_wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_usage_ledger_id_notification_usage_ledger_id_fk" FOREIGN KEY ("usage_ledger_id") REFERENCES "public"."notification_usage_ledger"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_redemptions_org_idempotency_idx" ON "coupon_redemptions" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_redemptions_coupon_invoice_idx" ON "coupon_redemptions" USING btree ("coupon_id","subscription_invoice_id") WHERE "coupon_redemptions"."subscription_invoice_id" IS NOT NULL AND "coupon_redemptions"."status" = 'APPLIED';--> statement-breakpoint
CREATE INDEX "coupon_redemptions_coupon_org_idx" ON "coupon_redemptions" USING btree ("coupon_id","organization_id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_org_idx" ON "coupon_redemptions" USING btree ("organization_id","redeemed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_code_idx" ON "coupons" USING btree ("code");--> statement-breakpoint
CREATE INDEX "coupons_active_dates_idx" ON "coupons" USING btree ("is_active","starts_at","expires_at");--> statement-breakpoint
CREATE INDEX "notification_pricing_rules_lookup_idx" ON "notification_pricing_rules" USING btree ("organization_id","channel","message_category","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_usage_ledger_idempotency_idx" ON "notification_usage_ledger" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_usage_ledger_outbox_idx" ON "notification_usage_ledger" USING btree ("outbox_id") WHERE "notification_usage_ledger"."outbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notification_usage_ledger_org_recorded_idx" ON "notification_usage_ledger" USING btree ("organization_id","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "org_coupon_assignments_org_coupon_idx" ON "organization_coupon_assignments" USING btree ("organization_id","coupon_id");--> statement-breakpoint
CREATE INDEX "org_coupon_assignments_coupon_idx" ON "organization_coupon_assignments" USING btree ("coupon_id","is_active");--> statement-breakpoint
CREATE INDEX "org_pricing_assignments_org_idx" ON "organization_pricing_assignments" USING btree ("organization_id","is_active");--> statement-breakpoint
CREATE INDEX "org_pricing_assignments_rule_idx" ON "organization_pricing_assignments" USING btree ("rule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "org_pricing_assignments_active_unique_idx" ON "organization_pricing_assignments" USING btree ("organization_id","rule_id") WHERE "organization_pricing_assignments"."is_active" IS TRUE;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_wallets_org_idx" ON "owner_wallets" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_webhook_events_provider_event_idx" ON "payment_webhook_events" USING btree ("provider","event_id");--> statement-breakpoint
CREATE INDEX "payment_webhook_events_received_idx" ON "payment_webhook_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "platform_demo_lead_events_lead_idx" ON "platform_demo_lead_events" USING btree ("lead_id","created_at");--> statement-breakpoint
CREATE INDEX "platform_demo_leads_status_idx" ON "platform_demo_leads" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "platform_demo_leads_email_idx" ON "platform_demo_leads" USING btree ("email");--> statement-breakpoint
CREATE INDEX "platform_demo_leads_fingerprint_idx" ON "platform_demo_leads" USING btree ("submission_fingerprint","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_settings_versions_number_idx" ON "platform_settings_versions" USING btree ("version_number");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_settings_versions_active_idx" ON "platform_settings_versions" USING btree ("is_active") WHERE "platform_settings_versions"."is_active" IS TRUE;--> statement-breakpoint
CREATE INDEX "platform_settings_versions_effective_idx" ON "platform_settings_versions" USING btree ("effective_from");--> statement-breakpoint
CREATE INDEX "pricing_rules_status_scope_effective_idx" ON "pricing_rules" USING btree ("status","scope","effective_from");--> statement-breakpoint
CREATE INDEX "pricing_rules_priority_idx" ON "pricing_rules" USING btree ("priority","effective_from");--> statement-breakpoint
CREATE INDEX "pricing_rules_plan_tier_idx" ON "pricing_rules" USING btree ("plan_tier");--> statement-breakpoint
CREATE INDEX "subscription_events_sub_created_idx" ON "subscription_events" USING btree ("subscription_id","created_at");--> statement-breakpoint
CREATE INDEX "subscription_events_org_created_idx" ON "subscription_events" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "subscription_invoice_line_items_invoice_idx" ON "subscription_invoice_line_items" USING btree ("subscription_invoice_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_invoices_number_idx" ON "subscription_invoices" USING btree ("invoice_number");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_invoices_org_idempotency_idx" ON "subscription_invoices" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "subscription_invoices_org_status_idx" ON "subscription_invoices" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "subscription_invoices_sub_idx" ON "subscription_invoices" USING btree ("subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sub_payment_attempts_org_idempotency_idx" ON "subscription_payment_attempts" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sub_payment_attempts_invoice_idx" ON "subscription_payment_attempts" USING btree ("subscription_invoice_id","status");--> statement-breakpoint
CREATE INDEX "sub_payment_attempts_provider_order_idx" ON "subscription_payment_attempts" USING btree ("provider","provider_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_refunds_org_idempotency_idx" ON "subscription_refunds" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "subscription_refunds_invoice_idx" ON "subscription_refunds" USING btree ("subscription_invoice_id");--> statement-breakpoint
CREATE INDEX "subscriptions_org_idx" ON "subscriptions" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "subscriptions_renewal_idx" ON "subscriptions" USING btree ("renewal_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_transactions_org_idempotency_idx" ON "wallet_transactions" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "wallet_transactions_wallet_created_idx" ON "wallet_transactions" USING btree ("wallet_id","created_at");--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_type_check" CHECK ("notification_outbox"."notification_type" IN ('RENT_REMINDER', 'INVOICE_ISSUED', 'PAYMENT_RECEIPT', 'COMPLAINT_UPDATE', 'NOTICE_BROADCAST', 'OWNER_INVITATION', 'TENANT_INVITATION', 'TENANT_ADMISSION', 'AUTH_OTP', 'PASSWORD_RESET', 'SUBSCRIPTION_ALERT'));