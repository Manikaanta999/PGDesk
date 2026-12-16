import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client, Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  APPROVED_MIGRATION_TARGETS,
  assertApprovedDatabaseIdentity,
  assertApprovedMigrationHistoryCount,
  assertPostMigrationCatalogMatchesSnapshot,
  readPostMigrationCatalog,
  resolveApprovedMigrationTarget,
  safeMigrationDiagnostic,
} from './auth-test-migration-verification.mjs';

export const APPROVED_TARGET = Object.freeze({
  host: '127.0.0.1',
  port: 5432,
  database: 'pgmantra_auth_test',
  role: 'pgmantra_test_user',
});

export const APPROVED_PENDING_MIGRATIONS = Object.freeze([
  '0021_smooth_moonstone',
  '0022_skinny_shadow_king',
  '0023_notification_delivery_reservations',
  '0024_notification_reconciliation_audit',
  '0025_notification_capture_link_reconciliation',
  '0026_paytm_subscription_gateway',
  '0027_early_sphinx',
  '0028_razorpay_notification_wallet_provider',
  '0029_uploaded_files_delete_pending',
  '0030_organization_whatsapp_configs',
  '0031_historical_logbook_records',
]);

export const APPROVED_HISTORY_COUNT = 21;
export const APPROVED_POST_0025_HISTORY_COUNT = 26;
export const APPROVED_POST_0026_HISTORY_COUNT = 27;
export const APPROVED_POST_0027_HISTORY_COUNT = 28;
export const APPROVED_POST_0028_HISTORY_COUNT = 29;
export const APPROVED_POST_0029_HISTORY_COUNT = 30;
export const APPROVED_POST_0030_HISTORY_COUNT = 31;
export const APPROVED_JOURNAL_COUNTS = Object.freeze([32]);

const SENSITIVE_FALLBACK_ENVIRONMENTS = [
  'DATABASE_URL',
  'NODE_OPTIONS',
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGDATABASE',
  'PGPASSWORD',
  'PGSERVICE',
  'PGSERVICEFILE',
  'PGPASSFILE',
  'PGOPTIONS',
  'PGSSLMODE',
  'PGSSLROOTCERT',
  'PGSSLCERT',
  'PGSSLKEY',
];

function decodeUrlComponent(value, label) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(`${label} has invalid URL encoding.`);
  }
}

