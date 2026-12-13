export const AUTH_TEST_DDL_TABLE_OWNERS = [
  'uploaded_files',
  'notification_outbox',
  'in_app_notifications',
  'payment_webhook_events',
  'subscription_payment_attempts',
  'subscription_refunds',
  'organizations',
  'owner_wallets',
  'wallet_transactions',
] as const;

export const AUTH_TEST_DDL_REFERENCED_TABLES = [
  'organizations',
  'users',
  'pricing_versions',
  'notification_outbox',
  'tenants',
  'invoices',
  'notification_pricing_rules',
  'owner_wallets',
  'wallet_transactions',
] as const;

export const AUTH_TEST_REQUIRED_RUNTIME_TABLES = [
  'organizations', 'users', 'user_sessions', 'invitations', 'rate_limit_buckets',
  'properties', 'floors', 'rooms', 'beds', 'tenants', 'invoices', 'payments',
  'expenses', 'expense_adjustments', 'complaints', 'complaint_comments',
  'daily_logbook_entries', 'payment_reversals',
] as const;

export const AUTH_TEST_TABLES_REQUIRING_DELETE = new Set(['user_sessions', 'rate_limit_buckets', 'payment_reversals']);

export interface AuthTestTableAccessRow {
  table_name: string;
  table_exists: boolean | null;
  can_select: boolean | null;
  can_insert: boolean | null;
  can_update: boolean | null;
  can_delete: boolean | null;
}

export function hasRequiredAuthTestTableAccess(row: AuthTestTableAccessRow): boolean {
  if (row.table_exists !== true || row.can_select !== true || row.can_insert !== true) return false;
  // Reversal records are append-only; application routes and isolated test cleanup
  // need SELECT/INSERT/DELETE, but never UPDATE.
  const updateRequired = row.table_name !== 'payment_reversals';
  return (!updateRequired || row.can_update === true) &&
    (!AUTH_TEST_TABLES_REQUIRING_DELETE.has(row.table_name) || row.can_delete === true);
}

export type PrerequisiteStatus = 'PASS' | 'FAIL' | 'UNKNOWN';

export interface PrerequisiteResult {
  name: string;
  status: PrerequisiteStatus;
  detail: string;
}

export function isExactAuthTestDatabaseIdentity(identity: {
  current_database?: string | null;
  current_user?: string | null;
  server_address?: string | null;
  inet_server_port?: number | string | null;
} | undefined): boolean {
  return identity?.current_database === 'pgmantra_auth_test' &&
    identity.current_user === 'pgmantra_test_user' &&
    identity.server_address === '127.0.0.1' &&
    Number(identity.inet_server_port) === 5432;
}

interface TableOwnerRow {
  table_name: string;
  exists: boolean | null;
  owner_role: string | null;
}

interface ReferencePrivilegeRow {
  table_name: string;
  exists: boolean | null;
  can_reference: boolean | null;
}

interface MigrationHistoryPrivileges {
  exists: boolean | null;
  can_select: boolean | null;
  can_insert: boolean | null;
  sequence_name: string | null;
  can_use_sequence: boolean | null;
}

function checkBoolean(name: string, value: boolean | null | undefined, detail: string): PrerequisiteResult {
  if (value === true) return { name, status: 'PASS', detail };
  if (value === false) return { name, status: 'FAIL', detail };
  return { name, status: 'UNKNOWN', detail: `${detail}; result unavailable` };
}

export function evaluateAuthTestDdlPrerequisites(input: {
  tableOwners: TableOwnerRow[];
  publicSchemaCanCreate: boolean | null | undefined;
  references: ReferencePrivilegeRow[];
  history: MigrationHistoryPrivileges;
}): PrerequisiteResult[] {
  const results: PrerequisiteResult[] = [];
  const owners = new Map(input.tableOwners.map((row) => [row.table_name, row]));
  for (const tableName of AUTH_TEST_DDL_TABLE_OWNERS) {
    const row = owners.get(tableName);
    if (!row) {
      results.push({ name: `DDL owner: public.${tableName}`, status: 'UNKNOWN', detail: 'ownership row unavailable' });
    } else if (row.exists === false) {
      results.push({ name: `DDL owner: public.${tableName}`, status: 'FAIL', detail: 'required existing table is absent' });
    } else if (row.exists !== true || !row.owner_role) {
      results.push({ name: `DDL owner: public.${tableName}`, status: 'UNKNOWN', detail: 'table existence or owner unavailable' });
    } else {
      const isOwner = row.owner_role === 'pgmantra_test_user';
      results.push({
        name: `DDL owner: public.${tableName}`,
        status: isOwner ? 'PASS' : 'FAIL',
        detail: `owner=${row.owner_role}; expected=pgmantra_test_user`,
      });
    }
  }

  results.push(checkBoolean(
    'DDL privilege: CREATE on schema public',
    input.publicSchemaCanCreate,
    'migration role can create the new migration tables'
  ));

  const references = new Map(input.references.map((row) => [row.table_name, row]));
  for (const tableName of AUTH_TEST_DDL_REFERENCED_TABLES) {
    const row = references.get(tableName);
    if (!row) {
      results.push({ name: `DDL privilege: REFERENCES public.${tableName}`, status: 'UNKNOWN', detail: 'privilege row unavailable' });
    } else if (row.exists === false) {
      results.push({ name: `DDL privilege: REFERENCES public.${tableName}`, status: 'FAIL', detail: 'referenced table is absent' });
    } else {
      results.push(checkBoolean(
        `DDL privilege: REFERENCES public.${tableName}`,
        row.exists === true ? row.can_reference : null,
        'migration role can create the required foreign key'
      ));
    }
  }

  const history = input.history;
  results.push(checkBoolean(
    'Migration history object: drizzle.__drizzle_migrations exists',
    history.exists,
    'migration journal table is available'
  ));
  const historyAvailable = history.exists === true;
  results.push(checkBoolean(
    'Migration history privilege: SELECT',
    historyAvailable ? history.can_select : null,
    'migration role can verify prior migration records'
  ));
  results.push(checkBoolean(
    'Migration history privilege: INSERT',
    historyAvailable ? history.can_insert : null,
    'migration role can record successful migrations'
  ));
  results.push(checkBoolean(
    'Migration history sequence privilege: USAGE',
    historyAvailable ? (history.sequence_name ? history.can_use_sequence : false) : null,
    historyAvailable
      ? history.sequence_name
        ? `sequence=${history.sequence_name}; migration role can allocate migration record IDs`
        : 'migration history ID sequence is absent'
      : 'migration history table is unavailable'
  ));

  return results;
}

export function areAuthTestDdlPrerequisitesReady(results: PrerequisiteResult[]): boolean {
  return results.length > 0 && results.every((result) => result.status === 'PASS');
}
