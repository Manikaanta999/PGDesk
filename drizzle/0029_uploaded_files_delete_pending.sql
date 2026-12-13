ALTER TABLE "uploaded_files" DROP CONSTRAINT "uploaded_files_status_check";--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "storage_location" text;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "delete_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "next_delete_attempt_at" timestamp;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "last_delete_error" text;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "delete_claim_token" text;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "delete_requested_at" timestamp;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "deleted_at" timestamp;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_status_check" CHECK ("uploaded_files"."status" IN ('PENDING_UPLOAD', 'READY', 'DELETE_PENDING', 'DELETED'));--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_delete_attempts_check" CHECK ("uploaded_files"."delete_attempts" >= 0);--> statement-breakpoint
CREATE INDEX "uploaded_files_delete_pending_idx" ON "uploaded_files" USING btree ("status","next_delete_attempt_at") WHERE "uploaded_files"."status" = 'DELETE_PENDING';
