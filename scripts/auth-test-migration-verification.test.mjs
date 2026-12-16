import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  APPROVED_MIGRATION_TARGETS,
  assertApprovedDatabaseIdentity,
  assertApprovedMigrationHistoryCount,
  assertStandardCohortImmutabilityTrigger,
  canonicalizeIndexPredicate,
  canonicalizeCheckConstraintDefinition,
  isIndexOwningConstraintType,
  normalizePostgresIdentifier,
  normalizePostgresTextArray,
  assertPostMigrationCatalogMatchesSnapshot,
  readPostMigrationCatalog,
  resolveApprovedMigrationTarget,
  safeMigrationDiagnostic,
} from './auth-test-migration-verification.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshot = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/0031_snapshot.json'), 'utf8'));
const journal = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/_journal.json'), 'utf8'));
const entries = journal.entries.map((entry, index) => ({
  tag: entry.tag,
  hash: `hash-${index}`,
  when: entry.when,
}));
const correctIdentity = {
  database: 'pgmantra_auth_test', role: 'pgmantra_test_user', server_address: '127.0.0.1', port: 5432,
};

function catalogFromSnapshot(source = snapshot) {
  const catalog = {
    tables: [], columns: [], indexes: [], constraints: [], foreignKeys: [],
    enums: [], views: [], policies: [], sequences: [], triggers: [],
  };
  for (const [qualifiedName, table] of Object.entries(source.tables)) {
    const tableName = qualifiedName.slice('public.'.length);
    catalog.tables.push({ table_name: tableName });
    for (const [columnName, column] of Object.entries(table.columns)) {
      const type = ({ serial: 'integer', bigserial: 'bigint', timestamp: 'timestamp without time zone',
        timestamptz: 'timestamp with time zone', time: 'time without time zone', timetz: 'time with time zone' })[column.type] ?? column.type;
      catalog.columns.push({ table_name: tableName, column_name: columnName, data_type: type, not_null: column.notNull });
      if (column.type === 'serial' || column.type === 'bigserial') {
        const sequenceName = `${tableName}_${columnName}_seq`;
        catalog.sequences.push({ sequence_name: sequenceName.length > 63 ? sequenceName.slice(0, 63) : sequenceName });
      }
    }
    for (const index of Object.values(table.indexes ?? {})) {
      catalog.indexes.push({ table_name: tableName, index_name: index.name, is_unique: index.isUnique,
        is_valid: true, is_ready: true, method: index.method,
        columns: index.columns.map((column) => column.expression), predicate: index.where ?? null });
    }
    for (const foreignKey of Object.values(table.foreignKeys ?? {})) {
      const name = normalizePostgresIdentifier(foreignKey.name);
      catalog.constraints.push({ table_schema: 'public', table_name: tableName, constraint_name: name,
        constraint_type: 'f', columns: foreignKey.columnsFrom, referenced_schema: 'public',
        referenced_table: foreignKey.tableTo, referenced_columns: foreignKey.columnsTo,
        on_delete: foreignKey.onDelete, on_update: foreignKey.onUpdate,
        is_deferrable: false, initially_deferred: false, is_validated: true });
      catalog.foreignKeys.push({ table_schema: 'public', table_name: tableName, constraint_name: name,
        referenced_schema: 'public', referenced_table: foreignKey.tableTo, columns_from: foreignKey.columnsFrom,
        columns_to: foreignKey.columnsTo, on_delete: foreignKey.onDelete, on_update: foreignKey.onUpdate,
        is_deferrable: false, initially_deferred: false, is_validated: true });
    }
    for (const check of Object.values(table.checkConstraints ?? {})) {
      catalog.constraints.push({ table_schema: 'public', table_name: tableName, constraint_name: normalizePostgresIdentifier(check.name),
        constraint_type: 'c', definition: `CHECK (${check.value})`, columns: [],
        is_deferrable: false, initially_deferred: false, is_validated: true });
    }
    for (const unique of Object.values(table.uniqueConstraints ?? {})) {
      catalog.constraints.push({ table_schema: 'public', table_name: tableName, constraint_name: normalizePostgresIdentifier(unique.name),
        constraint_type: 'u', columns: unique.columns, is_deferrable: false, initially_deferred: false, is_validated: true });
    }
    for (const primary of Object.values(table.compositePrimaryKeys ?? {})) {
      catalog.constraints.push({ table_schema: 'public', table_name: tableName, constraint_name: normalizePostgresIdentifier(primary.name),
        constraint_type: 'p', columns: primary.columns, is_deferrable: false, initially_deferred: false, is_validated: true });
    }
    if (!Object.keys(table.compositePrimaryKeys ?? {}).length && Object.values(table.columns).some((column) => column.primaryKey)) {
      catalog.constraints.push({ table_schema: 'public', table_name: tableName, constraint_name: `${tableName}_pkey`,
        constraint_type: 'p', columns: Object.values(table.columns).filter((column) => column.primaryKey).map((column) => column.name),
        is_deferrable: false, initially_deferred: false, is_validated: true });
    }
    for (const policy of Object.values(table.policies ?? {})) {
      catalog.policies.push({ table_name: tableName, policy_name: policy.name });
    }
  }
  for (const [qualifiedName, item] of Object.entries(source.enums ?? {})) {
    for (const label of item.values) catalog.enums.push({ enum_name: qualifiedName.slice('public.'.length), enum_label: label });
  }
  for (const qualifiedName of Object.keys(source.views ?? {})) {
    catalog.views.push({ view_name: qualifiedName.slice('public.'.length) });
  }
  if (source.tables['public.organization_standard_cohorts']) catalog.triggers.push({
    table_schema: 'public', table_name: 'organization_standard_cohorts',
    trigger_name: 'organization_standard_cohorts_immutable_trigger',
    function_name: 'prevent_standard_cohort_assignment_mutation', enabled: 'O',
    is_before: true, on_update: true, on_delete: true,
    function_definition: "CREATE OR REPLACE FUNCTION public.prevent_standard_cohort_assignment_mutation() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Standard customer cohort assignments are immutable'; END; $$ LANGUAGE plpgsql",
  });
  return catalog;
}