export function validateMigrationEnvironment(environment = process.env) {
  const rawUrl = environment.PGDESK_AUTH_TEST_DATABASE_URL;
  if (!rawUrl) {
    throw new Error('PGDESK_AUTH_TEST_DATABASE_URL is required; DATABASE_URL fallback is disabled.');
  }
  if (rawUrl !== rawUrl.trim() || rawUrl.includes('?') || rawUrl.includes('#')) {
    throw new Error('The dedicated test URL must be unambiguous and have no query or fragment.');
  }

  const rawParts = rawUrl.match(/^postgres(?:ql)?:\/\/([^/?#]+)\/([^/?#]+)$/i);
  if (!rawParts) throw new Error('The dedicated test URL must be an unambiguous PostgreSQL URL.');
  const authority = rawParts[1];
  const separator = authority.lastIndexOf('@');
  if (separator < 0 || authority.slice(separator + 1) !== '127.0.0.1:5432') {
    throw new Error('The migration target must use the exact authority 127.0.0.1:5432.');
  }
  if (rawParts[2] !== APPROVED_TARGET.database) {
    throw new Error('The migration target must use database pgmantra_auth_test.');
  }

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('The dedicated test URL is invalid.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('The dedicated test URL must use PostgreSQL.');
  }

  const credentials = authority.slice(0, separator);
  const credentialsSeparator = credentials.indexOf(':');
  if (credentialsSeparator <= 0) {
    throw new Error('The dedicated test URL must include the approved role and a password.');
  }
  const username = decodeUrlComponent(credentials.slice(0, credentialsSeparator), 'Role');
  const password = decodeUrlComponent(credentials.slice(credentialsSeparator + 1), 'Password');

  if (
    url.hostname !== APPROVED_TARGET.host ||
    url.port !== String(APPROVED_TARGET.port) ||
    url.pathname !== `/${APPROVED_TARGET.database}` ||
    decodeUrlComponent(url.username, 'Role') !== APPROVED_TARGET.role ||
    username !== APPROVED_TARGET.role ||
    !password
  ) {
    throw new Error(
      'The migration target must be exactly 127.0.0.1:5432/pgmantra_auth_test as pgmantra_test_user.'
    );
  }

  if (!['development', 'test'].includes(environment.NODE_ENV?.trim().toLowerCase())) {
    throw new Error('NODE_ENV must be development or test; production and unset environments are blocked.');
  }
  if (environment.PGDESK_AUTH_TEST_CONNECTION_MODE !== 'local-no-tls') {
    throw new Error('PGDESK_AUTH_TEST_CONNECTION_MODE=local-no-tls is required.');
  }
  if (environment.PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL !== 'true') {
    throw new Error('PGDESK_AUTH_TEST_ALLOW_INSECURE_LOCAL_SSL=true is required.');
  }
  if (environment.PGDESK_AUTH_TEST_MODE !== 'true') {
    throw new Error('PGDESK_AUTH_TEST_MODE=true is required.');
  }
  if (environment.VITE_PGDESK_AUTH_TEST_MODE !== 'true') {
    throw new Error('VITE_PGDESK_AUTH_TEST_MODE=true is required.');
  }

  return {
    ...APPROVED_TARGET,
    username,
    password,
  };
}

export function createIsolatedMigrationEnvironment(environment = process.env) {
  const childEnvironment = { ...environment };
  for (const name of Object.keys(childEnvironment)) {
    if (
      SENSITIVE_FALLBACK_ENVIRONMENTS.includes(name) ||
      name.startsWith('SQL_') ||
      name.startsWith('DOTENV_')
    ) {
      delete childEnvironment[name];
    }
  }
  return childEnvironment;
}

export function assertApprovedMigrationJournal(entries) {
  if (!Array.isArray(entries) || !APPROVED_JOURNAL_COUNTS.includes(entries.length)) {
    throw new Error(`Repository journal must contain exactly 32 entries through 0031_historical_logbook_records.`);
  }
  if (
    entries[0]?.tag !== '0000_baseline' ||
    entries[APPROVED_HISTORY_COUNT - 1]?.tag !== '0020_expense_ledger_integrity'
  ) {
    throw new Error('Repository journal does not have the approved prefix through 0020.');
  }
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const tagIndex = Number(entry?.tag?.slice(0, 4));
    if (!entry || !Number.isInteger(tagIndex) || tagIndex !== index) {
      throw new Error('Repository migration order is missing, duplicated, or out of sequence.');
    }
    if (!Number.isSafeInteger(Number(entry.when))) {
      throw new Error('Repository migration journal contains an invalid timestamp.');
    }
    if (index > 0 && Number(entry.when) <= Number(entries[index - 1].when)) {
      throw new Error('Repository migration timestamps are not strictly increasing.');
    }
  }
  const pending = entries.slice(APPROVED_HISTORY_COUNT).map((entry) => entry.tag);
  if (pending.length !== APPROVED_PENDING_MIGRATIONS.length || pending.some((tag, index) => tag !== APPROVED_PENDING_MIGRATIONS[index])) {
    throw new Error('Only the exact approved migrations 0021–0031 may appear after the 0020 prefix.');
  }
  return entries.slice(APPROVED_HISTORY_COUNT);
}

export function isReadOnlyPreflightClear(output, exitStatus, requireCommerceSentinel = false) {
  if (exitStatus !== 0 || /^(?:FAIL|UNKNOWN):/m.test(output)) return false;
  return !requireCommerceSentinel || output.includes('PREFLIGHT CLEAR.');
}

export function assertApprovedMigrationHistory(entries, actualRows, target) {
  assertApprovedMigrationJournal(entries);
  const approvedTarget = resolveApprovedMigrationTarget({ explicitTarget: target?.tag });
  const allowedAppliedCounts = approvedTarget.allowedPreMigrationCounts;
  if (Array.isArray(actualRows) && actualRows.length === approvedTarget.entryCount) {
    throw new Error(
      `All approved migrations through ${approvedTarget.tag} are already applied; this wrapper requires a non-empty approved migration range.`
    );
  }
  if (!Array.isArray(actualRows) || !allowedAppliedCounts.includes(actualRows.length)) {
    throw new Error(
      `Database migration history must be an approved clean prefix (${allowedAppliedCounts.join(', ')}) for target ${approvedTarget.tag}; partial, over-target, and complete histories are blocked.`
    );
  }
  for (let index = 0; index < actualRows.length; index += 1) {
    const expected = entries[index];
    const actual = actualRows[index];
    if (
      !actual ||
      String(actual.hash).toLowerCase() !== String(expected.hash).toLowerCase() ||
      Number(actual.created_at) !== Number(expected.when)
    ) {
      throw new Error(`Database migration history hash, timestamp, or order does not match the approved repository prefix at entry ${index}.`);
    }
  }
  return entries.slice(actualRows.length, approvedTarget.entryCount);
}

export function readExpectedMigrations(projectRoot, target) {
  const approvedTarget = resolveApprovedMigrationTarget({ explicitTarget: target?.tag ?? target });
  const journal = JSON.parse(
    readFileSync(resolve(projectRoot, 'drizzle', 'meta', '_journal.json'), 'utf8')
  );
  const fullPending = assertApprovedMigrationJournal(journal.entries);
  const entries = journal.entries.map((entry) => {
    if (!/^[0-9]{4}_[a-z0-9_]+$/.test(entry.tag)) {
      throw new Error('Repository migration journal has an invalid migration name.');
    }
    const migrationSql = readFileSync(resolve(projectRoot, 'drizzle', `${entry.tag}.sql`));
    return {
      tag: entry.tag,
      when: Number(entry.when),
      hash: createHash('sha256').update(migrationSql).digest('hex'),
    };
  });
  if (journal.entries.at(-1)?.tag !== '0031_historical_logbook_records') {
    throw new Error('Repository migration journal must end at 0031_historical_logbook_records.');
  }
  const targetEntries = entries.slice(0, approvedTarget.entryCount);
  if (targetEntries.length !== approvedTarget.entryCount || targetEntries.at(-1)?.tag !== approvedTarget.tag) {
    throw new Error(`Repository migration journal cannot satisfy target ${approvedTarget.tag}.`);
  }
  const pending = fullPending.slice(0, approvedTarget.pendingTags.length);
  return {
    entries,
    targetEntries,
    pending,
    target: approvedTarget,
    finalSnapshot: approvedTarget.finalSnapshot,
  };
}

export function stageTargetMigrationsDirectory(projectRoot, target, targetEntries) {
  const approvedTarget = resolveApprovedMigrationTarget({ explicitTarget: target?.tag ?? target });
  const repoDrizzleDir = resolve(projectRoot, 'drizzle');
  const repoJournalPath = resolve(repoDrizzleDir, 'meta', '_journal.json');
  const repoJournal = JSON.parse(readFileSync(repoJournalPath, 'utf8'));
  const stagedEntries = (repoJournal.entries ?? []).slice(0, approvedTarget.entryCount);
  if (
    stagedEntries.length !== approvedTarget.entryCount ||
    stagedEntries.at(-1)?.tag !== approvedTarget.tag ||
    stagedEntries.some((entry, index) => entry.tag !== targetEntries[index]?.tag)
  ) {
    throw new Error(`Cannot stage migration directory: journal entries do not match target ${approvedTarget.tag}.`);
  }

  const stagingRoot = mkdtempSync(resolve(os.tmpdir(), 'pgmantra-drizzle-stage-'));
  try {
    const stagedMetaDir = resolve(stagingRoot, 'meta');
    mkdirSync(stagedMetaDir, { recursive: true });
    writeFileSync(
      resolve(stagedMetaDir, '_journal.json'),
      JSON.stringify({ ...repoJournal, entries: stagedEntries }, null, 2)
    );
    for (const entry of stagedEntries) {
      const srcSql = resolve(repoDrizzleDir, `${entry.tag}.sql`);
      const dstSql = resolve(stagingRoot, `${entry.tag}.sql`);
      copyFileSync(srcSql, dstSql);
      const srcHash = createHash('sha256').update(readFileSync(srcSql)).digest('hex');
      const dstHash = createHash('sha256').update(readFileSync(dstSql)).digest('hex');
      if (srcHash !== dstHash) {
        throw new Error(`Staged SQL copy verification failed for ${entry.tag}.`);
      }
    }
    return stagingRoot;
  } catch (error) {
    rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

function sensitiveEnvironmentValues(target) {
  return [
    ...Object.entries(process.env)
      .filter(([name, value]) => value && /(?:URL|PASSWORD|SECRET|TOKEN|KEY)/i.test(name))
      .map(([, value]) => value),
    target.password,
  ];
}

async function verifyWithClient(client, migrations, expectedCount, schemaSnapshot, dependencies = {}) {
  let transactionStarted = false;
  try {
    await client.query('BEGIN READ ONLY');
    transactionStarted = true;
    const identity = await client.query(
      'SELECT current_database() AS database, current_user AS role, host(inet_server_addr()) AS server_address, inet_server_port() AS port'
    );
    assertApprovedDatabaseIdentity(identity.rows[0]);
    const historyTable = await client.query(
      "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present"
    );
    if (historyTable.rows[0]?.present !== true) {
      throw new Error('The migration history table is unavailable; verification failed.');
    }
    const history = await client.query(
      'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id'
    );
    const verificationEntries = migrations.targetEntries ?? migrations.entries;
    if (expectedCount === null) assertApprovedMigrationHistory(migrations.entries, history.rows, migrations.target);
    else assertApprovedMigrationHistoryCount(verificationEntries, history.rows, expectedCount);
    if (schemaSnapshot) {
      const catalog = await (dependencies.catalogReader ?? readPostMigrationCatalog)(client);
      (dependencies.schemaVerifier ?? assertPostMigrationCatalogMatchesSnapshot)(schemaSnapshot, catalog);
    }
  } finally {
    if (transactionStarted) await client.query('ROLLBACK');
  }
}

async function verifyConnectedFixtureAndHistory(target, migrations) {
  const client = new Client({
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.database,
    ssl: false,
    connectionTimeoutMillis: 5000,
  });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    await verifyWithClient(client, migrations, null);
  } catch (error) {
    if (error instanceof Error && /^(Connected PostgreSQL|The migration history|Migration history|Repository journal|Database migration history|All approved migrations|Explicit migration target|Unsupported migration target|Conflicting migration target)/.test(error.message)) {
      throw error;
    }
    throw new Error('Could not verify the approved PostgreSQL identity and exact migration history.');
  } finally {
    if (connected) await client.end();
  }
}

function runReadOnlyPreflight(projectRoot, scriptName, childEnvironment, targetTag) {
  const tsxCli = resolve(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const scriptPath = resolve(projectRoot, 'scripts', scriptName);
  const result = spawnSync(process.execPath, [tsxCli, scriptPath, `--target=${targetTag}`], {
    cwd: projectRoot,
    env: { ...childEnvironment, PGDESK_AUTH_TEST_MIGRATION_TARGET: targetTag },
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error || !isReadOnlyPreflightClear(output, result.status)) {
    throw new Error(`${scriptName} failed or reported an unknown check; migration execution is blocked.`);
  }
  if (scriptName === 'preflight-notification-commerce-test.ts' && !isReadOnlyPreflightClear(output, result.status, true)) {
    throw new Error('Notification-commerce preflight did not report PREFLIGHT CLEAR.');
  }
}

export async function executeProgrammaticMigrations(target, migrations, projectRoot, dependencies = {}) {
  const validatedTarget = validateMigrationEnvironment(dependencies.environment ?? process.env);
  if (
    target.host !== validatedTarget.host ||
    target.port !== validatedTarget.port ||
    target.database !== validatedTarget.database ||
    target.username !== validatedTarget.username ||
    target.password !== validatedTarget.password
  ) {
    throw new Error('Migration execution target does not match the validated local fixture configuration.');
  }
  const approvedTarget = resolveApprovedMigrationTarget({ explicitTarget: migrations?.target?.tag });
  const targetEntries = migrations?.targetEntries ?? migrations?.entries?.slice(0, approvedTarget.entryCount);
  if (!Array.isArray(targetEntries) || targetEntries.length !== approvedTarget.entryCount) {
    throw new Error(`Migration list does not match approved target ${approvedTarget.tag}.`);
  }
  const normalizedMigrations = {
    ...migrations,
    target: approvedTarget,
    targetEntries,
    finalSnapshot: approvedTarget.finalSnapshot,
  };
  const PoolType = dependencies.PoolType ?? Pool;
  const drizzleFactory = dependencies.drizzleFactory ?? drizzle;
  const migrateRunner = dependencies.migrateRunner ?? migrate;
  const catalogReader = dependencies.catalogReader ?? readPostMigrationCatalog;
  const schemaVerifier = dependencies.schemaVerifier ?? assertPostMigrationCatalogMatchesSnapshot;
  const stageMigrationsDir = dependencies.stageMigrationsDir ?? stageTargetMigrationsDirectory;
  const pool = new PoolType({
    host: target.host,
    port: target.port,
    user: target.username,
    password: target.password,
    database: target.database,
    ssl: false,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  let workflowError;
  let stage = 'pre-migration verification';
  try {
    let client = await pool.connect();
    try {
      await verifyWithClient(client, normalizedMigrations, null);
    } finally {
      client.release();
    }

    stage = 'migration execution';
    let stagedFolderToClean = null;
    try {
      const migrationsFolder =
        approvedTarget.entryCount < normalizedMigrations.entries.length
          ? (stagedFolderToClean = stageMigrationsDir(projectRoot, approvedTarget, targetEntries))
          : resolve(projectRoot, 'drizzle');
      await migrateRunner(drizzleFactory(pool), {
        migrationsFolder,
      });
    } catch (error) {
      const diagnostic = safeMigrationDiagnostic(error, sensitiveEnvironmentValues(target));
      const failure = new Error(`Programmatic migration failed; ${diagnostic}. No automatic retry was attempted.`);
      failure.name = 'MigrationExecutionError';
      workflowError = failure;
    } finally {
      if (stagedFolderToClean) {
        rmSync(stagedFolderToClean, { recursive: true, force: true });
      }
    }

    if (!workflowError) {
      stage = 'post-migration verification';
      client = await pool.connect();
      try {
        const snapshot = JSON.parse(
          readFileSync(resolve(projectRoot, 'drizzle', 'meta', approvedTarget.finalSnapshot), 'utf8')
        );
        await verifyWithClient(client, normalizedMigrations, approvedTarget.entryCount, snapshot, { catalogReader, schemaVerifier });
      } finally {
        client.release();
      }
    }
  } catch (error) {
    const knownSafe = error instanceof Error && /^(Connected PostgreSQL|The migration history|Migration history|Repository journal|Post-migration schema|Post-migration column|Post-migration index|Database migration history|All approved migrations|Explicit migration target|Unsupported migration target|Conflicting migration target)/.test(error.message);
    if (stage === 'post-migration verification') {
      workflowError = new Error(
        `Post-migration verification failed; the batch may have committed. Do not retry until read-only inspection confirms the actual state. ${knownSafe ? error.message : safeMigrationDiagnostic(error, sensitiveEnvironmentValues(target))}.`
      );
      workflowError.name = 'MigrationOutcomeUnverifiedError';
    } else {
      workflowError = knownSafe
        ? error
        : new Error(`Migration verification failed; ${safeMigrationDiagnostic(error, sensitiveEnvironmentValues(target))}.`);
    }
  } finally {
    try {
      await pool.end();
    } catch {
      workflowError = new Error(workflowError
        ? `${workflowError.message} Migration connection pool cleanup also failed.`
        : 'Migration connection pool did not close cleanly; final state is unverified.');
    }
  }
  if (workflowError) throw workflowError;
  (dependencies.log ?? console.log)(`PASS: approved migration range through ${approvedTarget.tag}; identity, all ${approvedTarget.entryCount} journal records, and public schema match ${approvedTarget.finalSnapshot}.`);
  return 0;
}

export async function runApprovedMigrationWrapper(environment = process.env, argv = process.argv.slice(2)) {
  if (process.versions.bun) {
    throw new Error('Run this entrypoint directly with Node; Bun is not supported.');
  }
  const approvedTarget = resolveApprovedMigrationTarget({
    argv,
    environment,
    envVarName: 'PGDESK_AUTH_TEST_MIGRATION_TARGET',
  });
  const target = validateMigrationEnvironment(environment);
  const childEnvironment = createIsolatedMigrationEnvironment(environment);
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const migrations = readExpectedMigrations(projectRoot, approvedTarget);

  await verifyConnectedFixtureAndHistory(target, migrations);
  runReadOnlyPreflight(projectRoot, 'preflight-auth-test.ts', childEnvironment, approvedTarget.tag);
  runReadOnlyPreflight(projectRoot, 'preflight-notification-commerce-test.ts', childEnvironment, approvedTarget.tag);
  await verifyConnectedFixtureAndHistory(target, migrations);

  return executeProgrammaticMigrations(target, migrations, projectRoot, { environment });
}

const isDirectExecution = process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  runApprovedMigrationWrapper()
    .then((status) => {
      process.exitCode = status;
    })
    .catch((error) => {
      const message = error instanceof Error ? error.message : 'Unexpected wrapper error.';
      const label = error?.name === 'MigrationExecutionError'
        ? 'MIGRATION FAILED'
        : error?.name === 'MigrationOutcomeUnverifiedError'
          ? 'MIGRATION OUTCOME UNVERIFIED'
          : 'MIGRATION BLOCKED';
      console.error(`${label}: ${message}`);
      process.exitCode = 1;
    });
}
