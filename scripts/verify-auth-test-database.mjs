import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { getAuthTestDatabasePoolConfig, getLocalAuthTestDatabasePoolConfig } from '../src/db/authTestConnection.ts';
import {
  assertApprovedMigrationHistoryCount,
  assertPostMigrationIndexesMatchSnapshot,
  assertPostMigrationNonIndexCatalogMatchesSnapshot,
  assertStandardCohortImmutabilityTrigger,
  expectedSnapshotPublicIndexCount,
  readPostMigrationCatalog,
  resolveApprovedMigrationTarget,
} from './auth-test-migration-verification.mjs';

const EXPECTED_TARGET = Object.freeze({
  host: '127.0.0.1',
  port: 5432,
  database: 'pgmantra_auth_test',
  role: 'pgmantra_test_user',
});
const EXPECTED_COHORT_TARGET = Object.freeze({
  host: '127.0.0.1',
  port: 5432,
  database: 'pgmantra_cohort_test',
  role: 'pgmantra_test_user',
});
class IdentityMismatch extends Error {}

function checkAuthTestEnvironment(environment) {
  if (!['development', 'test'].includes(environment.NODE_ENV?.trim().toLowerCase() ?? '')) {
    throw new Error('NODE_ENV must be development or test.');
  }
  if (environment.PGDESK_AUTH_TEST_MODE !== 'true') throw new Error('PGDESK_AUTH_TEST_MODE=true is required.');
  if (environment.VITE_PGDESK_AUTH_TEST_MODE !== 'true') throw new Error('VITE_PGDESK_AUTH_TEST_MODE=true is required.');
  if (environment.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls') {
    throw new Error('PGDESK_AUTH_TEST_CONNECTION_MODE=local-no-tls is required.');
  }
  if (environment.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true') {
    throw new Error('PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL=true is required.');
  }
}

export function readExpectedMigrationEntries(projectRoot, target) {
  const journalPath = resolve(projectRoot, 'drizzle', 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
  const latestTag = '0030_organization_whatsapp_configs';
  if (!Array.isArray(journal.entries) || journal.entries.length !== 31 ||
      journal.entries[30]?.tag !== latestTag) {
    throw new Error(`Repository migration journal must end at ${latestTag} with 31 entries.`);
  }
  const allEntries = journal.entries.map((entry, index) => {
    if (entry.idx !== index || !entry.tag.startsWith(`${String(index).padStart(4, '0')}_`) ||
        !Number.isSafeInteger(Number(entry.when)) ||
        (index > 0 && Number(entry.when) <= Number(journal.entries[index - 1].when)) ||
        !/^\d{4}_[a-z0-9_]+$/.test(entry.tag)) {
      throw new Error(`Repository migration journal has an invalid entry at index ${index}.`);
    }
    const migrationPath = resolve(projectRoot, 'drizzle', `${entry.tag}.sql`);
    const hash = createHash('sha256').update(readFileSync(migrationPath)).digest('hex');
    return { tag: entry.tag, hash, when: Number(entry.when) };
  });
  if (!target) return allEntries;
  const approvedTarget = resolveApprovedMigrationTarget({ explicitTarget: target?.tag ?? target });
  return allEntries.slice(0, approvedTarget.entryCount);
}

function safeFailure(error) {
  const message = error instanceof Error ? error.message : '';
  if (/^(?:Connected PostgreSQL identity|Migration history|Repository migration journal|Explicit migration target|Unsupported migration target|Conflicting migration target|Invalid --target|Invalid PGDESK_|Invalid migrationTarget|Post-migration|NODE_ENV|PGDESK_AUTH_TEST_DISPOSABLE_DATABASE|PGDESK_AUTH_TEST_MODE|VITE_PGDESK_AUTH_TEST_MODE|PGDESK_AUTH_TEST_CONNECTION_MODE|PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL|PGDESK_AUTH_TEST_DATABASE_URL|Local authentication test mode|Local no-TLS mode|Connection configuration)/.test(message)) {
    return message;
  }
  const code = error && typeof error === 'object' && typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code)
    ? `; SQLSTATE=${error.code}` : '';
  return `database verification operation failed${code}`;
}

function emit(log, status, label, details = '') {
  log(`${status}: ${label}${details ? ` — ${details}` : ''}`);
}

function assertExpectedIdentity(identity, expectedTarget) {
  if (identity?.database !== expectedTarget.database || identity.role !== expectedTarget.role ||
      identity.server_address !== expectedTarget.host || Number(identity.port) !== expectedTarget.port) {
    throw new Error(`Connected PostgreSQL identity is not the exact approved ${expectedTarget.database} fixture.`);
  }
}