test('accepts only the exact local PostgreSQL identity', () => {
  assert.equal(assertApprovedDatabaseIdentity(correctIdentity), true);
  for (const override of [
    { database: 'other_test' }, { role: 'postgres' }, { server_address: '127.0.0.2' }, { port: 5433 },
  ]) {
    assert.throws(() => assertApprovedDatabaseIdentity({ ...correctIdentity, ...override }), /exact approved fixture/);
  }
});

test('requires exact 21-row, 26-row, 27-row, 28-row, 29-row, 30-row, and 31-row hash/timestamp prefixes', () => {
  for (const count of [21, 26, 27, 28, 29, 30, 31]) {
    assert.equal(assertApprovedMigrationHistoryCount(entries, entries.slice(0, count).map((entry) => ({
      hash: entry.hash, created_at: entry.when,
    })), count), true);
  }
  assert.throws(() => assertApprovedMigrationHistoryCount(entries, entries.slice(0, 25), 26), /exactly 26/);
  const wrongHash = entries.slice(0, 26).map((entry) => ({ hash: entry.hash, created_at: entry.when }));
  wrongHash[24].hash = 'unexpected';
  assert.throws(() => assertApprovedMigrationHistoryCount(entries, wrongHash, 26), /entry 24/);
  const wrongTimestamp = entries.slice(0, 26).map((entry) => ({ hash: entry.hash, created_at: entry.when }));
  wrongTimestamp[25].created_at++;
  assert.throws(() => assertApprovedMigrationHistoryCount(entries, wrongTimestamp, 26), /entry 25/);
  const wrongLatest = structuredClone(entries);
  wrongLatest[25].tag = '0026_unapproved';
  assert.throws(() => assertApprovedMigrationHistoryCount(wrongLatest, wrongTimestamp, 26), /does not end at the approved 0025/);
  const wrongPaytmLatest = structuredClone(entries);
  wrongPaytmLatest[26].tag = '0026_unapproved';
  const through0026 = entries.slice(0, 27).map((entry) => ({ hash: entry.hash, created_at: entry.when }));
  assert.throws(() => assertApprovedMigrationHistoryCount(wrongPaytmLatest, through0026, 27), /does not end at the approved 0026 Paytm/);
  const wrongRazorpayFinal = structuredClone(entries);
  wrongRazorpayFinal[28].tag = '0028_unapproved';
  const through0028 = entries.slice(0, 29).map((entry) => ({ hash: entry.hash, created_at: entry.when }));
  assert.throws(() => assertApprovedMigrationHistoryCount(wrongRazorpayFinal, through0028, 29), /does not end at the approved 0028/);
  const wrongFinal = structuredClone(entries);
  wrongFinal[29].tag = '0029_unapproved';
  const through0029 = entries.slice(0, 30).map((entry) => ({ hash: entry.hash, created_at: entry.when }));
  assert.throws(() => assertApprovedMigrationHistoryCount(wrongFinal, through0029, 30), /does not end at the approved 0029/);
  const wrong0030Final = structuredClone(entries);
  wrong0030Final[30].tag = '0030_unapproved';
  const through0030 = entries.map((entry) => ({ hash: entry.hash, created_at: entry.when }));
  assert.throws(() => assertApprovedMigrationHistoryCount(wrong0030Final, through0030, 31), /does not end at the approved 0030/);
});

test('resolveApprovedMigrationTarget fails closed by default and isolates auth-test from cohort-test env', () => {
  assert.throws(
    () => resolveApprovedMigrationTarget({ argv: [], environment: {} }),
    /Explicit migration target is required/
  );
  assert.throws(
    () => resolveApprovedMigrationTarget({ argv: [], environment: { PGDESK_AUTH_TEST_MIGRATION_TARGET: '0027_early_sphinx' } }),
    /Unsupported migration target/
  );
  assert.throws(
    () => resolveApprovedMigrationTarget({ argv: ['--target=0028_razorpay_notification_wallet_provider'], environment: { PGDESK_AUTH_TEST_MIGRATION_TARGET: '0029_uploaded_files_delete_pending' } }),
    /Conflicting migration target/
  );
  assert.throws(
    () => resolveApprovedMigrationTarget({ argv: ['--target'], environment: {} }),
    /Invalid --target CLI flag/
  );

  // Cohort target resolver ignores PGDESK_AUTH_TEST_MIGRATION_TARGET
  assert.throws(
    () => resolveApprovedMigrationTarget({
      argv: [],
      environment: { PGDESK_AUTH_TEST_MIGRATION_TARGET: '0029_uploaded_files_delete_pending' },
      envVarName: 'PGDESK_COHORT_TEST_MIGRATION_TARGET',
    }),
    /Explicit migration target is required.*PGDESK_COHORT_TEST_MIGRATION_TARGET/
  );

  const t28 = resolveApprovedMigrationTarget({ argv: ['--target=0028_razorpay_notification_wallet_provider'], environment: {} });
  assert.equal(t28, APPROVED_MIGRATION_TARGETS['0028_razorpay_notification_wallet_provider']);
  assert.equal(t28.entryCount, 29);
  assert.equal(t28.finalSnapshot, '0028_snapshot.json');

  const t29 = resolveApprovedMigrationTarget({ argv: ['--target', '0029_uploaded_files_delete_pending'], environment: {} });
  assert.equal(t29, APPROVED_MIGRATION_TARGETS['0029_uploaded_files_delete_pending']);
  assert.equal(t29.entryCount, 30);
  assert.equal(t29.finalSnapshot, '0029_snapshot.json');

  const t30 = resolveApprovedMigrationTarget({ argv: ['--target', '0030_organization_whatsapp_configs'], environment: {} });
  assert.equal(t30, APPROVED_MIGRATION_TARGETS['0030_organization_whatsapp_configs']);
  assert.equal(t30.entryCount, 31);
  assert.equal(t30.finalSnapshot, '0030_snapshot.json');
  assert.equal(t30.expectedIndexCount, 174);

  const t31 = resolveApprovedMigrationTarget({ argv: ['--target', '0031_historical_logbook_records'], environment: {} });
  assert.equal(t31, APPROVED_MIGRATION_TARGETS['0031_historical_logbook_records']);
  assert.equal(t31.entryCount, 32);
  assert.equal(t31.finalSnapshot, '0031_snapshot.json');
  assert.equal(t31.expectedIndexCount, 176);
});

