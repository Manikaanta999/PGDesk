import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { Client, type QueryResultRow } from 'pg';
import {
  getAuthTestDatabaseTlsOptions,
  parseAuthTestDatabaseUrl,
  type AuthTestDatabaseTarget,
  type AuthTestDatabaseTlsOptions,
} from '../src/db/authTestDatabase.ts';
import { isLocalAuthTestMode } from '../src/lib/authTestMode.ts';
import { fileURLToPath } from 'node:url';
import {
  areAuthTestDdlPrerequisitesReady,
  AUTH_TEST_DDL_REFERENCED_TABLES,
  AUTH_TEST_DDL_TABLE_OWNERS,
  AUTH_TEST_REQUIRED_RUNTIME_TABLES,
  evaluateAuthTestDdlPrerequisites,
  hasRequiredAuthTestTableAccess,
  isExactAuthTestDatabaseIdentity,
} from './auth-test-migration-prerequisites.ts';
import { resolveApprovedMigrationTarget } from './auth-test-migration-verification.mjs';

const expectedDatabase = 'pgmantra_auth_test';
const expectedUser = 'pgmantra_test_user';
const expectedHost = '127.0.0.1';
const expectedPort = 5432;

interface DatabaseIdentityRow extends QueryResultRow {
  current_database: string;
  current_user: string;
  server_address: string | null;
  inet_server_port: number | null;
}

interface TableAccessRow extends QueryResultRow {
  table_name: string;
  table_exists: boolean;
  can_select: boolean;
  can_insert: boolean;
  can_update: boolean;
  can_delete: boolean;
}

interface MigrationHistoryRow extends QueryResultRow {
  id: number;
  hash: string;
  created_at: number | string;
}

interface MigrationJournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface MigrationJournal {
  entries: MigrationJournalEntry[];
}

type ConnectionErrorCategory =
  | 'connection refused'
  | 'authentication failure'
  | 'database not found'
  | 'TLS/SSL configuration mismatch'
  | 'connection failure';

function isLoopbackHost(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === 'localhost' || normalized === 'localhost.') return true;

  const ipVersion = isIP(normalized);
  if (ipVersion === 4) return normalized.startsWith('127.');
  if (ipVersion === 6 && (normalized === '::1' || normalized === '0:0:0:0:0:0:0:1')) {
    return true;
  }

  return false;
}

function report(label: string, passed: boolean, detail = ''): void {
  console.log(`${passed ? 'PASS' : 'FAIL'}: ${label}${detail ? `; ${detail}` : ''}`);
  if (!passed) process.exitCode = 1;
}

function reportUnknown(label: string, detail: string): void {
  console.log(`UNKNOWN: ${label}; ${detail}`);
  process.exitCode = 1;
}

function getErrorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (typeof candidate.code === 'string') codes.push(candidate.code);
    current = candidate.cause;
  }
  return codes;
}

function getConnectionErrorCategory(codes: string[]): ConnectionErrorCategory {
  const combinedCodes = codes.join(' ').toUpperCase();
  if (/ERR_(TLS|SSL|OSSL)_|CERT_|SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_VERIFY/.test(combinedCodes)) {
    return 'TLS/SSL configuration mismatch';
  }
  if (combinedCodes.includes('ECONNREFUSED')) return 'connection refused';
  if (combinedCodes.includes('3D000')) return 'database not found';
  if (codes.some((code) => code.toUpperCase().startsWith('28'))) {
    return 'authentication failure';
  }
  return 'connection failure';
}

function reportDatabaseError(
  category: ConnectionErrorCategory | 'query failure',
  error: unknown
): void {
  const postgresCode = getErrorCodes(error).find((code) => /^[0-9A-Z]{5}$/.test(code));
  console.log(
    `FAIL: database ${category}; postgres_code=${postgresCode ?? 'unavailable'}`
  );
  process.exitCode = 1;
}

function getExpectedMigrations(): Array<{ tag: string; when: number; hash: string }> {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const migrationDirectory = path.join(projectRoot, 'drizzle');
  const journal = JSON.parse(
    readFileSync(path.join(migrationDirectory, 'meta', '_journal.json'), 'utf8')
  ) as MigrationJournal;

  return journal.entries.map((entry) => {
    const sql = readFileSync(path.join(migrationDirectory, `${entry.tag}.sql`));
    return {
      tag: entry.tag,
      when: entry.when,
      hash: createHash('sha256').update(sql).digest('hex'),
    };
  });
}

