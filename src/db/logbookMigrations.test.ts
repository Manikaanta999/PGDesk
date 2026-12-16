import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = (name: string) =>
  readFileSync(new URL(`../../drizzle/${name}`, import.meta.url), 'utf8');

test('migration 0005 preserves bed labels and reports conflicts before adding unique indexes', () => {
  const sql = migration('0005_watery_toxin.sql');

  assert.doesNotMatch(sql, /UPDATE\s+"beds"/i);
  assert.match(sql, /GROUP BY\s+"room_id",\s*"bed_label"[\s\S]*HAVING COUNT\(\*\) > 1/i);
  assert.match(sql, /duplicate bed labels exist within a room/i);
  assert.match(sql, /CREATE UNIQUE INDEX "beds_room_label_idx"/);
  assert.match(sql, /multiple active tenants occupy a bed/i);
  assert.match(sql, /CREATE UNIQUE INDEX "tenants_active_bed_idx"/);
});

test('migration 0006 introduces automation disabled and keeps the default disabled', () => {
  const sql = migration('0006_overrated_zaladane.sql');

  assert.match(sql, /ADD COLUMN "automation_enabled" boolean DEFAULT false NOT NULL/i);
  assert.doesNotMatch(sql, /automation_enabled" boolean DEFAULT true/i);
  assert.match(sql, /ALTER COLUMN "automation_enabled" SET DEFAULT false/i);
});

test('migration 0007 disables incomplete activations before adding the compatible database check', () => {
  const sql = migration('0007_logbook_activation_gate.sql');
  const updateIndex = sql.indexOf('UPDATE "properties"');
  const constraintIndex = sql.indexOf('ADD CONSTRAINT "properties_automation_activation_check"');

  assert.ok(updateIndex >= 0);
  assert.ok(constraintIndex > updateIndex);
  assert.match(sql, /WHERE "logbook_activated_at" IS NULL\s+OR "logbook_activated_by_user_id" IS NULL/i);
  assert.match(sql, /NOT "automation_enabled"[\s\S]*"logbook_activated_at" IS NOT NULL[\s\S]*"logbook_activated_by_user_id" IS NOT NULL/i);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0007_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { checkConstraints: Record<string, { value: string }> }>;
  };
  assert.ok(snapshot.tables['public.properties'].checkConstraints.properties_automation_activation_check);
});

test('migration journal applies activation gating after both prerequisite migrations', () => {
  const journal = JSON.parse(readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const orderedTags = journal.entries.map((entry) => entry.tag);

  assert.ok(
    orderedTags.indexOf('0005_watery_toxin') < orderedTags.indexOf('0006_overrated_zaladane')
  );
  assert.ok(
    orderedTags.indexOf('0006_overrated_zaladane') < orderedTags.indexOf('0007_logbook_activation_gate')
  );
  assert.ok(
    orderedTags.indexOf('0007_logbook_activation_gate') < orderedTags.indexOf('0008_normal_silvermane')
  );
  const activationEntry = journal.entries.find((entry) => entry.tag === '0007_logbook_activation_gate');
  const invoiceEntry = journal.entries.find((entry) => entry.tag === '0008_normal_silvermane');
  const noticeEntry = journal.entries.find((entry) => entry.tag === '0009_blushing_fat_cobra');
  const paymentEntry = journal.entries.find((entry) => entry.tag === '0010_quick_mordo');
  assert.ok(activationEntry && invoiceEntry && noticeEntry && paymentEntry);
  assert.ok(invoiceEntry.idx > activationEntry.idx);
  assert.ok(invoiceEntry.when > activationEntry.when);
  assert.ok(noticeEntry.idx > invoiceEntry.idx);
  assert.ok(noticeEntry.when > invoiceEntry.when);
  assert.ok(paymentEntry.idx > noticeEntry.idx);
  assert.ok(paymentEntry.when > noticeEntry.when);
});

test('migration 0008 guards legacy invoice duplicates before adding normal invoice uniqueness', () => {
  const sql = migration('0008_normal_silvermane.sql');
  const lockIndex = sql.indexOf('LOCK TABLE "invoices"');
  const preflightIndex = sql.indexOf('RAISE EXCEPTION');
  const indexCreationIndex = sql.indexOf('CREATE UNIQUE INDEX "invoices_tenant_period_normal_idx"');

  assert.ok(lockIndex >= 0);
  assert.ok(preflightIndex > lockIndex);
  assert.ok(indexCreationIndex > preflightIndex);
  assert.match(sql, /WHERE "source" = 'NORMAL'[\s\S]*GROUP BY "tenant_id", "period_year", "period_month"[\s\S]*HAVING COUNT\(\*\) > 1/i);
  assert.match(sql, /Resolve duplicates explicitly[\s\S]*no invoice records were changed/i);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|TRUNCATE)\s+"?invoices"?/i);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0008_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { indexes: Record<string, { isUnique: boolean; where?: string }> }>;
  };
  const index = snapshot.tables['public.invoices'].indexes.invoices_tenant_period_normal_idx;
  assert.equal(index.isUnique, true);
  assert.match(index.where || '', /source.*NORMAL/);
});

