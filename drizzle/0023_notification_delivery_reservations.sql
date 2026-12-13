CREATE TABLE "notification_delivery_reservations" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"outbox_id" integer NOT NULL,
	"wallet_id" integer,
	"pricing_rule_id" integer,
	"funding_source" text NOT NULL,
	"provider_cost_paise" bigint NOT NULL,
	"customer_charge_paise" bigint NOT NULL,
	"status" text DEFAULT 'RESERVED' NOT NULL,
	"idempotency_key" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"resolved_at" timestamp,
	CONSTRAINT "notification_delivery_reservation_funding_check" CHECK ("notification_delivery_reservations"."funding_source" IN ('PLATFORM', 'OWNER', 'FREE')),
	CONSTRAINT "notification_delivery_reservation_money_check" CHECK ("notification_delivery_reservations"."provider_cost_paise" >= 0 AND "notification_delivery_reservations"."customer_charge_paise" >= 0),
	CONSTRAINT "notification_delivery_reservation_status_check" CHECK ("notification_delivery_reservations"."status" IN ('RESERVED', 'UNKNOWN', 'CAPTURED', 'RELEASED'))
);
--> statement-breakpoint
ALTER TABLE "owner_wallets" DROP CONSTRAINT "owner_wallets_balance_nonnegative_check";--> statement-breakpoint
ALTER TABLE "wallet_transactions" DROP CONSTRAINT "wallet_transactions_type_check";--> statement-breakpoint
ALTER TABLE "notification_usage_ledger" ADD COLUMN "pricing_rule_id" integer;--> statement-breakpoint
ALTER TABLE "owner_wallets" ADD COLUMN "reserved_balance_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_delivery_reservations" ADD CONSTRAINT "notification_delivery_reservations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery_reservations" ADD CONSTRAINT "notification_delivery_reservations_outbox_id_notification_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."notification_outbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery_reservations" ADD CONSTRAINT "notification_delivery_reservations_wallet_id_owner_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."owner_wallets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery_reservations" ADD CONSTRAINT "notification_delivery_reservations_pricing_rule_id_notification_pricing_rules_id_fk" FOREIGN KEY ("pricing_rule_id") REFERENCES "public"."notification_pricing_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_delivery_reservation_outbox_idx" ON "notification_delivery_reservations" USING btree ("outbox_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_delivery_reservation_idempotency_idx" ON "notification_delivery_reservations" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "notification_delivery_reservation_org_status_idx" ON "notification_delivery_reservations" USING btree ("organization_id","status");--> statement-breakpoint
ALTER TABLE "notification_usage_ledger" ADD CONSTRAINT "notification_usage_ledger_pricing_rule_id_notification_pricing_rules_id_fk" FOREIGN KEY ("pricing_rule_id") REFERENCES "public"."notification_pricing_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_wallets" ADD CONSTRAINT "owner_wallets_balance_nonnegative_check" CHECK ("owner_wallets"."balance_paise" >= 0
        AND "owner_wallets"."reserved_balance_paise" >= 0
        AND "owner_wallets"."reserved_balance_paise" <= "owner_wallets"."balance_paise"
        AND "owner_wallets"."minimum_balance_paise" >= 0
        AND "owner_wallets"."low_balance_threshold_paise" >= 0);--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_type_check" CHECK ("wallet_transactions"."transaction_type" IN ('CREDIT', 'DEBIT', 'ADMIN_ADJUSTMENT', 'REFUND', 'USAGE_DEDUCTION', 'RESERVATION', 'RESERVATION_RELEASE'));