function getListenerAddresses(port: number): string[] | null {
  if (process.platform !== 'win32') return null;

  const command =
    `$ErrorActionPreference = 'Stop'; ` +
    `@(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue ` +
    '| Select-Object -ExpandProperty LocalAddress | Sort-Object -Unique) -join \',\'';
  try {
    const output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true }
    );
    return output
      .split(/\r?\n/)
      .flatMap((line) => line.split(','))
      .map((address) => address.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

function reportListenerStatus(): void {
  const rawPort = process.env.PORT ?? '3000';
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
    reportUnknown('localhost-only listener status', 'PORT is invalid');
    return;
  }

  const addresses = getListenerAddresses(port);
  if (addresses === null) {
    reportUnknown('localhost-only listener status', 'Windows listener inspection was unavailable');
  } else if (addresses.length === 0) {
    console.log(`NOT RUNNING: no listener on port ${port}; local test mode binds to 127.0.0.1`);
  } else {
    const loopbackOnly = addresses.every(isLoopbackHost);
    report(
      'active application listener is loopback-only',
      loopbackOnly,
      `port=${port}; addresses=${addresses.join(',')}`
    );
  }
}

function reportProviderStatus(): void {
  if (!isLocalAuthTestMode()) {
    report('local auth test mode is active for provider suppression', false);
    return;
  }
  console.log('PASS: Resend and email webhook delivery are disabled by local auth test mode');
  console.log('PASS: WhatsApp Cloud API delivery is disabled by local auth test mode');
  report(
    'browser email and WhatsApp links are disabled',
    process.env.VITE_PGDESK_AUTH_TEST_MODE === 'true'
  );
  console.log('INFO: no server-side SMS or Razorpay delivery adapter is configured');
}

function isHistoryPrefix(
  expected: Array<{ tag: string; when: number; hash: string }>,
  actual: MigrationHistoryRow[]
): boolean {
  if (actual.length > expected.length) return false;
  return actual.every((row, index) => {
    const migration = expected[index];
    return (
      migration !== undefined &&
      row.hash.toLowerCase() === migration.hash.toLowerCase() &&
      Number(row.created_at) === migration.when
    );
  });
}

async function checkTableAccess(client: Client): Promise<void> {
  const result = await client.query<TableAccessRow>(
    `SELECT
       required.table_name,
       to_regclass(format('public.%I', required.table_name)) IS NOT NULL AS table_exists,
       COALESCE(has_table_privilege(current_user, to_regclass(format('public.%I', required.table_name)), 'SELECT'), false) AS can_select,
       COALESCE(has_table_privilege(current_user, to_regclass(format('public.%I', required.table_name)), 'INSERT'), false) AS can_insert,
       COALESCE(has_table_privilege(current_user, to_regclass(format('public.%I', required.table_name)), 'UPDATE'), false) AS can_update,
       COALESCE(has_table_privilege(current_user, to_regclass(format('public.%I', required.table_name)), 'DELETE'), false) AS can_delete
     FROM unnest($1::text[]) AS required(table_name)
     ORDER BY required.table_name`,
    [AUTH_TEST_REQUIRED_RUNTIME_TABLES]
  );

  let allRequiredTablesReady = true;
  for (const row of result.rows) {
    const ready = hasRequiredAuthTestTableAccess(row);
    if (!ready) allRequiredTablesReady = false;
    console.log(
      `${ready ? 'PASS' : 'FAIL'}: public.${row.table_name}; exists=${row.table_exists}; ` +
        `SELECT=${row.can_select}; INSERT=${row.can_insert}; UPDATE=${row.can_update}; DELETE=${row.can_delete}`
    );
  }
  report('required application tables support read/write and cleanup access', allRequiredTablesReady);

  const schemaResult = await client.query<{ can_use: boolean }>(
    `SELECT has_schema_privilege(current_user, 'public', 'USAGE') AS can_use`
  );
  report('role can use public schema', schemaResult.rows[0]?.can_use === true);

  const roleResult = await client.query<{
    rolsuper: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
  }>(
    `SELECT rolsuper, rolcreatedb, rolcreaterole
     FROM pg_roles
     WHERE rolname = current_user`
  );
  const role = roleResult.rows[0];
  const leastPrivilege =
    role !== undefined && !role.rolsuper && !role.rolcreatedb && !role.rolcreaterole;
  report(
    'test role has no superuser or role/database administration privileges',
    leastPrivilege
  );

  const sequenceResult = await client.query<{ sequence_name: string; can_use: boolean }>(
    `SELECT sequence.relname AS sequence_name,
            has_sequence_privilege(current_user, sequence.oid, 'USAGE') AS can_use
     FROM pg_class AS sequence
     JOIN pg_namespace AS namespace ON namespace.oid = sequence.relnamespace
     JOIN pg_depend AS dependency
       ON dependency.classid = 'pg_class'::regclass
       AND dependency.refclassid = 'pg_class'::regclass
       AND dependency.objid = sequence.oid
       AND dependency.deptype IN ('a', 'i')
     JOIN pg_class AS application_table ON application_table.oid = dependency.refobjid
     WHERE sequence.relkind = 'S'
       AND namespace.nspname = 'public'
       AND application_table.relname = ANY($1::text[])
     ORDER BY sequence.relname`,
    [AUTH_TEST_REQUIRED_RUNTIME_TABLES]
  );
  if (sequenceResult.rows.length === 0) {
    console.log('INFO: no owned public sequences found for the checked application tables');
  } else {
    const allSequencesUsable = sequenceResult.rows.every((row) => row.can_use);
    for (const row of sequenceResult.rows) {
      console.log(
        `${row.can_use ? 'PASS' : 'FAIL'}: sequence public.${row.sequence_name}; USAGE=${row.can_use}`
      );
    }
    report('role can use application ID sequences', allSequencesUsable);
  }
}

