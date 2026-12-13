UPDATE "properties"
SET "automation_enabled" = false,
    "updated_at" = now()
WHERE "logbook_activated_at" IS NULL
   OR "logbook_activated_by_user_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "properties"
ADD CONSTRAINT "properties_automation_activation_check"
CHECK (
	NOT "automation_enabled"
	OR (
		"logbook_activated_at" IS NOT NULL
		AND "logbook_activated_by_user_id" IS NOT NULL
	)
);
