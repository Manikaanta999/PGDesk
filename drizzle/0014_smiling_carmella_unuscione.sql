CREATE TABLE "daily_logbook_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"property_id" integer NOT NULL,
	"entry_date" text NOT NULL,
	"shift" text DEFAULT 'GENERAL' NOT NULL,
	"category" text DEFAULT 'NOTE' NOT NULL,
	"summary" text NOT NULL,
	"details" text,
	"tenant_id" integer,
	"recorded_by_user_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "daily_logbook_entries_shift_check" CHECK ("daily_logbook_entries"."shift" IN ('MORNING', 'EVENING', 'NIGHT', 'GENERAL')),
	CONSTRAINT "daily_logbook_entries_category_check" CHECK ("daily_logbook_entries"."category" IN ('CHECK_IN', 'CHECK_OUT', 'VISITOR', 'MAINTENANCE', 'HANDOVER', 'INCIDENT', 'NOTE'))
);
--> statement-breakpoint
CREATE TABLE "in_app_notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"tenant_id" integer,
	"outbox_id" integer,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'UNREAD' NOT NULL,
	"link_url" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"read_at" timestamp,
	CONSTRAINT "in_app_notifications_status_check" CHECK ("in_app_notifications"."status" IN ('UNREAD', 'READ'))
);
--> statement-breakpoint
CREATE TABLE "payment_gateway_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"invoice_id" integer NOT NULL,
	"tenant_id" integer NOT NULL,
	"gateway" text DEFAULT 'RAZORPAY' NOT NULL,
	"gateway_order_id" text NOT NULL,
	"gateway_payment_id" text,
	"amount_in_paise" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"status" text DEFAULT 'CREATED' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "payment_gateway_orders_gateway_check" CHECK ("payment_gateway_orders"."gateway" IN ('RAZORPAY')),
	CONSTRAINT "payment_gateway_orders_amount_check" CHECK ("payment_gateway_orders"."amount_in_paise" > 0),
	CONSTRAINT "payment_gateway_orders_status_check" CHECK ("payment_gateway_orders"."status" IN ('CREATED', 'ATTEMPTED', 'PAID', 'FAILED', 'CANCELLED'))
);
--> statement-breakpoint
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_channel_check";--> statement-breakpoint
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_type_check";--> statement-breakpoint
ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_status_check";--> statement-breakpoint
ALTER TABLE "organizations" DROP CONSTRAINT "organizations_subscription_status_check";--> statement-breakpoint
ALTER TABLE "notification_outbox" ALTER COLUMN "property_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_outbox" ALTER COLUMN "tenant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_outbox" ALTER COLUMN "invoice_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_outbox" ALTER COLUMN "payload" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD COLUMN "user_id" integer;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD COLUMN "payload_json" jsonb;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD COLUMN "read_at" timestamp;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "renewal_at" timestamp;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "grace_ends_at" timestamp;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "suspended_at" timestamp;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "payment_channel_type" text DEFAULT 'MANUAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "gateway_order_id" integer;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "status" text DEFAULT 'READY' NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "category" text DEFAULT 'OTHER' NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "otp_failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "otp_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "reset_failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "reset_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_email_failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_email_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_phone_failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pending_phone_locked_until" timestamp;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD CONSTRAINT "daily_logbook_entries_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD CONSTRAINT "daily_logbook_entries_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD CONSTRAINT "daily_logbook_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_logbook_entries" ADD CONSTRAINT "daily_logbook_entries_recorded_by_user_id_users_id_fk" FOREIGN KEY ("recorded_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_outbox_id_notification_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."notification_outbox"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_orders" ADD CONSTRAINT "payment_gateway_orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_orders" ADD CONSTRAINT "payment_gateway_orders_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_gateway_orders" ADD CONSTRAINT "payment_gateway_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "daily_logbook_entries_org_idx" ON "daily_logbook_entries" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "daily_logbook_entries_property_date_idx" ON "daily_logbook_entries" USING btree ("property_id","entry_date");--> statement-breakpoint
CREATE INDEX "daily_logbook_entries_tenant_idx" ON "daily_logbook_entries" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "in_app_notifications_org_idx" ON "in_app_notifications" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "in_app_notifications_user_status_idx" ON "in_app_notifications" USING btree ("user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "in_app_notifications_tenant_idx" ON "in_app_notifications" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_gateway_orders_gateway_order_idx" ON "payment_gateway_orders" USING btree ("gateway","gateway_order_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_orders_org_idx" ON "payment_gateway_orders" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_orders_invoice_idx" ON "payment_gateway_orders" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "payment_gateway_orders_tenant_idx" ON "payment_gateway_orders" USING btree ("tenant_id");--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_gateway_order_id_payment_gateway_orders_id_fk" FOREIGN KEY ("gateway_order_id") REFERENCES "public"."payment_gateway_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_outbox_user_idx" ON "notification_outbox" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_outbox_provider_msg_idx" ON "notification_outbox" USING btree ("provider_message_id");--> statement-breakpoint
CREATE INDEX "payments_gateway_order_idx" ON "payments" USING btree ("gateway_order_id");--> statement-breakpoint
CREATE INDEX "uploaded_files_status_expires_idx" ON "uploaded_files" USING btree ("status","expires_at");--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_channel_check" CHECK ("notification_outbox"."channel" IN ('EMAIL', 'WHATSAPP', 'IN_APP'));--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_type_check" CHECK ("notification_outbox"."notification_type" IN ('RENT_REMINDER', 'INVOICE_ISSUED', 'PAYMENT_RECEIPT', 'COMPLAINT_UPDATE', 'NOTICE_BROADCAST', 'OWNER_INVITATION', 'TENANT_INVITATION', 'AUTH_OTP', 'PASSWORD_RESET', 'SUBSCRIPTION_ALERT'));--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_status_check" CHECK ("notification_outbox"."status" IN ('QUEUED', 'PENDING', 'PROCESSING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED'));--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_subscription_status_check" CHECK ("organizations"."subscription_status" IN ('TRIALING', 'PILOT', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_channel_type_check" CHECK ("payments"."payment_channel_type" IN ('MANUAL', 'GATEWAY_CONFIRMED'));--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_status_check" CHECK ("uploaded_files"."status" IN ('PENDING_UPLOAD', 'READY', 'DELETED'));--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_category_check" CHECK ("uploaded_files"."category" IN ('KYC_DOCUMENT', 'PAYMENT_PROOF', 'COMPLAINT_PHOTO', 'PROPERTY_IMAGE', 'PROFILE_AVATAR', 'OTHER'));