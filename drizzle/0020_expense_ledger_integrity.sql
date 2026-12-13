CREATE TABLE "expense_adjustments" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"expense_id" integer NOT NULL,
	"created_by_user_id" integer,
	"adjustment_type" text NOT NULL,
	"amount_delta" integer NOT NULL,
	"target_amount" integer,
	"reason" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "expense_adjustments_shape_check" CHECK (("expense_adjustments"."adjustment_type" = 'CORRECTION' AND "expense_adjustments"."target_amount" IS NOT NULL AND "expense_adjustments"."target_amount" > 0 AND "expense_adjustments"."amount_delta" <> 0) OR ("expense_adjustments"."adjustment_type" = 'REVERSAL' AND "expense_adjustments"."target_amount" IS NULL AND "expense_adjustments"."amount_delta" < 0))
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_id_org_idx" ON "expenses" USING btree ("id","organization_id");--> statement-breakpoint
ALTER TABLE "expense_adjustments" ADD CONSTRAINT "expense_adjustments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_adjustments" ADD CONSTRAINT "expense_adjustments_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_adjustments" ADD CONSTRAINT "expense_adjustments_expense_org_fk" FOREIGN KEY ("expense_id","organization_id") REFERENCES "public"."expenses"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expense_adjustments_org_idempotency_idx" ON "expense_adjustments" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "expense_adjustments_expense_reversal_idx" ON "expense_adjustments" USING btree ("expense_id") WHERE "expense_adjustments"."adjustment_type" = 'REVERSAL';--> statement-breakpoint
CREATE INDEX "expense_adjustments_org_expense_idx" ON "expense_adjustments" USING btree ("organization_id","expense_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_org_idempotency_idx" ON "expenses" USING btree ("organization_id","idempotency_key");