import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { APPROVED_MIGRATION_TARGETS } from './auth-test-migration-verification.mjs';
import {
  APPROVED_PENDING_MIGRATIONS,
  assertApprovedMigrationHistory,
  assertApprovedMigrationJournal,
  createIsolatedMigrationEnvironment,
  isReadOnlyPreflightClear,
  readExpectedMigrations,
  stageTargetMigrationsDirectory,
  validateMigrationEnvironment,
} from './migrate-auth-test.mjs';

const exactUrl =
  'postgresql://pgmantra_test_user:fixture%40password%3Aencoded@127.0.0.1:5432/pgmantra_auth_test';

function validEnvironment(overrides = {}) {
  return {
    PGDESK_AUTH_TEST_DATABASE_URL: exactUrl,
    PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
    PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
    PGDESK_AUTH_TEST_MODE: 'true',
    VITE_PGDESK_AUTH_TEST_MODE: 'true',
    NODE_ENV: 'development',
    ...overrides,
  };
}

function urlFor(authority, database = 'pgmantra_auth_test', role = 'pgmantra_test_user') {
  return `postgresql://${role}:fixture%40password@${authority}/${database}`;
}

test('accepts only the exact approved target and returns the decoded credentials privately', () => {
  const target = validateMigrationEnvironment(validEnvironment());
  assert.deepEqual(
    { host: target.host, port: target.port, database: target.database, username: target.username },
    {
      host: '127.0.0.1',
      port: 5432,
      database: 'pgmantra_auth_test',
      username: 'pgmantra_test_user',
    }
  );
  assert.equal(target.password, 'fixture@password:encoded');
});

test('the db:migrate package script routes through the guarded local wrapper', () => {
  const packageJson = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts['db:migrate'], 'node scripts/migrate-auth-test.mjs');
});

test('rejects localhost, IPv6, remote hosts, and alternative loopback spellings', () => {
  for (const authority of ['localhost:5432', '[::1]:5432', 'db.example.test:5432', '127.1:5432']) {
    assert.throws(
      () => validateMigrationEnvironment(validEnvironment({ PGDESK_AUTH_TEST_DATABASE_URL: urlFor(authority) })),
      /exact authority/
    );
  }
});

test('rejects a wrong port, database, or role', () => {
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({
      PGDESK_AUTH_TEST_DATABASE_URL: urlFor('127.0.0.1:5433'),
    })),
    /exact authority/
  );
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({
      PGDESK_AUTH_TEST_DATABASE_URL: urlFor('127.0.0.1:5432', 'other_test'),
    })),
    /database pgmantra_auth_test/
  );
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({
      PGDESK_AUTH_TEST_DATABASE_URL: urlFor('127.0.0.1:5432', 'pgmantra_auth_test', 'another_role'),
    })),
    /exactly 127\.0\.0\.1:5432/);
});

test('requires both explicit local TLS opt-ins', () => {
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({ PGDESK_AUTH_TEST_CONNECTION_MODE: undefined })),
    /PGDESK_AUTH_TEST_CONNECTION_MODE/
  );
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({ PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: undefined })),
    /PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL/
  );
});

test('requires auth-test provider suppression and a non-production environment', () => {
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({ PGDESK_AUTH_TEST_MODE: undefined })),
    /PGDESK_AUTH_TEST_MODE=true/
  );
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({ VITE_PGDESK_AUTH_TEST_MODE: undefined })),
    /VITE_PGDESK_AUTH_TEST_MODE=true/
  );
  for (const NODE_ENV of ['production', undefined]) {
    assert.throws(() => validateMigrationEnvironment(validEnvironment({ NODE_ENV })), /NODE_ENV/);
  }
});

test('a missing dedicated URL cannot fall back to DATABASE_URL', () => {
  assert.throws(
    () => validateMigrationEnvironment(validEnvironment({
      PGDESK_AUTH_TEST_DATABASE_URL: undefined,
      DATABASE_URL: 'postgresql://user:password@remote.example/production',
    })),
    /DATABASE_URL fallback is disabled/
  );
});

