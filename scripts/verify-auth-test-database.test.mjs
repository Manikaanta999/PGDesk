import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  normalizePostgresIdentifier,
  expectedSnapshotPublicIndexCount,
} from './auth-test-migration-verification.mjs';
import {
  readExpectedMigrationEntries,
  runReadOnlyAuthTestVerification,
  runReadOnlyCohortTestVerification,
} from './verify-auth-test-database.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const snapshot0028 = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/0028_snapshot.json'), 'utf8'));
const snapshot0029 = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/0029_snapshot.json'), 'utf8'));
const snapshot0030 = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/0030_snapshot.json'), 'utf8'));
const snapshot0031 = JSON.parse(readFileSync(path.join(projectRoot, 'drizzle/meta/0031_snapshot.json'), 'utf8'));
const entries = readExpectedMigrationEntries(projectRoot);
const validEnvironment = {
  NODE_ENV: 'test',
  PGDESK_AUTH_TEST_MODE: 'true',
  VITE_PGDESK_AUTH_TEST_MODE: 'true',
  PGDESK_AUTH_TEST_CONNECTION_MODE: 'local-no-tls',
  PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL: 'true',
  PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://pgmantra_test_user:offline-test-password@127.0.0.1:5432/pgmantra_auth_test',
};
const exactIdentity = {
  database: 'pgmantra_auth_test', role: 'pgmantra_test_user', server_address: '127.0.0.1', port: 5432,
};
const cohortEnvironment = {
  ...validEnvironment,
  PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: 'pgmantra_cohort_test',
  PGDESK_AUTH_TEST_DATABASE_URL: 'postgresql://pgmantra_test_user:offline-test-password@127.0.0.1:5432/pgmantra_cohort_test',
};
const cohortIdentity = {
  database: 'pgmantra_cohort_test', role: 'pgmantra_test_user', server_address: '127.0.0.1', port: 5432,
};