test('accepts the full expected schema snapshot including constraints, indexes, and foreign keys', () => {
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(snapshot, catalogFromSnapshot()), true);
});

test('verifies the cohort assignment immutability trigger and rejects missing or weakened definitions', () => {
  const catalog = catalogFromSnapshot();
  assert.equal(assertStandardCohortImmutabilityTrigger(catalog), true);
  for (const mutate of [
    (value) => { value.triggers = []; },
    (value) => { value.triggers[0].enabled = 'D'; },
    (value) => { value.triggers[0].on_update = false; },
    (value) => { value.triggers[0].function_definition = 'RETURN NEW'; },
  ]) {
    const invalid = structuredClone(catalog);
    mutate(invalid);
    assert.throws(() => assertStandardCohortImmutabilityTrigger(invalid), /immutability trigger/);
  }
});

test('accepts PostgreSQL deparsing of the coupon redemptions money check expression', () => {
  const expected = snapshot.tables['public.coupon_redemptions'].checkConstraints.coupon_redemptions_money_check.value;
  const actual = 'CHECK (((discount_applied_paise >= 0) AND (subtotal_before_discount_paise >= 0) AND (discount_applied_paise <= subtotal_before_discount_paise)))';
  assert.equal(canonicalizeCheckConstraintDefinition(expected, 'coupon_redemptions'),
    canonicalizeCheckConstraintDefinition(actual, 'coupon_redemptions'));

  const catalog = catalogFromSnapshot();
  catalog.constraints.find((constraint) => constraint.constraint_name === 'coupon_redemptions_money_check').definition = actual;
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), true);
});

test('canonicalizes the PostgreSQL text IN-list deparse as = ANY (ARRAY[...])', () => {
  const expected = `"coupon_redemptions"."status" IN ('APPLIED', 'REVERSED')`;
  const actual = `CHECK ((status = ANY (ARRAY['APPLIED'::text, 'REVERSED'::text])))`;
  const columnTypes = { status: 'text' };
  assert.equal(canonicalizeCheckConstraintDefinition(expected, 'coupon_redemptions', columnTypes),
    canonicalizeCheckConstraintDefinition(actual, 'coupon_redemptions', columnTypes));

  const qualifiedActual = `"coupon_redemptions"."status" = ANY (ARRAY['APPLIED'::varchar, 'REVERSED'::character varying])`;
  assert.equal(canonicalizeCheckConstraintDefinition(expected, 'coupon_redemptions', columnTypes),
    canonicalizeCheckConstraintDefinition(qualifiedActual, 'coupon_redemptions', columnTypes));

  const catalog = catalogFromSnapshot();
  catalog.constraints.find((constraint) => constraint.constraint_name === 'coupon_redemptions_status_check').definition = actual;
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), true);
});

test('text IN and ANY normalization preserves values, order, exact LHS, and type compatibility', () => {
  const expected = `status IN ('APPLIED', 'REVERSED')`;
  const canonicalExpected = canonicalizeCheckConstraintDefinition(expected, 'coupon_redemptions', { status: 'text' });
  const different = [
    `status = ANY (ARRAY['APPLIED'::text, 'PENDING'::text])`,
    `status = ANY (ARRAY['APPLIED'::text])`,
    `status = ANY (ARRAY['APPLIED'::text, 'REVERSED'::text, 'PENDING'::text])`,
    `status = ANY (ARRAY['REVERSED'::text, 'APPLIED'::text])`,
    `subscription_id = ANY (ARRAY['APPLIED'::text, 'REVERSED'::text])`,
    `status = ANY (ARRAY['APPLIED'::integer, 'REVERSED'::integer])`,
    `status = ANY (ARRAY[lower('APPLIED')::text, 'REVERSED'::text])`,
    `status = ANY (other_status_array)`,
  ];
  for (const expression of different) {
    assert.notEqual(canonicalizeCheckConstraintDefinition(expression, 'coupon_redemptions', {
      status: 'text', subscription_id: 'integer',
    }), canonicalExpected, expression);
  }
});

test('canonicalizes PostgreSQL TRIM(BOTH FROM expression) deparsing without broadening trim modes', () => {
  const expected = 'length(trim("coupons"."code")) > 0';
  const actual = 'CHECK ((length(TRIM(BOTH FROM code)) > 0))';
  const canonicalExpected = canonicalizeCheckConstraintDefinition(expected, 'coupons');
  assert.equal(canonicalExpected, canonicalizeCheckConstraintDefinition(actual, 'coupons'));

  const equivalentIdentifiers = [
    'length(TRIM(code)) > 0',
    'length(trim("coupons".code)) > 0',
    'length(trim("code")) > 0',
  ];
  for (const expression of equivalentIdentifiers) {
    assert.equal(canonicalExpected, canonicalizeCheckConstraintDefinition(expression, 'coupons'));
  }

  assert.notEqual(canonicalExpected,
    canonicalizeCheckConstraintDefinition('length(trim(LEADING FROM code)) > 0', 'coupons'));
  assert.notEqual(canonicalExpected,
    canonicalizeCheckConstraintDefinition('length(trim(TRAILING FROM code)) > 0', 'coupons'));

  const different = [
    'length(trim(description)) > 0',
    'length(trim(code)) > 1',
    'length(trim(code)) >= 0',
    'length(trim(lower(code))) > 0',
  ];
  for (const expression of different) {
    assert.notEqual(canonicalExpected, canonicalizeCheckConstraintDefinition(expression, 'coupons'), expression);
  }

  const nestedExpected = 'length(trim(lower("coupons"."code"))) > 0';
  const nestedActual = 'CHECK ((length(TRIM(BOTH FROM lower(code))) > 0))';
  assert.equal(canonicalizeCheckConstraintDefinition(nestedExpected, 'coupons'),
    canonicalizeCheckConstraintDefinition(nestedActual, 'coupons'));
});

