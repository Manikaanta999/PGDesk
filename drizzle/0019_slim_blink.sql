CREATE TABLE "pricing_publication_challenges" (
	"challenge_id" text PRIMARY KEY NOT NULL,
	"actor_user_id" integer NOT NULL,
	"session_id" text NOT NULL,
	"action" text NOT NULL,
	"version_id" text NOT NULL,
	"expected_revision" integer NOT NULL,
	"effective_from" date NOT NULL,
	"otp_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"locked_until" timestamp,
	"consumed_at" timestamp,
	"invalidated_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pricing_pub_challenges_action_check" CHECK ("pricing_publication_challenges"."action" IN ('PUBLISH', 'RETIRE')),
	CONSTRAINT "pricing_pub_challenges_expected_revision_check" CHECK ("pricing_publication_challenges"."expected_revision" >= 1),
	CONSTRAINT "pricing_pub_challenges_attempt_count_check" CHECK ("pricing_publication_challenges"."attempt_count" >= 0),
	CONSTRAINT "pricing_pub_challenges_max_attempts_check" CHECK ("pricing_publication_challenges"."max_attempts" > 0)
);
--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "pricing_publication_challenges" ADD CONSTRAINT "pricing_publication_challenges_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_publication_challenges" ADD CONSTRAINT "pricing_publication_challenges_version_id_pricing_versions_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."pricing_versions"("version_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pricing_pub_challenges_actor_action_version_idx" ON "pricing_publication_challenges" USING btree ("actor_user_id","action","version_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pricing_pub_challenges_active_unique_idx" ON "pricing_publication_challenges" USING btree ("actor_user_id","action","version_id") WHERE "pricing_publication_challenges"."consumed_at" IS NULL AND "pricing_publication_challenges"."invalidated_at" IS NULL;--> statement-breakpoint
ALTER TABLE "pricing_versions" ADD CONSTRAINT "pricing_versions_revision_check" CHECK ("pricing_versions"."revision" >= 1);