function snapshotCatalog(source = snapshot0031) {
  const catalog = { tables: [], columns: [], indexes: [], constraints: [], foreignKeys: [], enums: [], views: [], policies: [], sequences: [], triggers: [] };
  for (const [qualifiedName, table] of Object.entries(source.tables)) {
    const tableName = qualifiedName.slice('public.'.length);
    catalog.tables.push({ table_name: tableName });
    for (const [columnName, column] of Object.entries(table.columns)) {
      const type = ({ serial: 'integer', bigserial: 'bigint', timestamp: 'timestamp without time zone',
        timestamptz: 'timestamp with time zone', time: 'time without time zone', timetz: 'time with time zone' })[column.type] ?? column.type;
      catalog.columns.push({ table_name: tableName, column_name: columnName, data_type: type, not_null: Boolean(column.notNull) });
      if (column.type === 'serial' || column.type === 'bigserial') {
        const sequenceName = `${tableName}_${columnName}_seq`;
        catalog.sequences.push({ sequence_name: sequenceName.length > 63 ? sequenceName.slice(0, 63) : sequenceName });
      }
    }
    for (const index of Object.values(table.indexes ?? {})) {
      catalog.indexes.push({ table_name: tableName, index_name: index.name, is_unique: Boolean(index.isUnique),
        is_valid: true, is_ready: true, method: index.method,
        columns: index.columns.map((column) => column.expression), predicate: index.where ?? null });
    }
    for (const fk of Object.values(table.foreignKeys ?? {})) {
      const name = normalizePostgresIdentifier(fk.name);
      catalog.constraints.push({ table_schema: 'public', table_name: tableName, constraint_name: name,
        constraint_type: 'f', columns: fk.columnsFrom, referenced_schema: 'public', referenced_table: fk.tableTo,
        referenced_columns: fk.columnsTo, on_delete: fk.onDelete, on_update: fk.onUpdate,
        is_deferrable: false, initially_deferred: false, is_validated: true });
      catalog.foreignKeys.push({ table_schema: 'public', table_name: tableName, constraint_name: name,
        referenced_schema: 'public', referenced_table: fk.tableTo, columns_from: fk.columnsFrom,
        columns_to: fk.columnsTo, on_delete: fk.onDelete, on_update: fk.onUpdate,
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
    for (const policy of Object.values(table.policies ?? {})) catalog.policies.push({ table_name: tableName, policy_name: policy.name });
  }
  for (const [qualifiedName, item] of Object.entries(source.enums ?? {})) {
    for (const label of item.values) catalog.enums.push({ enum_name: qualifiedName.slice('public.'.length), enum_label: label });
  }
  for (const qualifiedName of Object.keys(source.views ?? {})) catalog.views.push({ view_name: qualifiedName.slice('public.'.length) });
  if (source.tables['public.organization_standard_cohorts']) catalog.triggers.push({
    table_schema: 'public', table_name: 'organization_standard_cohorts',
    trigger_name: 'organization_standard_cohorts_immutable_trigger',
    function_name: 'prevent_standard_cohort_assignment_mutation', enabled: 'O',
    is_before: true, on_update: true, on_delete: true,
    function_definition: "CREATE OR REPLACE FUNCTION public.prevent_standard_cohort_assignment_mutation() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Standard customer cohort assignments are immutable'; END; $$ LANGUAGE plpgsql",
  });
  return catalog;
}

function fakePoolFactory({
  identity = exactIdentity,
  alterCatalog,
  failQuery,
  sourceSnapshot = snapshot0031,
  historyCount = entries.length,
} = {}) {
  const state = { queries: [], released: false, ended: false, poolConfig: undefined };
  const catalog = snapshotCatalog(sourceSnapshot);
  alterCatalog?.(catalog);
  class FakePool {
    constructor(config) { state.poolConfig = config; }
    async connect() {
      return {
        async query(sql) {
          state.queries.push(sql);
          if (failQuery && failQuery(sql)) throw Object.assign(new Error('offline simulated failure'), { code: 'XX000' });
          if (sql === 'SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS server_address, inet_server_port() AS port') {
            return { rows: [identity] };
          }
          if (sql.includes("to_regclass('drizzle.__drizzle_migrations')")) return { rows: [{ present: true }] };
          if (sql.includes('SELECT hash, created_at FROM drizzle.__drizzle_migrations')) {
            return { rows: entries.slice(0, historyCount).map((entry) => ({ hash: entry.hash, created_at: entry.when })) };
          }
          if (sql.includes('FROM pg_index x')) return { rows: catalog.indexes };
          if (sql.includes('format_type(a.atttypid')) return { rows: catalog.columns };
          if (sql.includes('c.relkind IN (\'r\',\'p\')')) return { rows: catalog.tables };
          if (sql.includes("c.contype='f'")) return { rows: catalog.foreignKeys };
          if (sql.includes('FROM pg_constraint c')) return { rows: catalog.constraints };
          if (sql.includes('FROM pg_type t')) return { rows: catalog.enums };
          if (sql.includes("c.relkind IN ('v','m')")) return { rows: catalog.views };
          if (sql.includes('FROM pg_policy p')) return { rows: catalog.policies };
          if (sql.includes("c.relkind='S'")) return { rows: catalog.sequences };
          if (sql.includes('FROM pg_trigger AS trg')) return { rows: catalog.triggers };
          return { rows: [] };
        },
        release() { state.released = true; },
      };
    }
    async end() { state.ended = true; }
  }
  return { FakePool, state };
}

async function runFake(
  options = {},
  verifier = runReadOnlyAuthTestVerification,
  environment = validEnvironment
) {
  const { FakePool, state } = fakePoolFactory(options);
  const output = [];
  const status = await verifier({
    environment,
    argv: options.argv ?? [],
    migrationTarget:
      options.migrationTarget !== undefined
        ? options.migrationTarget
        : options.omitDefaultTarget
          ? undefined
          : '0031_historical_logbook_records',
    PoolType: FakePool,
    projectRoot,
    log: (line) => output.push(line),
  });
  return { status, output: output.join('\n'), state };
}

test('verifies all expected indexes and the 0031 snapshot in a read-only transaction without migration execution', async () => {
  assert.equal(expectedSnapshotPublicIndexCount(snapshot0031), 176);
  const { status, output, state } = await runFake();
  assert.equal(status, 0);
  assert.match(output, /PASS: public indexes — 176 expected and 176 actual/);
  assert.match(output, /PASS: migration history — 32 entries through 0031_historical_logbook_records/);
  assert.deepEqual(state.queries.slice(0, 2), ['BEGIN', 'SET TRANSACTION READ ONLY']);
  assert.ok(state.queries.includes('ROLLBACK'));
  assert.equal(state.released, true);
  assert.equal(state.ended, true);
  assert.deepEqual(state.poolConfig, {
    host: '127.0.0.1', port: 5432, user: 'pgmantra_test_user',
    password: 'offline-test-password', database: 'pgmantra_auth_test', ssl: false,
    max: 1, connectionTimeoutMillis: 5000,
  });
  assert.doesNotMatch(output, /offline-test-password|postgresql:\/\//);
  const source = readFileSync(new URL('./verify-auth-test-database.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /migrate-auth-test\.mjs|drizzle-orm\/node-postgres\/migrator|\bmigrate\s*\(/);
});

test('verifies the 0029 target cleanly with 30 entries and 171 indexes against 0029_snapshot.json', async () => {
  assert.equal(expectedSnapshotPublicIndexCount(snapshot0029), 171);
  const { status, output, state } = await runFake({
    migrationTarget: '0029_uploaded_files_delete_pending',
    sourceSnapshot: snapshot0029,
    historyCount: 30,
  });
  assert.equal(status, 0, output);
  assert.match(output, /PASS: public indexes — 171 expected and 171 actual/);
  assert.match(output, /PASS: migration history — 30 entries through 0029_uploaded_files_delete_pending/);
  assert.equal(state.ended, true);
});

test('verifies the 0028 target cleanly with 29 entries and 170 indexes against 0028_snapshot.json', async () => {
  assert.equal(expectedSnapshotPublicIndexCount(snapshot0028), 170);
  const { status, output, state } = await runFake({
    migrationTarget: '0028_razorpay_notification_wallet_provider',
    sourceSnapshot: snapshot0028,
    historyCount: 29,
  });
  assert.equal(status, 0, output);
  assert.match(output, /PASS: public indexes — 170 expected and 170 actual/);
  assert.match(output, /PASS: migration history — 29 entries through 0028_razorpay_notification_wallet_provider/);
  assert.equal(state.ended, true);
});

test('requires an explicit migration target before Pool creation and isolates auth-test env from cohort-test env', async () => {
  const missingAuth = await runFake({ omitDefaultTarget: true });
  assert.equal(missingAuth.status, 1);
  assert.match(missingAuth.output, /Explicit migration target is required/);
  assert.equal(missingAuth.state.poolConfig, undefined);

  const unsupportedAuth = await runFake({ migrationTarget: '0031_future' });
  assert.equal(unsupportedAuth.status, 1);
  assert.match(unsupportedAuth.output, /Unsupported migration target/);
  assert.equal(unsupportedAuth.state.poolConfig, undefined);

  const leakedEnvToCohort = await runFake(
    { omitDefaultTarget: true, identity: cohortIdentity },
    runReadOnlyCohortTestVerification,
    { ...cohortEnvironment, PGDESK_AUTH_TEST_MIGRATION_TARGET: '0029_uploaded_files_delete_pending' }
  );
  assert.equal(leakedEnvToCohort.status, 1);
  assert.match(leakedEnvToCohort.output, /Explicit migration target is required.*PGDESK_COHORT_TEST_MIGRATION_TARGET/);
  assert.equal(leakedEnvToCohort.state.poolConfig, undefined);

  const cohortExplicit0028 = await runFake(
    { omitDefaultTarget: true, identity: cohortIdentity, sourceSnapshot: snapshot0028, historyCount: 29 },
    runReadOnlyCohortTestVerification,
    { ...cohortEnvironment, PGDESK_COHORT_TEST_MIGRATION_TARGET: '0028_razorpay_notification_wallet_provider' }
  );
  assert.equal(cohortExplicit0028.status, 0, cohortExplicit0028.output);
  assert.match(cohortExplicit0028.output, /PASS: migration history — 29 entries through 0028_razorpay_notification_wallet_provider/);
  assert.match(cohortExplicit0028.output, /PASS: public indexes — 170 expected and 170 actual/);
});

test('verifies the explicitly opted-in cohort fixture through 0031 read-only', async () => {
  const { status, output, state } = await runFake(
    { identity: cohortIdentity },
    runReadOnlyCohortTestVerification,
    cohortEnvironment
  );
  assert.equal(status, 0, output);
  assert.match(output, /PASS: approved local connection configuration — 127\.0\.0\.1:5432\/pgmantra_cohort_test as pgmantra_test_user/);
  assert.match(output, /PASS: connected PostgreSQL identity — 127\.0\.0\.1:5432\/pgmantra_cohort_test as pgmantra_test_user/);
  assert.match(output, /PASS: migration history — 32 entries through 0031_historical_logbook_records/);
  assert.match(output, /PASS: public indexes — 176 expected and 176 actual/);
  assert.match(output, /PASS: remaining schema snapshot/);
  assert.deepEqual(state.queries.slice(0, 2), ['BEGIN', 'SET TRANSACTION READ ONLY']);
  assert.ok(state.queries.includes('ROLLBACK'));
  assert.deepEqual(state.poolConfig, {
    host: '127.0.0.1', port: 5432, user: 'pgmantra_test_user',
    password: 'offline-test-password', database: 'pgmantra_cohort_test', ssl: false,
    max: 1, connectionTimeoutMillis: 5000,
  });
  assert.equal(state.released, true);
  assert.equal(state.ended, true);
  const verifierSource = readFileSync(new URL('./verify-cohort-test-database.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(verifierSource, /migrate-auth-test\.mjs|drizzle-orm\/node-postgres\/migrator|\bmigrate\s*\(/);
  assert.doesNotMatch(output, /offline-test-password|postgresql:\/\//);
});

test('cohort verifier requires exact fixture opt-in and connected identity', async () => {
  const noOptIn = await runFake(
    {}, runReadOnlyCohortTestVerification,
    { ...cohortEnvironment, PGDESK_AUTH_TEST_DISPOSABLE_DATABASE: undefined }
  );
  assert.equal(noOptIn.status, 1);
  assert.match(noOptIn.output, /PGDESK_AUTH_TEST_DISPOSABLE_DATABASE=pgmantra_cohort_test is required/);
  assert.equal(noOptIn.state.poolConfig, undefined);

  const wrongIdentity = await runFake(
    { identity: { ...cohortIdentity, database: 'pgmantra_auth_test' } },
    runReadOnlyCohortTestVerification,
    cohortEnvironment
  );
  assert.equal(wrongIdentity.status, 1);
  assert.match(wrongIdentity.output, /FAIL: connected PostgreSQL identity/);
  assert.ok(wrongIdentity.state.queries.includes('ROLLBACK'));
  assert.equal(wrongIdentity.state.queries.some((sql) => sql.includes('drizzle.__drizzle_migrations')), false);
  assert.equal(wrongIdentity.state.ended, true);
});

test('rejects a missing, disabled, or incorrectly defined cohort immutability trigger', async () => {
  for (const alter of [
    (catalog) => { catalog.triggers = []; },
    (catalog) => { catalog.triggers[0].enabled = 'D'; },
    (catalog) => { catalog.triggers[0].on_delete = false; },
    (catalog) => { catalog.triggers[0].function_definition = 'BEGIN RETURN NEW; END'; },
  ]) {
    const { status, output } = await runFake({ alterCatalog: alter });
    assert.equal(status, 1, output);
    assert.match(output, /cohort assignment immutability trigger/);
  }
});

test('rejects a wrong connected database identity and still rolls back and closes', async () => {
  const { status, output, state } = await runFake({ identity: { ...exactIdentity, database: 'other_test' } });
  assert.equal(status, 1);
  assert.match(output, /FAIL: connected PostgreSQL identity/);
  assert.ok(state.queries.includes('ROLLBACK'));
  assert.equal(state.released, true);
  assert.equal(state.ended, true);
  assert.equal(state.queries.some((sql) => sql.includes('drizzle.__drizzle_migrations')), false);
});

test('reports exact missing and mismatched indexes and cleans up after schema failure', async () => {
  const missing = await runFake({ alterCatalog: (catalog) => {
    catalog.indexes = catalog.indexes.filter((index) => index.index_name !== 'expenses_id_org_idx');
  } });
  assert.equal(missing.status, 1);
  assert.match(missing.output, /missing=\["expenses\.expenses_id_org_idx"\]/);
  assert.equal(missing.state.released, true);
  assert.equal(missing.state.ended, true);

  const mismatch = await runFake({ alterCatalog: (catalog) => {
    catalog.indexes.find((index) => index.index_name === 'tenants_active_bed_idx').predicate = "status = 'ACTIVE'";
  } });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.output, /index predicate mismatch for public\.tenants\.tenants_active_bed_idx/);
  assert.equal(mismatch.state.released, true);
  assert.equal(mismatch.state.ended, true);
});

test('rolls back and closes the connection when a read-only catalog query fails', async () => {
  const failed = await runFake({ failQuery: (sql) => sql.includes('FROM pg_index x') });
  assert.equal(failed.status, 1);
  assert.match(failed.output, /FAIL: public index catalog/);
  assert.ok(failed.state.queries.includes('ROLLBACK'));
  assert.equal(failed.state.released, true);
  assert.equal(failed.state.ended, true);
});

test('rejects missing safety flags before constructing a connection pool', async () => {
  const { FakePool, state } = fakePoolFactory();
  const output = [];
  const status = await runReadOnlyAuthTestVerification({
    environment: { ...validEnvironment, VITE_PGDESK_AUTH_TEST_MODE: undefined },
    PoolType: FakePool,
    projectRoot,
    log: (line) => output.push(line),
  });
  assert.equal(status, 1);
  assert.match(output.join('\n'), /VITE_PGDESK_AUTH_TEST_MODE=true is required/);
  assert.equal(state.poolConfig, undefined);
});

test('requires the dedicated fixture URL and never falls back to DATABASE_URL', async () => {
  const { FakePool, state } = fakePoolFactory();
  const output = [];
  const environment = { ...validEnvironment, PGDESK_AUTH_TEST_DATABASE_URL: undefined,
    DATABASE_URL: 'postgresql://other:secret@remote.invalid/production' };
  const status = await runReadOnlyAuthTestVerification({
    environment,
    PoolType: FakePool,
    projectRoot,
    log: (line) => output.push(line),
  });
  assert.equal(status, 1);
  assert.match(output.join('\n'), /PGDESK_AUTH_TEST_DATABASE_URL is required/);
  assert.doesNotMatch(output.join('\n'), /remote\.invalid|secret|postgresql:\/\//);
  assert.equal(state.poolConfig, undefined);
});
