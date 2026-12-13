DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "notification_outbox"
    WHERE "provider_status_at" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Cannot safely convert notification_outbox.provider_status_at: existing values require timezone verification.';
  END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "notification_outbox"
  ALTER COLUMN "provider_status_at"
  SET DATA TYPE timestamp with time zone
  USING "provider_status_at" AT TIME ZONE 'UTC';