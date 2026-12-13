LOCK TABLE "invoices" IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "invoices"
		WHERE "source" = 'NORMAL'
		GROUP BY "tenant_id", "period_year", "period_month"
		HAVING COUNT(*) > 1
	) THEN
		RAISE EXCEPTION 'Duplicate normal invoices exist for a tenant and billing period. Resolve duplicates explicitly before applying migration 0008; no invoice records were changed.';
	END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_tenant_period_normal_idx" ON "invoices" USING btree ("tenant_id","period_year","period_month") WHERE "invoices"."source" = 'NORMAL';