async function runReadOnlyVerification({
  environment = process.env,
  argv = [],
  migrationTarget,
  targetEnvVarName = 'PGDESK_AUTH_TEST_MIGRATION_TARGET',
  PoolType = Pool,
  projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  log = console.log,
}, expectedTarget, resolvePoolConfig) {
  let pool;
  let client;
  let transactionStarted = false;
  let failed = false;
  try {
    checkAuthTestEnvironment(environment);
    if (expectedTarget.database === EXPECTED_COHORT_TARGET.database &&
        environment.PGDESK_AUTH_TEST_DISPOSABLE_DATABASE !== EXPECTED_COHORT_TARGET.database) {
      throw new Error('PGDESK_AUTH_TEST_DISPOSABLE_DATABASE=pgmantra_cohort_test is required.');
    }
    const config = resolvePoolConfig(environment);
    if (config.host !== expectedTarget.host || config.port !== expectedTarget.port ||
        config.database !== expectedTarget.database || config.user !== expectedTarget.role || config.ssl !== false) {
      throw new Error('Connection configuration is not the exact approved local fixture.');
    }
    const approvedTarget = resolveApprovedMigrationTarget({
      argv,
      environment,
      envVarName: targetEnvVarName,
      explicitTarget: migrationTarget,
    });
    const entries = readExpectedMigrationEntries(projectRoot, approvedTarget);
    const snapshot = JSON.parse(
      readFileSync(resolve(projectRoot, 'drizzle', 'meta', approvedTarget.finalSnapshot), 'utf8')
    );
    emit(log, 'PASS', 'approved local connection configuration',
      `${expectedTarget.host}:${expectedTarget.port}/${expectedTarget.database} as ${expectedTarget.role} (target=${approvedTarget.tag})`);

    pool = new PoolType({ ...config, max: 1, connectionTimeoutMillis: 5000 });
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query('SET TRANSACTION READ ONLY');
    emit(log, 'PASS', 'read-only transaction established');

    const identity = await client.query(
      'SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS server_address, inet_server_port() AS port'
    );
    try {
      assertExpectedIdentity(identity.rows[0], expectedTarget);
      emit(log, 'PASS', 'connected PostgreSQL identity',
        `${identity.rows[0].server_address}:${identity.rows[0].port}/${identity.rows[0].database} as ${identity.rows[0].role}`);
    } catch (error) {
      failed = true;
      emit(log, 'FAIL', 'connected PostgreSQL identity', safeFailure(error));
      throw new IdentityMismatch();
    }

    try {
      const historyTable = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present");
      if (historyTable.rows[0]?.present !== true) throw new Error('Migration history table is missing.');
      const history = await client.query(
        'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id'
      );
      assertApprovedMigrationHistoryCount(entries, history.rows, approvedTarget.entryCount);
      emit(log, 'PASS', 'migration history', `${approvedTarget.entryCount} entries through ${approvedTarget.tag}; hashes and timestamps match journal`);
    } catch (error) {
      failed = true;
      emit(log, 'FAIL', 'migration history', safeFailure(error));
    }

    let catalog;
    try {
      catalog = await readPostMigrationCatalog(client);
    } catch (error) {
      failed = true;
      emit(log, 'FAIL', 'public index catalog', safeFailure(error));
      emit(log, 'FAIL', 'remaining schema snapshot', 'catalog inspection could not be completed');
    }

    if (catalog) {
      const expectedIndexes = expectedSnapshotPublicIndexCount(snapshot);
      const actualIndexes = catalog.indexes?.length ?? 0;
      try {
        assertPostMigrationIndexesMatchSnapshot(snapshot, catalog);
        emit(log, 'PASS', 'public indexes',
          `${expectedIndexes} expected and ${actualIndexes} actual; names, tables, uniqueness, methods, validity, columns, ordering, and predicates match`);
      } catch (error) {
        failed = true;
        emit(log, 'FAIL', 'public indexes', `${expectedIndexes} expected and ${actualIndexes} actual; ${safeFailure(error)}`);
      }

      try {
        assertPostMigrationNonIndexCatalogMatchesSnapshot(snapshot, catalog);
        if (snapshot.tables?.['public.organization_standard_cohorts']) {
          assertStandardCohortImmutabilityTrigger(catalog);
        }
        emit(log, 'PASS', 'remaining schema snapshot',
          'tables, columns, constraints, foreign keys, enums, views, policies, and sequences match');
      } catch (error) {
        failed = true;
        emit(log, 'FAIL', 'remaining schema snapshot', safeFailure(error));
      }
    }
  } catch (error) {
    if (!(error instanceof IdentityMismatch)) {
      failed = true;
      emit(log, 'FAIL', 'verification setup', safeFailure(error));
    }
  } finally {
    if (transactionStarted && client) {
      try {
        await client.query('ROLLBACK');
        emit(log, 'PASS', 'read-only transaction rolled back');
      } catch {
        failed = true;
        emit(log, 'FAIL', 'read-only transaction rollback');
      }
    }
    if (client) {
      try {
        client.release();
      } catch {
        failed = true;
        emit(log, 'FAIL', 'database client released');
      }
    }
    if (pool) {
      try {
        await pool.end();
        emit(log, 'PASS', 'database connection closed');
      } catch {
        failed = true;
        emit(log, 'FAIL', 'database connection closed');
      }
    }
  }
  emit(log, failed ? 'FAIL' : 'PASS', failed ? 'read-only database verification incomplete' : 'read-only database verification complete');
  return failed ? 1 : 0;
}

export function runReadOnlyAuthTestVerification(options = {}) {
  return runReadOnlyVerification(
    { ...options, targetEnvVarName: 'PGDESK_AUTH_TEST_MIGRATION_TARGET' },
    EXPECTED_TARGET,
    getLocalAuthTestDatabasePoolConfig
  );
}

export function runReadOnlyCohortTestVerification(options = {}) {
  return runReadOnlyVerification(
    { ...options, targetEnvVarName: 'PGDESK_COHORT_TEST_MIGRATION_TARGET' },
    EXPECTED_COHORT_TARGET,
    getAuthTestDatabasePoolConfig
  );
}

const isDirectExecution = process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  runReadOnlyAuthTestVerification({ argv: process.argv.slice(2) }).then((status) => {
    process.exitCode = status;
  }).catch(() => {
    console.error('FAIL: read-only database verification could not complete.');
    process.exitCode = 1;
  });
}
