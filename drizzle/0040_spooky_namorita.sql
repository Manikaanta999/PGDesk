CREATE TYPE "public"."student_confirmation_status" AS ENUM('PENDING', 'CONFIRMED', 'AUTO_CONFIRMED', 'DISPUTED');--> statement-breakpoint
ALTER TABLE "uploaded_files" DROP CONSTRAINT "uploaded_files_category_check";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "student_confirmation_status" "student_confirmation_status" DEFAULT 'PENDING' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "student_confirmed_at" timestamp;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "student_confirmation_method" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "student_signature_url" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "student_dispute_reason" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "student_disputed_at" timestamp;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "confirmation_token_hash" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "confirmation_token_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
CREATE INDEX "payments_student_confirmation_idx" ON "payments" USING btree ("student_confirmation_status");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_confirmation_token_hash_idx" ON "payments" USING btree ("confirmation_token_hash") WHERE "payments"."confirmation_token_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_student_confirmation_method_check" CHECK ("payments"."student_confirmation_method" IS NULL OR "payments"."student_confirmation_method" IN ('AUTO_STUDENT_SUBMITTED', 'DESK_SIGNATURE', 'IN_APP_TAP', 'WHATSAPP_LINK', 'AUTO_72H', 'OWNER_RESOLVED'));--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_category_check" CHECK ("uploaded_files"."category" IN ('KYC_DOCUMENT', 'PAYMENT_PROOF', 'PAYMENT_SIGNATURE', 'PAYMENT_QR', 'COMPLAINT_PHOTO', 'PROPERTY_IMAGE', 'PROPERTY_VIDEO', 'PROFILE_AVATAR', 'OTHER'));--> statement-breakpoint
UPDATE "payments" SET "student_confirmation_status" = 'AUTO_CONFIRMED', "student_confirmation_method" = 'AUTO_72H', "student_confirmed_at" = COALESCE("updated_at", "created_at", NOW()) WHERE "approval_status" = 'APPROVED';