test('sanitized child environment removes all alternate database and dotenv sources', () => {
  const child = createIsolatedMigrationEnvironment(validEnvironment({
    DATABASE_URL: 'postgresql://user:password@remote.example/production',
    SQL_HOST: 'remote.example',
    SQL_ADMIN_PASSWORD: 'do-not-forward',
    DOTENV_CONFIG_PATH: '.env',
    NODE_OPTIONS: '--env-file=.env',
    PGHOST: 'remote.example',
    PGPASSWORD: 'do-not-forward',
  }));

  for (const name of ['DATABASE_URL', 'SQL_HOST', 'SQL_ADMIN_PASSWORD', 'DOTENV_CONFIG_PATH', 'NODE_OPTIONS', 'PGHOST', 'PGPASSWORD']) {
    assert.equal(Object.hasOwn(child, name), false, `${name} must not reach child processes`);
  }
  assert.equal(child.PGDESK_AUTH_TEST_DATABASE_URL, exactUrl);
});

test('failed and unknown preflight output, nonzero exits, and signal termination block', () => {
  assert.equal(isReadOnlyPreflightClear('PASS: fixture\nNOT RUNNING: no listener', 0), true);
  assert.equal(isReadOnlyPreflightClear('UNKNOWN: pending migrations', 0), false);
  assert.equal(isReadOnlyPreflightClear('FAIL: target mismatch', 0), false);
  assert.equal(isReadOnlyPreflightClear('PASS: checks passed', 1), false);
  assert.equal(isReadOnlyPreflightClear('PASS: checks passed', null), false);
  assert.equal(isReadOnlyPreflightClear('PREFLIGHT CLEAR.', 0, true), true);
  assert.equal(isReadOnlyPreflightClear('PASS: checks passed', 0, true), false);
});

function expectedJournal() {
  const rows = Array.from({ length: 32 }, (_, index) => ({
    tag: `${String(index).padStart(4, '0')}_fixture_entry`,
    when: 1_800_000_000_000 + index,
    hash: `hash-${index}`,
  }));
  rows[0].tag = '0000_baseline';
  rows[20].tag = '0020_expense_ledger_integrity';
  APPROVED_PENDING_MIGRATIONS.forEach((tag, index) => {
    rows[index + 21].tag = tag;
  });
  return rows;
}

const TARGET_0028 = APPROVED_MIGRATION_TARGETS['0028_razorpay_notification_wallet_provider'];
const TARGET_0029 = APPROVED_MIGRATION_TARGETS['0029_uploaded_files_delete_pending'];
const TARGET_0030 = APPROVED_MIGRATION_TARGETS['0030_organization_whatsapp_configs'];
const TARGET_0031 = APPROVED_MIGRATION_TARGETS['0031_historical_logbook_records'];

test('accepts the exact journal through 0031 and clean 21-row prefix', () => {
  const entries = expectedJournal();
  const actualRows = entries.slice(0, 21).map(({ hash, when }) => ({ hash, created_at: when }));
  const pending = assertApprovedMigrationHistory(entries, actualRows, TARGET_0031);
  assert.deepEqual(pending.map((entry) => entry.tag), [...APPROVED_PENDING_MIGRATIONS]);

  const pending0030 = assertApprovedMigrationHistory(entries, actualRows, TARGET_0030);
  assert.deepEqual(pending0030.map((entry) => entry.tag), [...TARGET_0030.pendingTags]);
  assert.equal(pending0030.some((entry) => entry.tag === '0031_historical_logbook_records'), false);

  const pending0029 = assertApprovedMigrationHistory(entries, actualRows, TARGET_0029);
  assert.deepEqual(pending0029.map((entry) => entry.tag), [...TARGET_0029.pendingTags]);
  assert.equal(pending0029.some((entry) => entry.tag === '0030_organization_whatsapp_configs'), false);

  const pending0028 = assertApprovedMigrationHistory(entries, actualRows, TARGET_0028);
  assert.deepEqual(pending0028.map((entry) => entry.tag), [...TARGET_0028.pendingTags]);
  assert.equal(pending0028.some((entry) => entry.tag === '0029_uploaded_files_delete_pending'), false);
});