async function checkDdlMigrationPrerequisites(client: Client): Promise<void> {
  const [owners, schema, references, history] = await Promise.all([
    client.query<{ table_name: string; exists: boolean | null; owner_role: string | null }>(
      `SELECT required.table_name,
              relation.oid IS NOT NULL AS exists,
              pg_get_userbyid(relation.relowner) AS owner_role
       FROM unnest($1::text[]) AS required(table_name)
       LEFT JOIN pg_class AS relation
         ON relation.oid = to_regclass(format('public.%I', required.table_name))
       ORDER BY required.table_name`,
      [AUTH_TEST_DDL_TABLE_OWNERS]
    ),
    client.query<{ can_create: boolean | null }>(
      `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create`
    ),
    client.query<{ table_name: string; exists: boolean | null; can_reference: boolean | null }>(
      `SELECT required.table_name,
              relation.oid IS NOT NULL AS exists,
              CASE WHEN relation.oid IS NOT NULL
                   THEN has_table_privilege(current_user, relation.oid, 'REFERENCES')
                   ELSE NULL
              END AS can_reference
       FROM unnest($1::text[]) AS required(table_name)
       LEFT JOIN pg_class AS relation
         ON relation.oid = to_regclass(format('public.%I', required.table_name))
       ORDER BY required.table_name`,
      [AUTH_TEST_DDL_REFERENCED_TABLES]
    ),
    client.query<{
      exists: boolean | null;
      can_select: boolean | null;
      can_insert: boolean | null;
      sequence_name: string | null;
      can_use_sequence: boolean | null;
    }>(
      `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists,
              CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
                   THEN has_table_privilege(current_user, to_regclass('drizzle.__drizzle_migrations'), 'SELECT')
                   ELSE NULL
              END AS can_select,
              CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
                   THEN has_table_privilege(current_user, to_regclass('drizzle.__drizzle_migrations'), 'INSERT')
                   ELSE NULL
              END AS can_insert,
              CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
                   THEN pg_get_serial_sequence('drizzle.__drizzle_migrations', 'id')
                   ELSE NULL
              END AS sequence_name,
              CASE WHEN to_regclass('drizzle.__drizzle_migrations') IS NOT NULL
                         AND pg_get_serial_sequence('drizzle.__drizzle_migrations', 'id') IS NOT NULL
                   THEN has_sequence_privilege(
                          current_user,
                          pg_get_serial_sequence('drizzle.__drizzle_migrations', 'id'),
                          'USAGE'
                        )
                   ELSE NULL
              END AS can_use_sequence`
    ),
  ]);
  const results = evaluateAuthTestDdlPrerequisites({
    tableOwners: owners.rows,
    publicSchemaCanCreate: schema.rows[0]?.can_create,
    references: references.rows,
    history: history.rows[0] ?? {
      exists: null,
      can_select: null,
      can_insert: null,
      sequence_name: null,
      can_use_sequence: null,
    },
  });
  for (const result of results) {
    console.log(`${result.status}: ${result.name}; ${result.detail}`);
  }
  if (!areAuthTestDdlPrerequisitesReady(results)) process.exitCode = 1;
}

