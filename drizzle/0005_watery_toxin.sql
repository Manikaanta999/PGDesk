DO $$
BEGIN
	IF EXISTS (
		SELECT 1
		FROM "beds"
		GROUP BY "room_id", "bed_label"
		HAVING COUNT(*) > 1
	) THEN
		RAISE EXCEPTION USING
			MESSAGE = 'Migration 0005 cannot create beds_room_label_idx because duplicate bed labels exist within a room.',
			HINT = 'Resolve each duplicate bed label explicitly, preserving the intended room assignments, then retry the migration.';
	END IF;

	IF EXISTS (
		SELECT 1
		FROM "tenants"
		WHERE "bed_id" IS NOT NULL
			AND "deleted_at" IS NULL
			AND "status" IN ('ACTIVE', 'NOTICE')
		GROUP BY "bed_id"
		HAVING COUNT(*) > 1
	) THEN
		RAISE EXCEPTION USING
			MESSAGE = 'Migration 0005 cannot create tenants_active_bed_idx because multiple active tenants occupy a bed.',
			HINT = 'Resolve each active bed assignment explicitly before retrying the migration.';
	END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "beds_room_label_idx" ON "beds" USING btree ("room_id","bed_label");--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_active_bed_idx" ON "tenants" USING btree ("bed_id") WHERE "tenants"."bed_id" IS NOT NULL AND "tenants"."deleted_at" IS NULL AND "tenants"."status" IN ('ACTIVE', 'NOTICE');
