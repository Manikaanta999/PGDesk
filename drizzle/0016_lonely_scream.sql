DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "notification_outbox"
    WHERE "provider_message_id" IS NOT NULL
    GROUP BY "channel", "provider_message_id"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add provider message uniqueness: duplicate channel/provider_message_id values exist.';
  END IF;
END
$$;--> statement-breakpoint
ALTER TABLE "notification_outbox" ADD COLUMN "provider_status_at" timestamp;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_outbox_channel_provider_msg_unique_idx" ON "notification_outbox" USING btree ("channel","provider_message_id") WHERE "notification_outbox"."provider_message_id" IS NOT NULL;