test('audits every snapshot check expression against a representative wrapped PostgreSQL form', () => {
  let count = 0;
  for (const [qualifiedTable, table] of Object.entries(snapshot.tables)) {
    const tableName = qualifiedTable.slice('public.'.length);
    const columnTypes = Object.fromEntries(Object.entries(table.columns).map(([name, column]) => [name, column.type]));
    for (const constraint of Object.values(table.checkConstraints ?? {})) {
      count += 1;
      const actual = `CHECK ((${constraint.value
        .replaceAll(`"${tableName}".`, '')
        .replace(/"([A-Za-z_][A-Za-z0-9_$]*)"/g, '$1')}))`;
      assert.equal(canonicalizeCheckConstraintDefinition(constraint.value, tableName, columnTypes),
        canonicalizeCheckConstraintDefinition(actual, tableName, columnTypes),
        `${qualifiedTable}.${constraint.name}`);
    }
  }
  assert.equal(count, Object.values(snapshot.tables).reduce((total, table) =>
    total + Object.keys(table.checkConstraints ?? {}).length, 0));
});

test('removes only compatible contextual text literal casts in comparison expressions', () => {
  const expected = `"coupons"."discount_value" > 0 AND ("coupons"."discount_type" <> 'PERCENTAGE' OR "coupons"."discount_value" <= 10000)`;
  const actual = `CHECK (((discount_value > 0) AND ((discount_type <> 'PERCENTAGE'::text) OR (discount_value <= 10000))))`;
  const types = { discount_value: 'bigint', discount_type: 'text' };
  assert.equal(canonicalizeCheckConstraintDefinition(expected, 'coupons', types),
    canonicalizeCheckConstraintDefinition(actual, 'coupons', types));

  const catalog = catalogFromSnapshot();
  catalog.constraints.find((item) => item.constraint_name === 'coupons_discount_value_check').definition = actual;
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), true);

  const incompatible = [
    actual.replace("'PERCENTAGE'::text", "'PERCENTAGE'::integer"),
    actual.replace("'PERCENTAGE'::text", "'PERCENTAGE'::citext"),
    actual.replace("'PERCENTAGE'::text", "'OTHER'::text"),
    actual.replace('discount_value <= 10000', 'discount_value < 10000'),
    actual.replace('discount_value > 0', 'discount_value > 1'),
    actual.replace("discount_type <> 'PERCENTAGE'::text", "discount_type <> 'PERCENTAGE'::text AND discount_value > 0"),
    `CHECK ((((discount_value > 0) AND (discount_type <> 'PERCENTAGE'::text)) OR (discount_value <= 10000)))`,
  ];
  const canonicalExpected = canonicalizeCheckConstraintDefinition(expected, 'coupons', types);
  for (const expression of incompatible) {
    assert.notEqual(canonicalizeCheckConstraintDefinition(expression, 'coupons', types), canonicalExpected, expression);
  }

  const numericExpected = 'attempt_count >= 0';
  assert.equal(canonicalizeCheckConstraintDefinition(numericExpected, 'notification_outbox', { attempt_count: 'integer' }),
    canonicalizeCheckConstraintDefinition('CHECK ((attempt_count >= 0::integer))', 'notification_outbox', { attempt_count: 'integer' }));
  assert.notEqual(canonicalizeCheckConstraintDefinition(numericExpected, 'notification_outbox', { attempt_count: 'integer' }),
    canonicalizeCheckConstraintDefinition('attempt_count >= 0::bigint', 'notification_outbox', { attempt_count: 'integer' }));
});

test('audits PostgreSQL ANY deparsing for numeric and enum IN-list constraints', () => {
  const integerExpected = snapshot.tables['public.uploaded_files'].checkConstraints.uploaded_files_encryption_version_check.value;
  const integerActual = 'CHECK ((encryption_version = ANY (ARRAY[0, 1])))';
  assert.equal(canonicalizeCheckConstraintDefinition(integerExpected, 'uploaded_files', { encryption_version: 'integer' }),
    canonicalizeCheckConstraintDefinition(integerActual, 'uploaded_files', { encryption_version: 'integer' }));

  const enumExpected = snapshot.tables['public.invitations'].checkConstraints.invitations_role_scope_check.value;
  const enumActual = `CHECK ((role = ANY (ARRAY['OWNER'::user_role, 'MANAGER'::user_role, 'TENANT'::user_role]) AND ((role = 'TENANT'::user_role) = (tenant_id IS NOT NULL))))`;
  const enumTypes = { role: 'user_role', tenant_id: 'integer' };
  assert.equal(canonicalizeCheckConstraintDefinition(enumExpected, 'invitations', enumTypes),
    canonicalizeCheckConstraintDefinition(enumActual, 'invitations', enumTypes));
  assert.notEqual(canonicalizeCheckConstraintDefinition(enumExpected, 'invitations', enumTypes),
    canonicalizeCheckConstraintDefinition(enumActual.replaceAll("::user_role", '::text'), 'invitations', enumTypes));
});