test('distinguishes through-0025, through-0026, through-0027, through-0028, through-0029, through-0030, and through-0031 histories cleanly per target', () => {
  const entries = expectedJournal();
  const actualRows = entries.slice(0, 21).map(({ hash, when }) => ({ hash, created_at: when }));
  const pending = assertApprovedMigrationHistory(entries, actualRows, TARGET_0031);
  assert.deepEqual(pending.map((entry) => entry.tag), [...APPROVED_PENDING_MIGRATIONS]);

  const through0025Rows = entries.slice(0, 26).map(({ hash, when }) => ({ hash, created_at: when }));
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0025Rows, TARGET_0029).map((entry) => entry.tag), [
    '0026_paytm_subscription_gateway',
    '0027_early_sphinx',
    '0028_razorpay_notification_wallet_provider',
    '0029_uploaded_files_delete_pending',
  ]);
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0025Rows, TARGET_0028).map((entry) => entry.tag), [
    '0026_paytm_subscription_gateway',
    '0027_early_sphinx',
    '0028_razorpay_notification_wallet_provider',
  ]);
  const through0026Rows = entries.slice(0, 27).map(({ hash, when }) => ({ hash, created_at: when }));
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0026Rows, TARGET_0029).map((entry) => entry.tag), [
    '0027_early_sphinx',
    '0028_razorpay_notification_wallet_provider',
    '0029_uploaded_files_delete_pending',
  ]);
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0026Rows, TARGET_0028).map((entry) => entry.tag), [
    '0027_early_sphinx',
    '0028_razorpay_notification_wallet_provider',
  ]);
  const through0027Rows = entries.slice(0, 28).map(({ hash, when }) => ({ hash, created_at: when }));
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0027Rows, TARGET_0029).map((entry) => entry.tag), [
    '0028_razorpay_notification_wallet_provider',
    '0029_uploaded_files_delete_pending',
  ]);
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0027Rows, TARGET_0028).map((entry) => entry.tag), [
    '0028_razorpay_notification_wallet_provider',
  ]);
  const through0028Rows = entries.slice(0, 29).map(({ hash, when }) => ({ hash, created_at: when }));
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0028Rows, TARGET_0029).map((entry) => entry.tag), [
    '0029_uploaded_files_delete_pending',
  ]);
  // Targeting 0028 MUST reject a DB that already has 29 applied migrations
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0028Rows, TARGET_0028),
    /already applied/
  );
  const through0029Rows = entries.slice(0, 30).map(({ hash, when }) => ({ hash, created_at: when }));
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0029Rows, TARGET_0030).map((entry) => entry.tag), [
    '0030_organization_whatsapp_configs',
  ]);
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0029Rows, TARGET_0029),
    /already applied/
  );
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0029Rows, TARGET_0028),
    /must be an approved clean prefix/
  );
  const through0030Rows = entries.slice(0, 31).map(({ hash, when }) => ({ hash, created_at: when }));
  assert.deepEqual(assertApprovedMigrationHistory(entries, through0030Rows, TARGET_0031).map((entry) => entry.tag), [
    '0031_historical_logbook_records',
  ]);
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0030Rows, TARGET_0030),
    /already applied/
  );
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0030Rows, TARGET_0029),
    /must be an approved clean prefix/
  );
  const through0031Rows = entries.map(({ hash, when }) => ({ hash, created_at: when }));
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0031Rows, TARGET_0031),
    /already applied/
  );
  assert.throws(
    () => assertApprovedMigrationHistory(entries, through0031Rows, TARGET_0030),
    /must be an approved clean prefix/
  );
});

