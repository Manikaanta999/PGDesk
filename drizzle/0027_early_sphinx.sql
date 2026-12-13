CREATE TABLE "notification_campaign_recipients" (
	"id" serial PRIMARY KEY NOT NULL,
	"campaign_id" integer NOT NULL,
	"tenant_id" integer NOT NULL,
	"invoice_id" integer NOT NULL,
	"channel" text NOT NULL,
	"pricing_rule_id" integer,
	"funding_source" text NOT NULL,
	"provider_cost_paise" bigint NOT NULL,
	"customer_charge_paise" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"outbox_id" integer,
	"status" text DEFAULT 'PREVIEWED' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_campaign_recipient_channel_check" CHECK ("notification_campaign_recipients"."channel" IN ('EMAIL', 'WHATSAPP')),
	CONSTRAINT "notification_campaign_recipient_funding_check" CHECK ("notification_campaign_recipients"."funding_source" IN ('OWNER', 'FREE', 'PLATFORM')),
	CONSTRAINT "notification_campaign_recipient_status_check" CHECK ("notification_campaign_recipients"."status" IN ('PREVIEWED', 'QUEUED', 'SENT', 'FAILED', 'UNKNOWN', 'SKIPPED')),
	CONSTRAINT "notification_campaign_recipient_money_check" CHECK ("notification_campaign_recipients"."provider_cost_paise" >= 0 AND "notification_campaign_recipients"."customer_charge_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_campaigns" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"created_by_user_id" integer,
	"message_category" text NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'PREVIEWED' NOT NULL,
	"idempotency_key" text NOT NULL,
	"recipient_snapshot_hash" text NOT NULL,
	"quote_expires_at" timestamp NOT NULL,
	"pricing_snapshot_json" jsonb NOT NULL,
	"recipient_count" integer NOT NULL,
	"included_count" integer DEFAULT 0 NOT NULL,
	"customer_charge_paise" bigint NOT NULL,
	"provider_cost_paise" bigint NOT NULL,
	"captured_charge_paise" bigint DEFAULT 0 NOT NULL,
	"released_charge_paise" bigint DEFAULT 0 NOT NULL,
	"confirmed_by_user_id" integer,
	"confirmed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_campaign_category_check" CHECK ("notification_campaigns"."message_category" = 'RENT_REMINDER'),
	CONSTRAINT "notification_campaign_channel_check" CHECK ("notification_campaigns"."channel" IN ('EMAIL', 'WHATSAPP')),
	CONSTRAINT "notification_campaign_status_check" CHECK ("notification_campaigns"."status" IN ('PREVIEWED', 'CONFIRMED', 'DISPATCHING', 'COMPLETED', 'PARTIAL', 'CANCELLED', 'EXPIRED')),
	CONSTRAINT "notification_campaign_money_check" CHECK ("notification_campaigns"."recipient_count" >= 0 AND "notification_campaigns"."included_count" >= 0 AND "notification_campaigns"."customer_charge_paise" >= 0 AND "notification_campaigns"."provider_cost_paise" >= 0 AND "notification_campaigns"."captured_charge_paise" >= 0 AND "notification_campaigns"."released_charge_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_wallet_recharge_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"wallet_id" integer NOT NULL,
	"initiated_by_user_id" integer,
	"merchant_order_id" text NOT NULL,
	"provider" text NOT NULL,
	"provider_order_id" text,
	"provider_payment_id" text,
	"provider_refund_id" text,
	"amount_paise" bigint NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"refund_amount_paise" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'CREATED' NOT NULL,
	"idempotency_key" text NOT NULL,
	"next_reconcile_at" timestamp,
	"last_error_code" text,
	"wallet_transaction_id" integer,
	"refund_wallet_transaction_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"confirmed_at" timestamp,
	"expired_at" timestamp,
	"refunded_at" timestamp,
	CONSTRAINT "notification_wallet_recharge_amount_check" CHECK ("notification_wallet_recharge_orders"."amount_paise" > 0 AND "notification_wallet_recharge_orders"."refund_amount_paise" >= 0 AND "notification_wallet_recharge_orders"."refund_amount_paise" <= "notification_wallet_recharge_orders"."amount_paise"),
	CONSTRAINT "notification_wallet_recharge_currency_check" CHECK ("notification_wallet_recharge_orders"."currency" = 'INR'),
	CONSTRAINT "notification_wallet_recharge_provider_check" CHECK ("notification_wallet_recharge_orders"."provider" IN ('PAYTM', 'SANDBOX')),
	CONSTRAINT "notification_wallet_recharge_status_check" CHECK ("notification_wallet_recharge_orders"."status" IN ('CREATED', 'INITIATION_UNKNOWN', 'PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED', 'REFUND_PENDING', 'REFUND_UNKNOWN', 'REFUNDED'))
);
--> statement-breakpoint
CREATE TABLE "organization_standard_cohorts" (
	"organization_id" integer PRIMARY KEY NOT NULL,
	"cohort_position" integer NOT NULL,
	"assigned_platform_fee_paise" bigint NOT NULL,
	"assigned_at" timestamp NOT NULL,
	"assignment_event" text NOT NULL,
	"pricing_policy_version" text NOT NULL,
	CONSTRAINT "organization_standard_cohort_position_check" CHECK ("organization_standard_cohorts"."cohort_position" > 0),
	CONSTRAINT "organization_standard_cohort_fee_check" CHECK ("organization_standard_cohorts"."assigned_platform_fee_paise" IN (5000, 10000)),
	CONSTRAINT "organization_standard_cohort_event_check" CHECK ("organization_standard_cohorts"."assignment_event" IN ('OWNER_ACCOUNT_ACTIVATED', 'PILOT_CONVERTED_TO_CUSTOMER'))
);
--> statement-breakpoint
CREATE TABLE "standard_customer_cohort_counters" (
	"cohort_key" text PRIMARY KEY NOT NULL,
	"last_position" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "standard_customer_cohort_counter_key_check" CHECK ("standard_customer_cohort_counters"."cohort_key" = 'STANDARD'),
	CONSTRAINT "standard_customer_cohort_counter_position_check" CHECK ("standard_customer_cohort_counters"."last_position" >= 0)
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "commercial_classification" text DEFAULT 'UNCLASSIFIED' NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "onboarding_idempotency_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_wallets_id_org_unique" ON "owner_wallets" USING btree ("id","organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_transactions_id_org_wallet_unique" ON "wallet_transactions" USING btree ("id","organization_id","wallet_id");--> statement-breakpoint
ALTER TABLE "notification_campaign_recipients" ADD CONSTRAINT "notification_campaign_recipients_campaign_id_notification_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."notification_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaign_recipients" ADD CONSTRAINT "notification_campaign_recipients_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaign_recipients" ADD CONSTRAINT "notification_campaign_recipients_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaign_recipients" ADD CONSTRAINT "notification_campaign_recipients_pricing_rule_id_notification_pricing_rules_id_fk" FOREIGN KEY ("pricing_rule_id") REFERENCES "public"."notification_pricing_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaign_recipients" ADD CONSTRAINT "notification_campaign_recipients_outbox_id_notification_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."notification_outbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaigns" ADD CONSTRAINT "notification_campaigns_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaigns" ADD CONSTRAINT "notification_campaigns_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_campaigns" ADD CONSTRAINT "notification_campaigns_confirmed_by_user_id_users_id_fk" FOREIGN KEY ("confirmed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_wallet_recharge_orders" ADD CONSTRAINT "notification_wallet_recharge_orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_wallet_recharge_orders" ADD CONSTRAINT "notification_wallet_recharge_orders_initiated_by_user_id_users_id_fk" FOREIGN KEY ("initiated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_wallet_recharge_orders" ADD CONSTRAINT "notification_wallet_recharge_wallet_org_fk" FOREIGN KEY ("wallet_id","organization_id") REFERENCES "public"."owner_wallets"("id","organization_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_wallet_recharge_orders" ADD CONSTRAINT "notification_wallet_recharge_credit_transaction_owner_fk" FOREIGN KEY ("wallet_transaction_id","organization_id","wallet_id") REFERENCES "public"."wallet_transactions"("id","organization_id","wallet_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_wallet_recharge_orders" ADD CONSTRAINT "notification_wallet_recharge_refund_transaction_owner_fk" FOREIGN KEY ("refund_wallet_transaction_id","organization_id","wallet_id") REFERENCES "public"."wallet_transactions"("id","organization_id","wallet_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_standard_cohorts" ADD CONSTRAINT "organization_standard_cohorts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_campaign_recipient_once_idx" ON "notification_campaign_recipients" USING btree ("campaign_id","tenant_id","invoice_id","channel");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_campaign_recipient_idempotency_idx" ON "notification_campaign_recipients" USING btree ("idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_campaign_recipient_outbox_idx" ON "notification_campaign_recipients" USING btree ("outbox_id") WHERE "notification_campaign_recipients"."outbox_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notification_campaign_recipient_campaign_status_idx" ON "notification_campaign_recipients" USING btree ("campaign_id","status");--> statement-breakpoint
CREATE INDEX "notification_campaign_recipient_tenant_invoice_idx" ON "notification_campaign_recipients" USING btree ("tenant_id","invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_campaign_org_idempotency_idx" ON "notification_campaigns" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "notification_campaign_org_created_idx" ON "notification_campaigns" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_campaign_status_updated_idx" ON "notification_campaigns" USING btree ("status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_wallet_recharge_merchant_order_idx" ON "notification_wallet_recharge_orders" USING btree ("merchant_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_wallet_recharge_org_idempotency_idx" ON "notification_wallet_recharge_orders" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_wallet_recharge_provider_order_idx" ON "notification_wallet_recharge_orders" USING btree ("provider","provider_order_id") WHERE "notification_wallet_recharge_orders"."provider_order_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_wallet_recharge_provider_payment_idx" ON "notification_wallet_recharge_orders" USING btree ("provider","provider_payment_id") WHERE "notification_wallet_recharge_orders"."provider_payment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_wallet_recharge_credit_tx_idx" ON "notification_wallet_recharge_orders" USING btree ("wallet_transaction_id") WHERE "notification_wallet_recharge_orders"."wallet_transaction_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_wallet_recharge_refund_tx_idx" ON "notification_wallet_recharge_orders" USING btree ("refund_wallet_transaction_id") WHERE "notification_wallet_recharge_orders"."refund_wallet_transaction_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notification_wallet_recharge_org_created_idx" ON "notification_wallet_recharge_orders" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_wallet_recharge_reconcile_idx" ON "notification_wallet_recharge_orders" USING btree ("status","next_reconcile_at");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_standard_cohort_position_idx" ON "organization_standard_cohorts" USING btree ("cohort_position");--> statement-breakpoint
CREATE INDEX "organization_standard_cohort_assigned_idx" ON "organization_standard_cohorts" USING btree ("assigned_at");--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_onboarding_idempotency_idx" ON "organizations" USING btree ("onboarding_idempotency_key");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_commercial_classification_check" CHECK ("organizations"."commercial_classification" IN ('CUSTOMER', 'PILOT', 'DEMO', 'INTERNAL', 'TEST', 'UNCLASSIFIED'));
--> statement-breakpoint
INSERT INTO "standard_customer_cohort_counters" ("cohort_key", "last_position") VALUES ('STANDARD', 0);
--> statement-breakpoint
CREATE FUNCTION "prevent_standard_cohort_assignment_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Standard customer cohort assignments are immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "organization_standard_cohorts_immutable_trigger"
BEFORE UPDATE OR DELETE ON "organization_standard_cohorts"
FOR EACH ROW EXECUTE FUNCTION "prevent_standard_cohort_assignment_mutation"();