test('migration 0009 archives notices without deleting existing rows', () => {
  const sql = migration('0009_blushing_fat_cobra.sql');

  assert.match(sql, /ALTER TABLE "notices" ADD COLUMN "archived_at" timestamp/i);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|TRUNCATE|DROP)\s+"?notices"?/i);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0009_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { columns: Record<string, { notNull: boolean }> }>;
  };
  assert.equal(snapshot.tables['public.notices'].columns.archived_at.notNull, false);
});

test('migration 0010 adds payment reversals without rewriting completed payment records', () => {
  const sql = migration('0010_quick_mordo.sql');

  assert.match(sql, /CREATE TABLE "payment_reversals"/i);
  assert.match(sql, /payment_reversals_original_payment_idx/);
  assert.match(sql, /payments_reversal_amount_check/);
  assert.match(sql, /'REVERSAL'/);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|TRUNCATE)\s+"?payments"?/i);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0010_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { indexes: Record<string, { isUnique: boolean }> }>;
  };
  assert.ok(snapshot.tables['public.payment_reversals']);
  assert.equal(snapshot.tables['public.payment_reversals'].indexes.payment_reversals_original_payment_idx.isUnique, true);
});

test('migration 0011 adds opt-in notification state and outbox without rewriting tenant history', () => {
  const sql = migration('0011_perfect_hammerhead.sql');

  assert.match(sql, /CREATE TABLE "notification_outbox"/i);
  assert.match(sql, /"email_notification_consent" boolean DEFAULT false NOT NULL/i);
  assert.match(sql, /"whatsapp_notification_consent" boolean DEFAULT false NOT NULL/i);
  assert.match(sql, /notification_outbox_idempotency_idx/);
  assert.match(sql, /notification_outbox_channel_check/);
  assert.match(sql, /notification_outbox_status_check/);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|TRUNCATE|DROP)\s+"?tenants"?/i);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0011_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { indexes: Record<string, { isUnique: boolean }>; columns: Record<string, { notNull: boolean }> }>;
  };
  assert.equal(
    snapshot.tables['public.notification_outbox'].indexes.notification_outbox_idempotency_idx.isUnique,
    true
  );
  assert.equal(snapshot.tables['public.tenants'].columns.email_notification_consent.notNull, true);
});

test('migration 0012 enforces consent metadata after adding compatible defaults', () => {
  const sql = migration('0012_massive_agent_zero.sql');
  assert.match(sql, /tenants_email_notification_consent_check/);
  assert.match(sql, /NOT "tenants"\."email_notification_consent" OR[\s\S]*email_notification_consent_at" IS NOT NULL[\s\S]*email_notification_opt_out_at" IS NULL/i);
  assert.match(sql, /tenants_whatsapp_notification_consent_check/);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0012_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { checkConstraints: Record<string, { value: string }> }>;
  };
  assert.ok(snapshot.tables['public.tenants'].checkConstraints.tenants_email_notification_consent_check);
  assert.ok(snapshot.tables['public.tenants'].checkConstraints.tenants_whatsapp_notification_consent_check);
});

