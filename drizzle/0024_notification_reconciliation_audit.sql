CREATE TABLE "notification_reconciliation_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"outbox_id" integer,
	"reservation_id" integer,
	"usage_ledger_id" integer,
	"wallet_transaction_id" integer,
	"actor_user_id" integer,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"before_after" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"result" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_reconciliation_action_check" CHECK ("notification_reconciliation_actions"."action" IN ('CAPTURE_CONFIRMED', 'RELEASE_CONFIRMED_FAILURE', 'COMPENSATING_CREDIT', 'COMPENSATING_DEBIT', 'MARK_INVESTIGATION'))
);
--> statement-breakpoint
ALTER TABLE "notification_reconciliation_actions" ADD CONSTRAINT "notification_reconciliation_actions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_reconciliation_actions" ADD CONSTRAINT "notification_reconciliation_actions_outbox_id_notification_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."notification_outbox"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_reconciliation_actions" ADD CONSTRAINT "notification_reconciliation_actions_reservation_id_notification_delivery_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."notification_delivery_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_reconciliation_actions" ADD CONSTRAINT "notification_reconciliation_actions_usage_ledger_id_notification_usage_ledger_id_fk" FOREIGN KEY ("usage_ledger_id") REFERENCES "public"."notification_usage_ledger"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_reconciliation_actions" ADD CONSTRAINT "notification_reconciliation_actions_wallet_transaction_id_wallet_transactions_id_fk" FOREIGN KEY ("wallet_transaction_id") REFERENCES "public"."wallet_transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_reconciliation_actions" ADD CONSTRAINT "notification_reconciliation_actions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_reconciliation_idempotency_idx" ON "notification_reconciliation_actions" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "notification_reconciliation_org_created_idx" ON "notification_reconciliation_actions" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "in_app_notifications_outbox_user_unique_idx" ON "in_app_notifications" USING btree ("outbox_id","user_id") WHERE "in_app_notifications"."outbox_id" IS NOT NULL;