test('unwraps one parenthesized numeric literal in PostgreSQL bigint ANY arrays only', () => {
  const expected = snapshot.tables['public.organization_standard_cohorts']
    .checkConstraints.organization_standard_cohort_fee_check.value;
  const types = { assigned_platform_fee_paise: 'bigint' };
  const deparsed = 'CHECK ((assigned_platform_fee_paise = ANY (ARRAY[(5000)::bigint, (10000)::bigint])))';
  assert.equal(canonicalizeCheckConstraintDefinition(expected, 'organization_standard_cohorts', types),
    canonicalizeCheckConstraintDefinition(deparsed, 'organization_standard_cohorts', types));

  const canonicalExpected = canonicalizeCheckConstraintDefinition(expected, 'organization_standard_cohorts', types);
  for (const malformed of [
    'CHECK ((assigned_platform_fee_paise = ANY (ARRAY[(5000)::integer, (10000)::bigint])))',
    'CHECK ((assigned_platform_fee_paise = ANY (ARRAY[(5001)::bigint, (10000)::bigint])))',
    'CHECK ((assigned_platform_fee_paise = ANY (ARRAY[((5000))::bigint, (10000)::bigint])))',
  ]) {
    assert.notEqual(canonicalizeCheckConstraintDefinition(malformed, 'organization_standard_cohorts', types),
      canonicalExpected, malformed);
  }
  assert.throws(() => canonicalizeCheckConstraintDefinition(
    'CHECK ((assigned_platform_fee_paise = ANY (ARRAY[(5000::bigint, (10000)::bigint])))',
    'organization_standard_cohorts', types), /unbalanced parentheses/);
});

test('canonicalizes a singleton text IN list to equality only with compatible column typing', () => {
  const expected = snapshot.tables['public.payment_gateway_orders'].checkConstraints.payment_gateway_orders_gateway_check.value;
  const actual = `CHECK ((gateway = 'RAZORPAY'::text))`;
  const types = { gateway: 'text' };
  assert.equal(canonicalizeCheckConstraintDefinition(expected, 'payment_gateway_orders', types),
    canonicalizeCheckConstraintDefinition(actual, 'payment_gateway_orders', types));

  const catalog = catalogFromSnapshot();
  catalog.constraints.find((item) => item.constraint_name === 'payment_gateway_orders_gateway_check').definition = actual;
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), true);

  const canonicalExpected = canonicalizeCheckConstraintDefinition(expected, 'payment_gateway_orders', types);
  for (const expression of [
    `gateway = 'OTHER'::text`,
    `gateway = 'RAZORPAY'::integer`,
    `gateway = 'RAZORPAY'::citext`,
    `other_gateway = 'RAZORPAY'::text`,
  ]) {
    assert.notEqual(canonicalizeCheckConstraintDefinition(expression, 'payment_gateway_orders', types), canonicalExpected, expression);
  }
  assert.notEqual(canonicalizeCheckConstraintDefinition(expected, 'payment_gateway_orders'),
    canonicalizeCheckConstraintDefinition(actual, 'payment_gateway_orders'));
});

test('canonicalizes integer BETWEEN as a grouped inclusive comparison pair', () => {
  const rules = snapshot.tables['public.pricing_rules'].checkConstraints.pricing_rules_discount_bps_check.value;
  const rulesActual = `CHECK ((((annual_discount_basis_points >= 0) AND (annual_discount_basis_points <= 10000)) AND ((gst_rate_basis_points >= 0) AND (gst_rate_basis_points <= 10000))))`;
  const types = { annual_discount_basis_points: 'integer', gst_rate_basis_points: 'integer' };
  assert.equal(canonicalizeCheckConstraintDefinition(rules, 'pricing_rules', types),
    canonicalizeCheckConstraintDefinition(rulesActual, 'pricing_rules', types));

  const versions = snapshot.tables['public.pricing_versions'].checkConstraints.pricing_versions_annual_discount_check.value;
  const versionsActual = `CHECK (((annual_discount_basis_points >= 0) AND (annual_discount_basis_points <= 10000)))`;
  assert.equal(canonicalizeCheckConstraintDefinition(versions, 'pricing_versions', { annual_discount_basis_points: 'integer' }),
    canonicalizeCheckConstraintDefinition(versionsActual, 'pricing_versions', { annual_discount_basis_points: 'integer' }));

  const expected = canonicalizeCheckConstraintDefinition(rules, 'pricing_rules', types);
  const different = [
    rulesActual.replace('>= 0', '>= 1'),
    rulesActual.replace('<= 10000', '<= 9999'),
    rulesActual.replace('annual_discount_basis_points >= 0', 'annual_discount_basis_points > 0'),
    `CHECK (((annual_discount_basis_points >= 0) AND (annual_discount_basis_points <= 10000)))`,
    rulesActual.replace('annual_discount_basis_points >= 0', 'trial_duration_days >= 0'),
    `CHECK ((((annual_discount_basis_points >= 0) AND (gst_rate_basis_points >= 0)) AND ((annual_discount_basis_points <= 10000) OR (gst_rate_basis_points <= 10000))))`,
  ];
  for (const expression of different) {
    assert.notEqual(canonicalizeCheckConstraintDefinition(expression, 'pricing_rules', types), expected, expression);
  }

  // Without schema type evidence, BETWEEN remains unsupported and strict.
  assert.notEqual(canonicalizeCheckConstraintDefinition(versions, 'pricing_versions'),
    canonicalizeCheckConstraintDefinition(versionsActual, 'pricing_versions'));
  assert.notEqual(canonicalizeCheckConstraintDefinition('annual_discount_basis_points BETWEEN 0.5 AND 10000', 'pricing_versions', { annual_discount_basis_points: 'integer' }),
    canonicalizeCheckConstraintDefinition('annual_discount_basis_points >= 0.5 AND annual_discount_basis_points <= 10000', 'pricing_versions', { annual_discount_basis_points: 'integer' }));
  assert.notEqual(canonicalizeCheckConstraintDefinition('annual_discount_basis_points BETWEEN 0 AND 2147483648', 'pricing_versions', { annual_discount_basis_points: 'integer' }),
    canonicalizeCheckConstraintDefinition('annual_discount_basis_points >= 0 AND annual_discount_basis_points <= 2147483648', 'pricing_versions', { annual_discount_basis_points: 'integer' }));
});