test('migration 0013 adds legacy-safe pilot defaults and a valid trial window invariant', () => {
  const sql = migration('0013_mute_ronan.sql');
  assert.match(sql, /subscription_status" text DEFAULT 'PILOT' NOT NULL/i);
  assert.match(sql, /pilot_entitlement" boolean DEFAULT true NOT NULL/i);
  assert.match(sql, /organizations_subscription_status_check/);
  assert.match(sql, /organizations_trial_window_check/);
  assert.match(sql, /organizations_pilot_entitlement_check/);
  assert.doesNotMatch(sql, /\b(UPDATE|DELETE|TRUNCATE|DROP)\s+"?organizations"?/i);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0013_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { columns: Record<string, { default?: string | boolean; notNull: boolean }> }>;
  };
  assert.equal(snapshot.tables['public.organizations'].columns.subscription_status.default, "'PILOT'");
  assert.equal(snapshot.tables['public.organizations'].columns.pilot_entitlement.default, true);
});

test('migration journal keeps the notification migration after all earlier migrations', () => {
  const journal = JSON.parse(readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const previous = journal.entries.find((entry) => entry.tag === '0010_quick_mordo');
  const notification = journal.entries.find((entry) => entry.tag === '0011_perfect_hammerhead');
  const consentConstraints = journal.entries.find((entry) => entry.tag === '0012_massive_agent_zero');
  const subscriptions = journal.entries.find((entry) => entry.tag === '0013_mute_ronan');
  assert.ok(previous && notification && consentConstraints && subscriptions);
  assert.ok(notification.idx > previous.idx);
  assert.ok(notification.when > previous.when);
  assert.ok(consentConstraints.idx > notification.idx);
  assert.ok(consentConstraints.when > notification.when);
  assert.ok(subscriptions.idx > consentConstraints.idx);
  assert.ok(subscriptions.when > consentConstraints.when);
});

test('migration 0014 extends schema safely with defaults and widened checks', () => {
  const sql = migration('0014_smiling_carmella_unuscione.sql');
  assert.match(sql, /CREATE TABLE "daily_logbook_entries"/i);
  assert.match(sql, /CREATE TABLE "in_app_notifications"/i);
  assert.match(sql, /CREATE TABLE "payment_gateway_orders"/i);
  assert.match(sql, /"payment_channel_type" text DEFAULT 'MANUAL' NOT NULL/i);
  assert.match(sql, /"status" text DEFAULT 'READY' NOT NULL/i);
  assert.match(sql, /"category" text DEFAULT 'OTHER' NOT NULL/i);
  assert.match(sql, /"otp_failed_attempts" integer DEFAULT 0 NOT NULL/i);
  assert.match(sql, /ALTER COLUMN "invoice_id" DROP NOT NULL/i);
  assert.match(sql, /DROP CONSTRAINT "organizations_subscription_status_check"/i);
  assert.match(sql, /ADD CONSTRAINT "organizations_subscription_status_check" CHECK[\s\S]*'SUSPENDED'/i);
  assert.match(sql, /DROP CONSTRAINT "notification_outbox_channel_check"/i);
  assert.match(sql, /DROP CONSTRAINT "notification_outbox_type_check"/i);
  assert.match(sql, /DROP CONSTRAINT "notification_outbox_status_check"/i);
  const sqlWithoutFkActions = sql.replace(
    /\bON\s+(?:DELETE|UPDATE)\s+(?:NO ACTION|RESTRICT|CASCADE|SET NULL|SET DEFAULT)\b/gi,
    ''
  );
  assert.doesNotMatch(
    sqlWithoutFkActions,
    /\b(UPDATE|DELETE|TRUNCATE|DROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)|ALTER\s+TABLE\s+\S+\s+DROP\s+(?!CONSTRAINT\b))\b/i
  );

  const journal = JSON.parse(readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const prev = journal.entries.find((entry) => entry.tag === '0013_mute_ronan');
  const next = journal.entries.find((entry) => entry.tag === '0014_smiling_carmella_unuscione');
  assert.ok(prev && next);
  assert.ok(next.idx > prev.idx);
  assert.ok(next.when > prev.when);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0014_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { columns: Record<string, { default?: string | boolean | number; notNull: boolean }> }>;
  };
  assert.ok(snapshot.tables['public.payment_gateway_orders']);
  assert.ok(snapshot.tables['public.in_app_notifications']);
  assert.ok(snapshot.tables['public.daily_logbook_entries']);
  assert.equal(snapshot.tables['public.notification_outbox'].columns.invoice_id.notNull, false);
  assert.equal(snapshot.tables['public.users'].columns.otp_failed_attempts.default, 0);
});

test('migration 0029 prepares DELETE_PENDING, storage_location, retry/lease metadata, and partial index safely', () => {
  const sql = migration('0029_uploaded_files_delete_pending.sql');
  assert.match(sql, /DROP CONSTRAINT "uploaded_files_status_check"/i);
  assert.match(sql, /ADD COLUMN "storage_location" text;/i);
  assert.match(sql, /ADD COLUMN "delete_attempts" integer DEFAULT 0 NOT NULL;/i);
  assert.match(sql, /ADD COLUMN "next_delete_attempt_at" timestamp;/i);
  assert.match(sql, /ADD COLUMN "last_delete_error" text;/i);
  assert.match(sql, /ADD COLUMN "delete_claim_token" text;/i);
  assert.match(sql, /ADD COLUMN "delete_requested_at" timestamp;/i);
  assert.match(sql, /ADD COLUMN "deleted_at" timestamp;/i);
  assert.match(sql, /'DELETE_PENDING'/i);
  assert.match(sql, /uploaded_files_delete_attempts_check/i);
  assert.match(sql, /uploaded_files_delete_pending_idx/i);
  const sqlWithoutFkActions = sql.replace(
    /\bON\s+(?:DELETE|UPDATE)\s+(?:NO ACTION|RESTRICT|CASCADE|SET NULL|SET DEFAULT)\b/gi,
    ''
  );
  assert.doesNotMatch(
    sqlWithoutFkActions,
    /\b(UPDATE|DELETE|TRUNCATE|DROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)|ALTER\s+TABLE\s+\S+\s+DROP\s+(?!CONSTRAINT\b))\b/i
  );

  const journal = JSON.parse(readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const prev = journal.entries.find((entry) => entry.tag === '0028_razorpay_notification_wallet_provider');
  const next = journal.entries.find((entry) => entry.tag === '0029_uploaded_files_delete_pending');
  assert.ok(prev && next);
  assert.ok(next.idx > prev.idx);
  assert.ok(next.when > prev.when);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0029_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<
      string,
      {
        columns: Record<string, { default?: string | boolean | number; notNull: boolean }>;
        indexes: Record<string, unknown>;
        checkConstraints: Record<string, { value: string }>;
      }
    >;
  };
  const uploadedFilesTable = snapshot.tables['public.uploaded_files'];
  assert.ok(uploadedFilesTable);
  assert.equal(uploadedFilesTable.columns.storage_location.notNull, false);
  assert.equal(uploadedFilesTable.columns.delete_attempts.notNull, true);
  assert.equal(uploadedFilesTable.columns.delete_attempts.default, 0);
  assert.ok(uploadedFilesTable.indexes.uploaded_files_delete_pending_idx);
  assert.ok(uploadedFilesTable.checkConstraints.uploaded_files_delete_attempts_check);
  assert.match(uploadedFilesTable.checkConstraints.uploaded_files_status_check.value, /DELETE_PENDING/);
});

