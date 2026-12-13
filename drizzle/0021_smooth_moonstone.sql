CREATE TABLE "organization_encryption_keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"organization_id" integer NOT NULL,
	"key_version" integer NOT NULL,
	"wrapped_key" jsonb NOT NULL,
	"wrapping_key_version" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"rotated_at" timestamp,
	CONSTRAINT "org_encryption_keys_key_version_check" CHECK ("organization_encryption_keys"."key_version" >= 1),
	CONSTRAINT "org_encryption_keys_status_check" CHECK ("organization_encryption_keys"."status" IN ('ACTIVE', 'RETIRED'))
);
--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "encryption_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD COLUMN "encryption_key_version" integer;--> statement-breakpoint
ALTER TABLE "organization_encryption_keys" ADD CONSTRAINT "organization_encryption_keys_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "org_encryption_keys_org_version_idx" ON "organization_encryption_keys" USING btree ("organization_id","key_version");--> statement-breakpoint
CREATE UNIQUE INDEX "org_encryption_keys_org_active_idx" ON "organization_encryption_keys" USING btree ("organization_id") WHERE "organization_encryption_keys"."status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "org_encryption_keys_wrapping_status_idx" ON "organization_encryption_keys" USING btree ("wrapping_key_version","status");--> statement-breakpoint
CREATE INDEX "uploaded_files_encryption_migration_idx" ON "uploaded_files" USING btree ("encryption_version","is_private","status");--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_encryption_version_check" CHECK ("uploaded_files"."encryption_version" IN (0, 1));--> statement-breakpoint
ALTER TABLE "uploaded_files" ADD CONSTRAINT "uploaded_files_encryption_key_version_check" CHECK (("uploaded_files"."encryption_version" = 0 AND "uploaded_files"."encryption_key_version" IS NULL) OR ("uploaded_files"."encryption_version" >= 1 AND "uploaded_files"."encryption_key_version" >= 1));