test('reports all check-constraint mismatches in one verification error', () => {
  const catalog = catalogFromSnapshot();
  const first = catalog.constraints.find((item) => item.constraint_name === 'coupons_discount_value_check');
  const second = catalog.constraints.find((item) => item.constraint_name === 'wallet_transactions_money_check');
  first.definition = `CHECK ((discount_value > 2 AND (discount_type <> 'PERCENTAGE'::text OR discount_value <= 10000)))`;
  second.definition = `CHECK ((amount_paise >= 0 AND balance_after_paise >= 0))`;
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), (error) => {
    assert.match(error.message, /found 2 mismatch\(es\)/);
    assert.match(error.message, /coupons_discount_value_check/);
    assert.match(error.message, /wallet_transactions_money_check/);
    assert.match(error.message, /expected_expression=/);
    assert.match(error.message, /actual_expression=/);
    return true;
  });
});

test('malformed TRIM expressions fail safely during check canonicalization', () => {
  for (const expression of [
    'length(trim()) > 0',
    'length(trim(BOTH FROM)) > 0',
    'length(trim(BOTH code)) > 0',
    'length(trim(BOTH FROM code',
  ]) {
    assert.throws(() => canonicalizeCheckConstraintDefinition(expression, 'coupons'), /malformed TRIM/i, expression);
  }
});

test('check-expression canonicalization preserves complete identifiers, operators, literals, and conditions', () => {
  const expected = snapshot.tables['public.coupon_redemptions'].checkConstraints.coupon_redemptions_money_check.value;
  const equivalent = [
    'discount_applied_paise >= 0 AND subtotal_before_discount_paise >= 0 AND discount_applied_paise <= subtotal_before_discount_paise',
    '(("coupon_redemptions"."discount_applied_paise" >= (0)) AND (("coupon_redemptions"."subtotal_before_discount_paise" >= 0)) AND ("coupon_redemptions"."discount_applied_paise" <= "coupon_redemptions"."subtotal_before_discount_paise"))',
  ];
  for (const expression of equivalent) {
    assert.equal(canonicalizeCheckConstraintDefinition(expected, 'coupon_redemptions'),
      canonicalizeCheckConstraintDefinition(expression, 'coupon_redemptions'));
  }

  const different = [
    expected.replace(' >= 0', ' > 0'),
    expected.replace('>= 0', '>= 1'),
    '"coupon_redemptions"."discount_applied_paise" >= 0 AND "coupon_redemptions"."discount_applied_paise" <= "coupon_redemptions"."subtotal_before_discount_paise"',
    expected.replace('"coupon_redemptions"."discount_applied_paise" >= 0', '"other_table"."discount_applied_paise" >= 0'),
    '"coupon_redemptions"."discount_applied_paise" >= 0 AND "coupon_redemptions"."subtotal_before_discount_paise" >= 0 AND "coupon_redemptions"."discount_applied_paise" < "coupon_redemptions"."subtotal_before_discount_paise"',
  ];
  for (const expression of different) {
    assert.notEqual(canonicalizeCheckConstraintDefinition(expected, 'coupon_redemptions'),
      canonicalizeCheckConstraintDefinition(expression, 'coupon_redemptions'));
  }
});

test('check-constraint mismatch diagnostics include bounded expected and actual definitions and validation state', () => {
  const catalog = catalogFromSnapshot();
  const constraint = catalog.constraints.find((item) => item.table_name === 'coupon_redemptions' &&
    item.constraint_name === 'coupon_redemptions_money_check' && item.constraint_type === 'c');
  const actualExpression = 'CHECK (((discount_applied_paise > 0) AND (subtotal_before_discount_paise >= 0) AND (discount_applied_paise <= subtotal_before_discount_paise)))';
  constraint.definition = actualExpression;
  let diagnostic = '';
  try {
    assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog);
  } catch (error) {
    diagnostic = error.message;
  }
  assert.match(diagnostic, /public\.coupon_redemptions\.coupon_redemptions_money_check\.c/);
  assert.match(diagnostic, /exists=true/);
  assert.match(diagnostic, /expected_expression=/);
  assert.match(diagnostic, /actual_expression=/);
  assert.match(diagnostic, /coupon_redemptions.*discount_applied_paise/);
  assert.match(diagnostic, /actual_expression=.*CHECK/);
  assert.match(diagnostic, /expected_validated=true; actual_validated=true/);
  assert.doesNotMatch(diagnostic, /postgres:\/\/|hunter2/);
});

test('check-constraint diagnostics identify missing constraints and redact bounded secret-like literals', () => {
  const missing = catalogFromSnapshot();
  missing.constraints = missing.constraints.filter((item) => item.constraint_name !== 'coupon_redemptions_money_check');
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, missing), (error) => {
    assert.match(error.message, /exists=false/);
    assert.match(error.message, /actual_expression=<missing>/);
    assert.match(error.message, /expected_validated=true; actual_validated=<missing>/);
    return true;
  });

  const unsafe = catalogFromSnapshot();
  const constraint = unsafe.constraints.find((item) => item.constraint_name === 'coupon_redemptions_money_check');
  constraint.definition = "CHECK (password = 'hunter2' AND callback = 'postgres://user:credential@host/db')";
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, unsafe), (error) => {
    assert.match(error.message, /expected_expression=/);
    assert.match(error.message, /actual_expression=/);
    assert.doesNotMatch(error.message, /hunter2|credential@host|postgres:\/\//);
    assert.ok(error.message.length < 2000);
    return true;
  });
});

test('normalizes long constraint identifiers by UTF-8 bytes without changing short names', () => {
  assert.equal(normalizePostgresIdentifier('short_constraint_name'), 'short_constraint_name');
  assert.equal(normalizePostgresIdentifier(`fk_${'x'.repeat(100)}`).length, 63);
  const multibyteName = `${'a'.repeat(61)}éand_more`;
  const normalized = normalizePostgresIdentifier(multibyteName);
  assert.equal(normalized, `${'a'.repeat(61)}é`);
  assert.equal(Buffer.byteLength(normalized, 'utf8'), 63);

  const longSnapshot = structuredClone(snapshot);
  const [tableName, table] = Object.entries(longSnapshot.tables).find(([, item]) => Object.keys(item.foreignKeys ?? {}).length);
  const [foreignKeyKey, foreignKey] = Object.entries(table.foreignKeys)[0];
  foreignKey.name = `fk_${'n'.repeat(90)}_table_reference`;
  const catalog = catalogFromSnapshot(longSnapshot);
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(longSnapshot, catalog), true);
});