test('rejects earlier, partial, missing-target, and complete migration histories', () => {
  const entries = expectedJournal();
  const cleanRows = entries.slice(0, 21).map(({ hash, when }) => ({ hash, created_at: when }));

  assert.throws(() => assertApprovedMigrationHistory(entries, cleanRows), /Explicit migration target is required/);
  assert.throws(() => assertApprovedMigrationHistory(entries, cleanRows, { tag: '0027_early_sphinx' }), /Unsupported migration target/);

  for (const count of [20, 22, 25]) {
    const rows = entries.slice(0, count).map(({ hash, when }) => ({ hash, created_at: when }));
    assert.throws(() => assertApprovedMigrationHistory(entries, rows, TARGET_0029), /must be an approved clean prefix/);
  }
  const completeHistory = entries.map(({ hash, when }) => ({ hash, created_at: when }));
  assert.throws(() => assertApprovedMigrationHistory(entries, completeHistory, TARGET_0031), /already applied/);
  assert.throws(() => assertApprovedMigrationHistory(entries, completeHistory, TARGET_0030), /must be an approved clean prefix/);
  assert.throws(() => assertApprovedMigrationHistory(entries, completeHistory, TARGET_0029), /must be an approved clean prefix/);

  const wrongHash = structuredClone(cleanRows);
  wrongHash[7].hash = 'mismatch';
  assert.throws(() => assertApprovedMigrationHistory(entries, wrongHash, TARGET_0029), /hash, timestamp, or order/);

  const wrongTimestamp = structuredClone(cleanRows);
  wrongTimestamp[7].created_at += 1;
  assert.throws(() => assertApprovedMigrationHistory(entries, wrongTimestamp, TARGET_0029), /hash, timestamp, or order/);

  const reordered = structuredClone(cleanRows);
  [reordered[7], reordered[8]] = [reordered[8], reordered[7]];
  assert.throws(() => assertApprovedMigrationHistory(entries, reordered, TARGET_0029), /hash, timestamp, or order/);
});

test('rejects unauthorized, missing, duplicate, out-of-order, or post-0031 journal entries before Drizzle', () => {
  const entries = expectedJournal();
  assert.equal(assertApprovedMigrationJournal(entries).length, 11);
  assert.throws(() => assertApprovedMigrationJournal(entries.slice(0, 31)), /exactly 32 entries through 0031/);

  const after0031 = [...structuredClone(entries), { tag: '0032_unapproved', when: 1_800_000_000_032 }];
  assert.throws(() => assertApprovedMigrationJournal(after0031), /exactly 32 entries through 0031/);

  const unexpectedPending = structuredClone(entries);
  unexpectedPending[21].tag = '0021_unapproved';
  assert.throws(() => assertApprovedMigrationJournal(unexpectedPending), /Only the exact approved migrations 0021–0031/);

  const duplicate = structuredClone(entries);
  duplicate[22].tag = duplicate[21].tag;
  assert.throws(() => assertApprovedMigrationJournal(duplicate), /missing, duplicated, or out of sequence/);

  const outOfOrder = structuredClone(entries);
  [outOfOrder[21], outOfOrder[22]] = [outOfOrder[22], outOfOrder[21]];
  assert.throws(() => assertApprovedMigrationJournal(outOfOrder), /missing, duplicated, or out of sequence/);

  const outOfOrderTimestamp = structuredClone(entries);
  outOfOrderTimestamp[21].when = outOfOrderTimestamp[20].when;
  assert.throws(() => assertApprovedMigrationJournal(outOfOrderTimestamp), /timestamps are not strictly increasing/);
});

