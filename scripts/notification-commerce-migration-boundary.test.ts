import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyNotificationCommerceMigrationBoundary,
  compareNotificationCommerceSchema,
  getExpectedNotificationCommerceSchema,
  isMigrationHistoryPrefix,
  isNotificationCommerceSchemaCompatible,
} from './notification-commerce-migration-boundary.ts';

const journal = Array.from({ length: 31 }, (_, index) => ({
  tag: `migration-${index}`,
  when: 1_800_000_000_000 + index,
  hash: `hash-${index}`,
}));

function appliedRows(count: number) {
  return journal.slice(0, count).map(({ hash, when }) => ({ hash, created_at: when }));
}

test('21-row migration history is clean through 0020, not partially applied', () => {
  const rows = appliedRows(21);
  const prefixMatches = isMigrationHistoryPrefix(journal, rows);
  const boundary = classifyNotificationCommerceMigrationBoundary(rows.length, prefixMatches);

  assert.equal(boundary, 'clean');
  assert.deepEqual(getExpectedNotificationCommerceSchema(21), { tables: [], columns: [] });
  assert.equal(isNotificationCommerceSchemaCompatible(compareNotificationCommerceSchema({
    expected: { tables: [], columns: [] },
    actualTables: [],
    actualColumns: [],
  })), true);
});

test('22-row history is one migration into 0021–0025 and is partial', () => {
  const rows = appliedRows(22);
  const boundary = classifyNotificationCommerceMigrationBoundary(
    rows.length,
    isMigrationHistoryPrefix(journal, rows)
  );

  assert.equal(boundary, 'partial');
  assert.deepEqual(getExpectedNotificationCommerceSchema(22), {
    tables: ['organization_encryption_keys'],
    columns: ['uploaded_files.encryption_version', 'uploaded_files.encryption_key_version'],
  });
});

test('25-row history remains partial before 0025 is fully applied', () => {
  const rows = appliedRows(25);
  assert.equal(
    classifyNotificationCommerceMigrationBoundary(rows.length, isMigrationHistoryPrefix(journal, rows)),
    'partial'
  );
  const schema = getExpectedNotificationCommerceSchema(25);
  assert.ok(schema?.tables.includes('notification_reconciliation_actions'));
  assert.ok(schema?.columns.includes('notification_usage_ledger.pricing_rule_id'));
  assert.ok(schema?.columns.includes('owner_wallets.reserved_balance_paise'));
});

test('26-row history is complete through 0025 and 27-row history is through 0026', () => {
  const rows = appliedRows(26);
  const boundary = classifyNotificationCommerceMigrationBoundary(
    rows.length,
    isMigrationHistoryPrefix(journal, rows)
  );

  assert.equal(boundary, 'through0025');
  const expected = getExpectedNotificationCommerceSchema(26);
  assert.equal(expected?.tables.length, 22);
  assert.equal(expected?.columns.length, 4);
  assert.equal(isNotificationCommerceSchemaCompatible(compareNotificationCommerceSchema({
    expected: expected!,
    actualTables: expected!.tables,
    actualColumns: expected!.columns,
  })), true);
  assert.equal(isNotificationCommerceSchemaCompatible(compareNotificationCommerceSchema({
    expected: expected!,
    actualTables: expected!.tables.filter((table) => table !== 'organization_encryption_keys'),
    actualColumns: expected!.columns,
  })), false);
  assert.equal(classifyNotificationCommerceMigrationBoundary(27, isMigrationHistoryPrefix(journal, appliedRows(27))), 'through0026');
  assert.equal(getExpectedNotificationCommerceSchema(27)?.tables.length, 22);
});

test('28-row history is through 0027 and includes cohort, recharge, and campaign objects', () => {
  const rows = appliedRows(28);
  const boundary = classifyNotificationCommerceMigrationBoundary(rows.length, isMigrationHistoryPrefix(journal, rows));
  assert.equal(boundary, 'through0027');
  const expected = getExpectedNotificationCommerceSchema(28);
  assert.equal(expected?.tables.length, 27);
  assert.equal(expected?.columns.length, 6);
  for (const table of ['notification_campaigns','notification_campaign_recipients','notification_wallet_recharge_orders','organization_standard_cohorts','standard_customer_cohort_counters']) {
    assert.ok(expected?.tables.includes(table));
  }
  assert.ok(expected?.columns.includes('organizations.commercial_classification'));
  assert.ok(expected?.columns.includes('organizations.onboarding_idempotency_key'));
});