test('rejects expected foreign-key names that collide after PostgreSQL truncation', () => {
  const colliding = structuredClone(snapshot);
  const [, table] = Object.entries(colliding.tables).find(([, item]) => Object.keys(item.foreignKeys ?? {}).length);
  const prefix = `fk_${'collision'.repeat(10)}`;
  table.foreignKeys.collision_one = { ...Object.values(table.foreignKeys)[0],
    name: `${prefix}_first`, tableFrom: table.name };
  table.foreignKeys.collision_two = { ...Object.values(table.foreignKeys)[0],
    name: `${prefix}_second`, tableFrom: table.name };
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(colliding, catalogFromSnapshot(colliding)),
    /constraint names collide after PostgreSQL 63-byte truncation/);
});

test('continues checking foreign-key columns, target schema, actions, and constraint state', () => {
  const mutations = [
    (catalog, actual) => { actual.referenced_table = 'wrong_target'; },
    (catalog, actual) => { actual.referenced_schema = 'other_schema'; },
    (catalog, actual) => { actual.columns_to = ['wrong_column']; },
    (catalog, actual) => { actual.columns_from = ['wrong_column']; },
    (catalog, actual) => { actual.on_delete = 'cascade'; },
    (catalog, actual) => { actual.on_update = 'cascade'; },
    (catalog, actual) => { actual.is_deferrable = true; },
    (catalog, actual) => { actual.initially_deferred = true; },
    (catalog, actual) => { actual.is_validated = false; },
  ];
  for (const mutate of mutations) {
    const catalog = catalogFromSnapshot();
    const actual = catalog.foreignKeys[0];
    mutate(catalog, actual);
    assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog));
  }
});

test('reports missing and unexpected foreign-key constraints', () => {
  const missing = catalogFromSnapshot();
  const removed = missing.foreignKeys.pop();
  missing.constraints = missing.constraints.filter((constraint) => constraint.constraint_name !== removed.constraint_name || constraint.constraint_type !== 'f');
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, missing), /public constraints|foreign key definitions/);

  const unexpected = catalogFromSnapshot();
  unexpected.constraints.push({ table_schema: 'public', table_name: 'users', constraint_name: 'unexpected_fk',
    constraint_type: 'f', columns: ['id'], referenced_schema: 'public', referenced_table: 'organizations',
    referenced_columns: ['id'], on_delete: 'no action', on_update: 'no action',
    is_deferrable: false, initially_deferred: false, is_validated: true });
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, unexpected), /public constraints/);
});

test('normalizes driver arrays and strict PostgreSQL text-array literals', () => {
  assert.deepEqual(normalizePostgresTextArray(['organization_id']), ['organization_id']);
  assert.deepEqual(normalizePostgresTextArray('{organization_id}'), ['organization_id']);
  assert.deepEqual(normalizePostgresTextArray('{organization_id,created_at}'), ['organization_id', 'created_at']);
  assert.deepEqual(normalizePostgresTextArray('{}'), []);
  assert.deepEqual(normalizePostgresTextArray(String.raw`{"column,with,comma","quote\"name","back\\slash"}`),
    ['column,with,comma', 'quote"name', 'back\\slash']);
  for (const malformed of [null, undefined, 1, '{organization_id', '{organization_id,}', '{NULL}', '{{nested}}',
    String.raw`{"unterminated}`]) {
    assert.throws(() => normalizePostgresTextArray(malformed), /PostgreSQL text array/);
  }
});

test('compares constrained and referenced columns strictly in order for array and text-array values', () => {
  const catalog = catalogFromSnapshot();
  const expectedFk = snapshot.tables['public.audit_logs'].foreignKeys.audit_logs_organization_id_organizations_id_fk;
  const actualConstraint = catalog.constraints.find((item) => item.constraint_type === 'f' && item.table_name === 'audit_logs');
  const actualForeignKey = catalog.foreignKeys.find((item) => item.table_name === 'audit_logs');
  actualConstraint.columns = '{organization_id}';
  actualConstraint.referenced_columns = '{id}';
  actualForeignKey.columns_from = ['organization_id'];
  actualForeignKey.columns_to = '{id}';
  assert.equal(assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), true);

  actualConstraint.columns = '{created_at,organization_id}';
  actualForeignKey.columns_from = ['created_at', 'organization_id'];
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), /constraint columns mismatch/);

  actualConstraint.columns = null;
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), /must be a JavaScript string array or a valid PostgreSQL array literal/);
  actualConstraint.columns = '{organization_id}';
  actualForeignKey.columns_from = '{wrong_column}';
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog), /constraint columns mismatch|foreign key definitions/);
});

test('keeps foreign-key-referenced indexes in the standalone index inventory', async () => {
  assert.equal(isIndexOwningConstraintType('f'), false);
  assert.equal(isIndexOwningConstraintType('p'), true);
  assert.equal(isIndexOwningConstraintType('u'), true);
  assert.equal(isIndexOwningConstraintType('x'), true);

  const statements = [];
  const referencedIndexes = [
    { table_name: 'expenses', index_name: 'expenses_id_org_idx' },
    { table_name: 'tenants', index_name: 'tenants_id_org_idx' },
  ];
  const catalog = await readPostMigrationCatalog({
    query: async (sql) => {
      statements.push(sql);
      return { rows: sql.includes('FROM pg_index x') ? referencedIndexes : [] };
    },
  });
  const indexQuery = statements.find((sql) => sql.includes('FROM pg_index x'));
  assert.match(indexQuery, /c\.conindid=x\.indexrelid AND c\.contype IN \('p','u','x'\)/);
  assert.doesNotMatch(indexQuery, /contype\s*=\s*'f'/);
  assert.deepEqual(catalog.indexes, referencedIndexes);
});