test('migration 0027 orders composite wallet keys first and encodes explicit pilot classifications and assignment events', () => {
  const sql = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'drizzle/0027_early_sphinx.sql'), 'utf8');
  const snapshot = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'drizzle/meta/0027_snapshot.json'), 'utf8'));
  for (const [indexName, constraintName] of [
    ['owner_wallets_id_org_unique', 'notification_wallet_recharge_wallet_org_fk'],
    ['wallet_transactions_id_org_wallet_unique', 'notification_wallet_recharge_credit_transaction_owner_fk'],
  ]) {
    assert.ok(sql.indexOf(`CREATE UNIQUE INDEX "${indexName}"`) >= 0);
    assert.ok(sql.indexOf(`CREATE UNIQUE INDEX "${indexName}"`) < sql.indexOf(`ADD CONSTRAINT "${constraintName}"`));
  }
  assert.match(sql, /notification_wallet_recharge_refund_transaction_owner_fk/);
  assert.match(sql, /commercial_classification" IN \('CUSTOMER', 'PILOT', 'DEMO', 'INTERNAL', 'TEST', 'UNCLASSIFIED'\)/);
  assert.match(sql, /assignment_event" IN \('OWNER_ACCOUNT_ACTIVATED', 'PILOT_CONVERTED_TO_CUSTOMER'\)/);
  assert.match(snapshot.tables['public.organizations'].checkConstraints.organizations_commercial_classification_check.value, /'PILOT'/);
  assert.match(snapshot.tables['public.organization_standard_cohorts'].checkConstraints.organization_standard_cohort_event_check.value, /'PILOT_CONVERTED_TO_CUSTOMER'/);
});

test('rejects a missing migration file and detects a database migration hash mismatch against repository files', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'pgmantra-migration-fixture-'));
  const drizzleDir = path.join(root, 'drizzle');
  mkdirSync(path.join(drizzleDir, 'meta'), { recursive: true });
  const entries = expectedJournal();
  writeFileSync(path.join(drizzleDir, 'meta', '_journal.json'), JSON.stringify({ entries }));
  for (const entry of entries) writeFileSync(path.join(drizzleDir, `${entry.tag}.sql`), `-- ${entry.tag}\n`);
  try {
    assert.throws(() => readExpectedMigrations(root), /Explicit migration target is required/);
    const migrations = readExpectedMigrations(root, TARGET_0029);
    const rows = migrations.entries.slice(0, 21).map(({ hash, when }) => ({ hash, created_at: when }));
    const wrongFileHash = structuredClone(rows);
    wrongFileHash[4].hash = '0'.repeat(64);
    assert.throws(() => assertApprovedMigrationHistory(migrations.entries, wrongFileHash, TARGET_0029), /hash, timestamp, or order/);

    const staged0028 = stageTargetMigrationsDirectory(root, TARGET_0028, migrations.entries.slice(0, 29));
    try {
      const stagedJournal = JSON.parse(readFileSync(path.join(staged0028, 'meta', '_journal.json'), 'utf8'));
      assert.equal(stagedJournal.entries.length, 29);
      assert.equal(stagedJournal.entries.at(-1).tag, '0028_razorpay_notification_wallet_provider');
      assert.equal(existsSync(path.join(staged0028, '0028_razorpay_notification_wallet_provider.sql')), true);
      assert.equal(existsSync(path.join(staged0028, '0029_uploaded_files_delete_pending.sql')), false);
    } finally {
      rmSync(staged0028, { recursive: true, force: true });
    }

    rmSync(path.join(drizzleDir, `${entries[27].tag}.sql`));
    assert.throws(() => readExpectedMigrations(root, TARGET_0029), /ENOENT/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects a history through 0031 instead of invoking Drizzle as a no-op', () => {
  const entries = expectedJournal();
  const completeThrough0031 = entries.map(({ hash, when }) => ({ hash, created_at: when }));
  assert.throws(() => assertApprovedMigrationHistory(entries, completeThrough0031, TARGET_0031), /already applied/);
});