test('migration 0030 prepares organization_whatsapp_configs and notification_outbox.provider_error_code safely', () => {
  const sql = migration('0030_organization_whatsapp_configs.sql');
  assert.match(sql, /CREATE TABLE "organization_whatsapp_configs"/i);
  assert.match(sql, /ADD COLUMN "provider_error_code" text/i);
  assert.match(sql, /organization_whatsapp_configs_org_unique_idx/i);
  assert.match(sql, /organization_whatsapp_configs_phone_unique_idx/i);
  assert.match(sql, /organization_whatsapp_configs_waba_idx/i);

  const journal = JSON.parse(readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const prev = journal.entries.find((entry) => entry.tag === '0029_uploaded_files_delete_pending');
  const next = journal.entries.find((entry) => entry.tag === '0030_organization_whatsapp_configs');
  assert.ok(prev && next);
  assert.ok(next.idx > prev.idx);
  assert.ok(next.when > prev.when);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0030_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<string, { columns: Record<string, { notNull: boolean }>; indexes: Record<string, unknown> }>;
  };
  const configTable = snapshot.tables['public.organization_whatsapp_configs'];
  assert.ok(configTable);
  assert.equal(configTable.columns.encrypted_access_token.notNull, true);
  assert.ok(configTable.indexes.organization_whatsapp_configs_phone_unique_idx);
  assert.equal(snapshot.tables['public.notification_outbox']?.columns.provider_error_code?.notNull, false);
});

