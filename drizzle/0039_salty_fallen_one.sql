ALTER TABLE "rooms" ADD COLUMN "room_category" text DEFAULT 'RENTABLE' NOT NULL;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "management_purpose" text;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "management_note" text;--> statement-breakpoint
CREATE INDEX "rooms_category_idx" ON "rooms" USING btree ("room_category");--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_category_check" CHECK ("rooms"."room_category" IN ('RENTABLE', 'MANAGEMENT'));--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_management_purpose_check" CHECK ("rooms"."management_purpose" IS NULL OR "rooms"."management_purpose" IN ('OWNER_STAY', 'WARDEN_STAFF', 'OFFICE', 'STORE', 'OTHER'));--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_rent_per_bed_check" CHECK ("rooms"."rent_per_bed" >= 0);