test('reads catalog queries sequentially on a single PostgreSQL client', async () => {
  let activeQueries = 0;
  let maximumActiveQueries = 0;
  let queryCount = 0;
  const statements = [];
  await readPostMigrationCatalog({
    query: async (sql) => {
      activeQueries += 1;
      maximumActiveQueries = Math.max(maximumActiveQueries, activeQueries);
      queryCount += 1;
      statements.push(sql);
      await new Promise((resolve) => setTimeout(resolve, 1));
      activeQueries -= 1;
      return { rows: [] };
    },
  });
  assert.equal(queryCount, 9);
  assert.equal(maximumActiveQueries, 1);
  const constraintQuery = statements.find((sql) => sql.includes('c.conname AS constraint_name'));
  assert.equal(constraintQuery.split('attname::text').length - 1, 2);
  assert.equal(constraintQuery.split(')::text[] AS').length - 1, 2);
});

test('canonicalizes qualified predicates, redundant parentheses, and context-safe enum casts', () => {
  const columns = { status: 'tenant_status', source: 'text' };
  const expected = '("tenants"."status" IN (\'ACTIVE\', \'NOTICE\'))';
  const actual = 'status = ANY (ARRAY[\'ACTIVE\'::tenant_status, \'NOTICE\'::tenant_status])';
  assert.equal(canonicalizeIndexPredicate(expected, 'tenants', columns),
    canonicalizeIndexPredicate(actual, 'tenants', columns));

  assert.equal(canonicalizeIndexPredicate('("invoices"."source" = \'NORMAL\')', 'invoices', { source: 'text' }),
    canonicalizeIndexPredicate("source = 'NORMAL'::text", 'invoices', { source: 'text' }));
  assert.equal(canonicalizeIndexPredicate('(a IS NOT NULL) AND ((b IS NULL))', 'example', {}),
    canonicalizeIndexPredicate('a IS NOT NULL AND b IS NULL', 'example', {}));
  assert.notEqual(canonicalizeIndexPredicate("status = 'ACTIVE'::other_status", 'tenants', columns),
    canonicalizeIndexPredicate("status = 'ACTIVE'::tenant_status", 'tenants', columns));
});

test('rejects genuine partial-index predicate differences', () => {
  const catalog = catalogFromSnapshot();
  const activeBed = catalog.indexes.find((index) => index.index_name === 'tenants_active_bed_idx');
  activeBed.predicate = 'status = ANY (ARRAY[\'ACTIVE\'::tenant_status])';
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog),
    /index predicate mismatch for public\.tenants\.tenants_active_bed_idx/);
});

test('rejects missing and unexpected index names explicitly', () => {
  const missing = catalogFromSnapshot();
  missing.indexes = missing.indexes.filter((index) => index.index_name !== 'expenses_id_org_idx');
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, missing), /public indexes/);

  const unexpected = catalogFromSnapshot();
  unexpected.indexes.push({ table_name: 'users', index_name: 'users_surprise_idx' });
  assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, unexpected), /public indexes/);
});

test('rejects missing and unexpected tables, columns, constraints, indexes, and foreign keys', () => {
  const changeCases = [
    (catalog) => catalog.tables.pop(),
    (catalog) => catalog.tables.push({ table_name: 'unexpected_table' }),
    (catalog) => catalog.columns.pop(),
    (catalog) => catalog.columns.push({ table_name: 'users', column_name: 'unexpected', data_type: 'text', not_null: false }),
    (catalog) => { catalog.columns[0].data_type = 'boolean'; },
    (catalog) => catalog.constraints.pop(),
    (catalog) => catalog.constraints.push({ table_name: 'users', constraint_name: 'unexpected_check', constraint_type: 'c' }),
    (catalog) => { catalog.constraints.find((item) => item.constraint_type === 'c').definition = 'CHECK (false)'; },
    (catalog) => { catalog.constraints.find((item) => item.constraint_type === 'u').columns = ['wrong_column']; },
    (catalog) => catalog.indexes.pop(),
    (catalog) => catalog.indexes.push({ table_name: 'users', index_name: 'unexpected_idx', is_unique: false, is_valid: true, is_ready: true, method: 'btree' }),
    (catalog) => { catalog.indexes[0].columns = ['wrong_column']; },
    (catalog) => { catalog.indexes[0].is_unique = !catalog.indexes[0].is_unique; },
    (catalog) => { catalog.indexes[0].method = 'hash'; },
    (catalog) => { catalog.indexes[0].is_valid = false; },
    (catalog) => { catalog.indexes[0].is_ready = false; },
    (catalog) => catalog.foreignKeys.pop(),
    (catalog) => catalog.foreignKeys[0].referenced_table = 'wrong_target',
  ];
  for (const change of changeCases) {
    const catalog = structuredClone(catalogFromSnapshot());
    change(catalog);
    assert.throws(() => assertPostMigrationCatalogMatchesSnapshot(snapshot, catalog));
  }
});

test('reports useful database diagnostics while redacting URLs and supplied secrets', () => {
  const error = Object.assign(new Error('duplicate key; password=hunter2; URL postgres://u:hunter2@127.0.0.1/db'), {
    code: '23505', severity: 'ERROR', schema: 'public', table: 'users', constraint: 'users_email_idx',
  });
  const diagnostic = safeMigrationDiagnostic(error, ['hunter2']);
  assert.match(diagnostic, /code=23505/);
  assert.match(diagnostic, /constraint=users_email_idx/);
  assert.match(diagnostic, /duplicate key/);
  assert.doesNotMatch(diagnostic, /hunter2|postgres:\/\//);
  const drizzleQueryError = Object.assign(new Error('Failed query: INSERT INTO users VALUES (secret); params: secret'), {
    cause: Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }),
  });
  const drizzleDiagnostic = safeMigrationDiagnostic(drizzleQueryError);
  assert.match(drizzleDiagnostic, /code=23505/);
  assert.match(drizzleDiagnostic, /duplicate key/);
  assert.doesNotMatch(drizzleDiagnostic, /INSERT INTO|params: secret/);
});