test('29-row history is through 0028, 30-row history is through 0029, and 31-row history is complete through 0030', () => {
  const rowsThrough0028 = appliedRows(29);
  assert.equal(
    classifyNotificationCommerceMigrationBoundary(rowsThrough0028.length, isMigrationHistoryPrefix(journal, rowsThrough0028)),
    'through0028'
  );
  assert.deepEqual(getExpectedNotificationCommerceSchema(29), getExpectedNotificationCommerceSchema(28));

  const rowsThrough0029 = appliedRows(30);
  assert.equal(
    classifyNotificationCommerceMigrationBoundary(rowsThrough0029.length, isMigrationHistoryPrefix(journal, rowsThrough0029)),
    'through0029'
  );
  assert.deepEqual(getExpectedNotificationCommerceSchema(30), getExpectedNotificationCommerceSchema(28));

  const rowsThrough0030 = appliedRows(31);
  const boundary = classifyNotificationCommerceMigrationBoundary(rowsThrough0030.length, isMigrationHistoryPrefix(journal, rowsThrough0030));
  assert.equal(boundary, 'complete');
  const expectedComplete = getExpectedNotificationCommerceSchema(31);
  assert.ok(expectedComplete?.tables.includes('organization_whatsapp_configs'));
  assert.ok(expectedComplete?.columns.includes('notification_outbox.provider_error_code'));

  // Target-bounded 0028 (maxAllowedCount = 29) MUST reject a 30-entry / 0029 database state
  assert.equal(
    classifyNotificationCommerceMigrationBoundary(rowsThrough0028.length, isMigrationHistoryPrefix(journal, rowsThrough0028), 29),
    'through0028'
  );
  assert.equal(
    classifyNotificationCommerceMigrationBoundary(rowsThrough0029.length, isMigrationHistoryPrefix(journal, rowsThrough0029), 29),
    'unsupported'
  );
  assert.equal(getExpectedNotificationCommerceSchema(30, 29), undefined);
  assert.equal(
    classifyNotificationCommerceMigrationBoundary(rowsThrough0030.length, isMigrationHistoryPrefix(journal, rowsThrough0030), 30),
    'unsupported'
  );
});

test('schema evolution checks migration-specific objects at intermediate prefixes', () => {
  const after0022 = getExpectedNotificationCommerceSchema(23);
  const after0023 = getExpectedNotificationCommerceSchema(24);

  assert.ok(after0022?.tables.includes('notification_usage_ledger'));
  assert.equal(after0022?.columns.includes('owner_wallets.reserved_balance_paise'), false);
  assert.ok(after0023?.tables.includes('notification_delivery_reservations'));
  assert.ok(after0023?.columns.includes('owner_wallets.reserved_balance_paise'));
});

test('history hash, timestamp, order, missing rows, and extra rows remain guarded', () => {
  const cleanRows = appliedRows(21);
  assert.equal(isMigrationHistoryPrefix(journal, cleanRows), true);

  const wrongHash = appliedRows(21);
  wrongHash[5]!.hash = 'unexpected-hash';
  assert.equal(isMigrationHistoryPrefix(journal, wrongHash), false);

  const wrongTimestamp = appliedRows(21);
  wrongTimestamp[5]!.created_at = Number(wrongTimestamp[5]!.created_at) + 1;
  assert.equal(isMigrationHistoryPrefix(journal, wrongTimestamp), false);

  const reordered = appliedRows(21);
  [reordered[5], reordered[6]] = [reordered[6]!, reordered[5]!];
  assert.equal(isMigrationHistoryPrefix(journal, reordered), false);

  const missingMiddleMigration = appliedRows(21);
  missingMiddleMigration.splice(5, 1);
  assert.equal(isMigrationHistoryPrefix(journal, missingMiddleMigration), false);

  assert.equal(isMigrationHistoryPrefix(journal, appliedRows(20)), true);
  const unknownExtraMigration = [
    ...appliedRows(26),
    { hash: 'unknown-hash', created_at: 1_800_000_000_026 },
  ];
  assert.equal(isMigrationHistoryPrefix(journal, unknownExtraMigration), false);
  assert.equal(classifyNotificationCommerceMigrationBoundary(21, false), 'unsupported');
});
