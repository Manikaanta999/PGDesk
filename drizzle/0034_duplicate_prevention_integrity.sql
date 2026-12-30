ALTER TABLE "complaint_comments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "complaints" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "enquiries" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "reference" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "hostel_claim_requests" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "move_out_requests" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "notices" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "properties" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "beds_room_norm_label_unique_idx" ON "beds" USING btree ("room_id",lower(trim("bed_label")));--> statement-breakpoint
CREATE UNIQUE INDEX "complaint_comments_org_idempotency_idx" ON "complaint_comments" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "complaints_org_idempotency_idx" ON "complaints" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "coupons_lower_code_unique_idx" ON "coupons" USING btree (lower(trim("code")));--> statement-breakpoint
CREATE UNIQUE INDEX "daily_logbook_entries_org_idempotency_idx" ON "daily_logbook_entries" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "enquiries_org_idempotency_idx" ON "enquiries" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "expenses_org_ref_idx" ON "expenses" USING btree ("organization_id",lower(trim("reference")));--> statement-breakpoint
CREATE UNIQUE INDEX "floors_property_number_unique_idx" ON "floors" USING btree ("property_id","floor_number");--> statement-breakpoint
CREATE UNIQUE INDEX "floors_property_name_unique_idx" ON "floors" USING btree ("property_id",lower(trim("name")));--> statement-breakpoint
CREATE UNIQUE INDEX "hostel_claim_requests_property_idempotency_idx" ON "hostel_claim_requests" USING btree ("property_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "hostel_claim_requests_active_email_unique_idx" ON "hostel_claim_requests" USING btree ("property_id",lower(trim("claimant_email"))) WHERE "hostel_claim_requests"."status" IN ('PENDING', 'INVITATION_SENT');--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_org_idempotency_idx" ON "invitations" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_active_org_email_role_unique_idx" ON "invitations" USING btree ("organization_id",lower(trim("email")),"role") WHERE "invitations"."accepted_at" IS NULL AND "invitations"."revoked_at" IS NULL AND "invitations"."expired_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_active_tenant_unique_idx" ON "invitations" USING btree ("organization_id","tenant_id") WHERE "invitations"."tenant_id" IS NOT NULL AND "invitations"."accepted_at" IS NULL AND "invitations"."revoked_at" IS NULL AND "invitations"."expired_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_tenant_opening_balance_unique_idx" ON "invoices" USING btree ("tenant_id") WHERE "invoices"."source" = 'OPENING_BALANCE';--> statement-breakpoint
CREATE UNIQUE INDEX "move_out_requests_org_idempotency_idx" ON "move_out_requests" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "move_out_requests_active_tenant_unique_idx" ON "move_out_requests" USING btree ("tenant_id") WHERE "move_out_requests"."status" IN ('SUBMITTED', 'UNDER_REVIEW');--> statement-breakpoint
CREATE UNIQUE INDEX "notices_org_idempotency_idx" ON "notices" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_gateway_order_unique_idx" ON "payments" USING btree ("gateway_order_id") WHERE "payments"."gateway_order_id" IS NOT NULL AND "payments"."source" <> 'REVERSAL';--> statement-breakpoint
CREATE UNIQUE INDEX "properties_org_idempotency_idx" ON "properties" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "properties_org_active_name_city_unique_idx" ON "properties" USING btree ("organization_id",lower(trim("name")),lower(trim("city"))) WHERE "properties"."deleted_at" IS NULL AND "properties"."record_status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "properties_active_name_city_locality_unique_idx" ON "properties" USING btree (lower(trim("name")),lower(trim("city")),lower(trim("locality"))) WHERE "properties"."deleted_at" IS NULL AND "properties"."record_status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "property_reviews_property_user_unique_idx" ON "property_reviews" USING btree ("property_id","reviewer_user_id") WHERE "property_reviews"."reviewer_user_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "rooms_property_number_unique_idx" ON "rooms" USING btree ("property_id",lower(trim("room_number")));--> statement-breakpoint
CREATE UNIQUE INDEX "sub_payment_attempts_provider_order_unique_idx" ON "subscription_payment_attempts" USING btree ("provider","provider_order_id") WHERE "subscription_payment_attempts"."provider_order_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sub_payment_attempts_provider_payment_unique_idx" ON "subscription_payment_attempts" USING btree ("provider","provider_payment_id") WHERE "subscription_payment_attempts"."provider_payment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_org_idempotency_idx" ON "tenants" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_active_property_phone_unique_idx" ON "tenants" USING btree ("property_id",right(regexp_replace(coalesce("phone", ''), '\D', '', 'g'), 10)) WHERE "tenants"."deleted_at" IS NULL AND "tenants"."status" IN ('ACTIVE', 'NOTICE') AND length(regexp_replace(coalesce("tenants"."phone", ''), '\D', '', 'g')) >= 10;--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_active_user_unique_idx" ON "tenants" USING btree ("user_id") WHERE "tenants"."user_id" IS NOT NULL AND "tenants"."deleted_at" IS NULL AND "tenants"."status" IN ('ACTIVE', 'NOTICE');--> statement-breakpoint
CREATE UNIQUE INDEX "users_lower_email_unique_idx" ON "users" USING btree (lower(trim("email")));