async function checkMigrationCompatibility(
  client: Client,
  approvedTarget: ReturnType<typeof resolveApprovedMigrationTarget>
): Promise<void> {
  const tableCheck = await client.query<{ exists: boolean; can_select: boolean }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists,
            COALESCE(
              has_table_privilege(
                current_user,
                to_regclass('drizzle.__drizzle_migrations'),
                'SELECT'
              ),
              false
            ) AS can_select`
  );

  if (!tableCheck.rows[0]?.exists) {
    reportUnknown('migration compatibility', 'drizzle.__drizzle_migrations is not present');
    return;
  }
  if (!tableCheck.rows[0].can_select) {
    reportUnknown(
      'migration compatibility',
      'the test role cannot read drizzle.__drizzle_migrations'
    );
    return;
  }

  const expected = getExpectedMigrations();
  const targetEntries = expected.slice(0, approvedTarget.entryCount);
  const history = await client.query<MigrationHistoryRow>(
    `SELECT id, hash, created_at
     FROM drizzle.__drizzle_migrations
     ORDER BY created_at ASC, id ASC`
  );
  const prefixMatches =
    targetEntries.length === approvedTarget.entryCount &&
    targetEntries[approvedTarget.entryCount - 1]?.tag === approvedTarget.tag &&
    isHistoryPrefix(targetEntries, history.rows);
  if (!prefixMatches) {
    report(
      'database migration history matches a repository journal prefix for the approved target',
      false,
      `target=${approvedTarget.tag}; applied=${history.rows.length}`
    );
    return;
  }

  const lastApplied = history.rows.length > 0 ? targetEntries[history.rows.length - 1] : undefined;
  const allowedCounts: readonly number[] = approvedTarget.allowedPreMigrationCounts;
  const approvedPreMigrationPrefix =
    allowedCounts.includes(history.rows.length) &&
    targetEntries[0]?.tag === '0000_baseline' &&
    targetEntries[20]?.tag === '0020_expense_ledger_integrity' &&
    targetEntries.slice(21).every((migration, index) => migration.tag === approvedTarget.pendingTags[index]);

  if (approvedPreMigrationPrefix) {
    report(
      `migration history is an exact approved pre-migration prefix for ${approvedTarget.tag}`,
      true,
      `applied=${history.rows.length} through ${lastApplied?.tag}; pending=${targetEntries.slice(history.rows.length).map((migration) => migration.tag).join(', ')}`
    );
    return;
  }
  if (history.rows.length === targetEntries.length) {
    report('migration history matches the approved target', true, `through ${lastApplied?.tag}`);
  } else if (lastApplied) {
    console.log(
      `PASS: migration history matches ${history.rows.length} repository entries through ${lastApplied.tag}`
    );
    const pending = targetEntries.slice(history.rows.length).map((migration) => migration.tag);
    console.log(`UNKNOWN: pending migration(s) for ${approvedTarget.tag}: ${pending.join(', ')}; no migrations were run`);
  } else {
    reportUnknown('migration compatibility', 'the migration history is empty');
  }
}

async function runDatabasePreflight(
  target: AuthTestDatabaseTarget,
  approvedTarget: ReturnType<typeof resolveApprovedMigrationTarget>
): Promise<void> {
  let tlsOptions: AuthTestDatabaseTlsOptions;
  try {
    tlsOptions = getAuthTestDatabaseTlsOptions(target);
    if (tlsOptions.ssl !== false) {
      report('local auth test connection uses the explicit local no-TLS policy', false);
      return;
    }
  } catch {
    report('local auth test connection uses the explicit local no-TLS policy', false);
    return;
  }
  report('explicit local no-TLS policy is authorized', true);

  const client = new Client({
    host: target.host,
    port: target.port ?? expectedPort,
    user: target.username,
    password: target.password,
    database: target.databaseName,
    ssl: tlsOptions.ssl,
    connectionTimeoutMillis: 5000,
  });

  let connected = false;
  let transactionOpen = false;
  try {
    await client.connect();
    connected = true;
    report('database connection succeeded', true);
    await client.query('BEGIN READ ONLY');
    transactionOpen = true;

    const result = await client.query<DatabaseIdentityRow>(
      'SELECT current_database(), current_user, host(inet_server_addr()) AS server_address, inet_server_port()'
    );
    const identity = result.rows[0];
    const identityMatches = isExactAuthTestDatabaseIdentity(identity);

    console.log(
      `Selected database target: host=${target.host}; port=${target.port ?? expectedPort}; ` +
        `database=${target.databaseName}; role=${target.username}`
    );
    report(
      'connected PostgreSQL identity is exactly the approved local target',
      identityMatches,
      `server=${identity?.server_address ?? 'unknown'}:${identity?.inet_server_port ?? 'unknown'}`
    );
    if (!identityMatches) return;

    await checkTableAccess(client);
    await checkDdlMigrationPrerequisites(client);
    await checkMigrationCompatibility(client, approvedTarget);
  } catch (error) {
    reportDatabaseError(connected ? 'query failure' : getConnectionErrorCategory(getErrorCodes(error)), error);
  } finally {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch {
        report('read-only transaction closed', false);
      }
    }
    if (connected) {
      try {
        await client.end();
        report('database connection closed', true);
      } catch {
        report('database connection closed', false);
      }
    }
  }
}

async function runPreflight(): Promise<void> {
  reportProviderStatus();
  reportListenerStatus();
  report(
    'application environment is non-production',
    process.env.NODE_ENV?.trim() !== 'production'
  );

  if (!isLocalAuthTestMode()) {
    report('local authentication test mode is enabled', false);
    return;
  }
  report('local authentication test mode is enabled', true);

  if (
    process.env.NODE_ENV?.trim() === 'production' ||
    process.env.VITE_PGDESK_AUTH_TEST_MODE !== 'true'
  ) {
    reportUnknown(
      'database connection',
      'not attempted because local development/provider isolation is incomplete'
    );
    return;
  }

  const rawUrl = process.env.PGDESK_AUTH_TEST_DATABASE_URL;
  if (!rawUrl) {
    report('dedicated local test database URL is configured', false);
    reportUnknown('database connection', 'not attempted because the dedicated test URL is absent');
    return;
  }

  let target: AuthTestDatabaseTarget | undefined;
  try {
    target = parseAuthTestDatabaseUrl(rawUrl);
  } catch {
    report('dedicated local test database URL is valid', false);
    reportUnknown('database connection', 'not attempted because the dedicated test URL is invalid');
    return;
  }

  const targetIsExact =
    target !== undefined &&
    target.host === expectedHost &&
    target.port === expectedPort &&
    target.databaseName === expectedDatabase &&
    target.username === expectedUser;
  report(
    'database target is restricted to the approved local test database',
    targetIsExact,
    `host=${target?.host ?? 'invalid'}; port=${target?.port ?? 'default'}; ` +
      `database=${target?.databaseName ?? 'invalid'}; role=${target?.username ?? 'invalid'}`
  );
  if (!targetIsExact || !target) return;

  let approvedTarget: ReturnType<typeof resolveApprovedMigrationTarget>;
  try {
    approvedTarget = resolveApprovedMigrationTarget({
      argv: process.argv.slice(2),
      environment: process.env,
      envVarName: 'PGDESK_AUTH_TEST_MIGRATION_TARGET',
    });
    report('approved migration target is explicitly specified', true, approvedTarget.tag);
  } catch (error) {
    report(
      'approved migration target is explicitly specified',
      false,
      error instanceof Error ? error.message : 'invalid migration target'
    );
    return;
  }

  await runDatabasePreflight(target, approvedTarget);
}

void runPreflight().catch(() => {
  console.log('FAIL: preflight encountered an unexpected error');
  process.exitCode = 1;
});