test('migration 0031 adds historical_logbook columns and enforces non-occupying, non-notifying historical stay invariants', () => {
  const sql = migration('0031_historical_logbook_records.sql');
  assert.match(sql, /ALTER TABLE "tenants" ALTER COLUMN "monthly_rent" DROP NOT NULL/i);
  assert.match(sql, /ALTER TABLE "properties" ADD COLUMN "record_status" text DEFAULT 'ACTIVE' NOT NULL/i);
  assert.match(sql, /ALTER TABLE "tenants" ADD COLUMN "record_source" text DEFAULT 'LIVE' NOT NULL/i);
  assert.match(sql, /ADD COLUMN "historical_room_number" text/i);
  assert.match(sql, /ADD COLUMN "historical_bed_label" text/i);
  assert.match(sql, /ADD COLUMN "notes" text/i);
  assert.match(sql, /ADD COLUMN "historical_payment_notes" text/i);
  assert.match(sql, /properties_record_status_check/i);
  assert.match(sql, /tenants_historical_record_check/i);

  const journal = JSON.parse(readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8')) as {
    entries: Array<{ idx: number; tag: string; when: number }>;
  };
  const prev = journal.entries.find((entry) => entry.tag === '0030_organization_whatsapp_configs');
  const next = journal.entries.find((entry) => entry.tag === '0031_historical_logbook_records');
  assert.ok(prev && next);
  assert.ok(next.idx > prev.idx);
  assert.ok(next.when > prev.when);

  const snapshot = JSON.parse(readFileSync(new URL('../../drizzle/meta/0031_snapshot.json', import.meta.url), 'utf8')) as {
    tables: Record<
      string,
      {
        columns: Record<string, { default?: string | boolean | number; notNull: boolean }>;
        indexes: Record<string, unknown>;
        checkConstraints: Record<string, { value: string }>;
      }
    >;
  };
  const propTable = snapshot.tables['public.properties'];
  const tenantTable = snapshot.tables['public.tenants'];
  assert.equal(propTable.columns.record_status.notNull, true);
  assert.equal(propTable.columns.record_status.default, "'ACTIVE'");
  assert.ok(propTable.checkConstraints.properties_record_status_check);
  assert.equal(tenantTable.columns.monthly_rent.notNull, false);
  assert.equal(tenantTable.columns.record_source.notNull, true);
  assert.equal(tenantTable.columns.record_source.default, "'LIVE'");
  assert.ok(tenantTable.checkConstraints.tenants_historical_record_check);
});
