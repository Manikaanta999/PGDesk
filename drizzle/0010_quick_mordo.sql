CREATE TABLE "payment_reversals" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"original_payment_id" integer NOT NULL,
	"reversal_payment_id" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "payment_reversals_distinct_payments_check" CHECK ("payment_reversals"."original_payment_id" <> "payment_reversals"."reversal_payment_id")
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_source_check";--> statement-breakpoint
ALTER TABLE "payment_reversals" ADD CONSTRAINT "payment_reversals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_reversals" ADD CONSTRAINT "payment_reversals_original_payment_id_payments_id_fk" FOREIGN KEY ("original_payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_reversals" ADD CONSTRAINT "payment_reversals_reversal_payment_id_payments_id_fk" FOREIGN KEY ("reversal_payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_reversals" ADD CONSTRAINT "payment_reversals_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_reversals_original_payment_idx" ON "payment_reversals" USING btree ("original_payment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_reversals_reversal_payment_idx" ON "payment_reversals" USING btree ("reversal_payment_id");--> statement-breakpoint
CREATE INDEX "payment_reversals_org_idx" ON "payment_reversals" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversal_amount_check" CHECK ("payments"."source" <> 'REVERSAL' OR "payments"."amount" < 0);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_source_check" CHECK ("payments"."source" IN ('NORMAL', 'HISTORICAL_IMPORT', 'REVERSAL'));