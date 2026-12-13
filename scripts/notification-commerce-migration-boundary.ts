export interface MigrationIdentity {
  tag: string;
  when: number;
  hash: string;
}

export interface AppliedMigrationIdentity {
  hash: string;
  created_at: number | string;
}

export type NotificationCommerceMigrationBoundary =
  | 'earlier'
  | 'clean'
  | 'partial'
  | 'through0025'
  | 'through0026'
  | 'through0027'
  | 'through0028'
  | 'through0029'
  | 'complete'
  | 'unsupported';

export interface ExpectedNotificationCommerceSchema {
  tables: string[];
  columns: string[];
}

export interface NotificationCommerceSchemaComparison {
  missingTables: string[];
  unexpectedTables: string[];
  missingColumns: string[];
  unexpectedColumns: string[];
}

export const NOTIFICATION_COMMERCE_CLEAN_PREFIX_COUNT = 21;
export const NOTIFICATION_COMMERCE_THROUGH_0025_PREFIX_COUNT = 26;
export const NOTIFICATION_COMMERCE_THROUGH_0026_PREFIX_COUNT = 27;
export const NOTIFICATION_COMMERCE_THROUGH_0027_PREFIX_COUNT = 28;
export const NOTIFICATION_COMMERCE_THROUGH_0028_PREFIX_COUNT = 29;
export const NOTIFICATION_COMMERCE_THROUGH_0029_PREFIX_COUNT = 30;
export const NOTIFICATION_COMMERCE_COMPLETE_PREFIX_COUNT = 31;

export const NOTIFICATION_COMMERCE_MIGRATION_TABLES = [
  'organization_encryption_keys',
  'coupon_redemptions',
  'coupons',
  'notification_pricing_rules',
  'notification_usage_ledger',
  'organization_coupon_assignments',
  'organization_pricing_assignments',
  'owner_wallets',
  'payment_webhook_events',
  'platform_demo_lead_events',
  'platform_demo_leads',
  'platform_settings_versions',
  'pricing_rules',
  'subscription_events',
  'subscription_invoice_line_items',
  'subscription_invoices',
  'subscription_payment_attempts',
  'subscription_refunds',
  'subscriptions',
  'wallet_transactions',
  'notification_delivery_reservations',
  'notification_reconciliation_actions',
  'notification_campaign_recipients',
  'notification_campaigns',
  'notification_wallet_recharge_orders',
  'organization_standard_cohorts',
  'standard_customer_cohort_counters',
  'organization_whatsapp_configs',
] as const;

export const NOTIFICATION_COMMERCE_MIGRATION_COLUMNS = [
  { table: 'uploaded_files', column: 'encryption_version', introducedAt: 22 },
  { table: 'uploaded_files', column: 'encryption_key_version', introducedAt: 22 },
  { table: 'notification_usage_ledger', column: 'pricing_rule_id', introducedAt: 24 },
  { table: 'owner_wallets', column: 'reserved_balance_paise', introducedAt: 24 },
  { table: 'organizations', column: 'commercial_classification', introducedAt: 28 },
  { table: 'organizations', column: 'onboarding_idempotency_key', introducedAt: 28 },
  { table: 'notification_outbox', column: 'provider_error_code', introducedAt: 31 },
] as const;

const TABLE_INTRODUCTIONS: Array<{ table: string; introducedAt: number }> = [
  { table: 'organization_encryption_keys', introducedAt: 22 },
  ...[
    'coupon_redemptions',
    'coupons',
    'notification_pricing_rules',
    'notification_usage_ledger',
    'organization_coupon_assignments',
    'organization_pricing_assignments',
    'owner_wallets',
    'payment_webhook_events',
    'platform_demo_lead_events',
    'platform_demo_leads',
    'platform_settings_versions',
    'pricing_rules',
    'subscription_events',
    'subscription_invoice_line_items',
    'subscription_invoices',
    'subscription_payment_attempts',
    'subscription_refunds',
    'subscriptions',
    'wallet_transactions',
  ].map((table) => ({ table, introducedAt: 23 })),
  { table: 'notification_delivery_reservations', introducedAt: 24 },
  { table: 'notification_reconciliation_actions', introducedAt: 25 },
  ...[
    'notification_campaign_recipients',
    'notification_campaigns',
    'notification_wallet_recharge_orders',
    'organization_standard_cohorts',
    'standard_customer_cohort_counters',
  ].map((table) => ({ table, introducedAt: 28 })),
  { table: 'organization_whatsapp_configs', introducedAt: 31 },
];

export function isMigrationHistoryPrefix(
  expected: MigrationIdentity[],
  actual: AppliedMigrationIdentity[]
): boolean {
  return actual.length <= expected.length && actual.every((row, index) => {
    const migration = expected[index];
    return (
      migration !== undefined &&
      migration.hash.toLowerCase() === row.hash.toLowerCase() &&
      Number(migration.when) === Number(row.created_at)
    );
  });
}

export function classifyNotificationCommerceMigrationBoundary(
  appliedCount: number,
  prefixMatches: boolean,
  maxAllowedCount: number = NOTIFICATION_COMMERCE_COMPLETE_PREFIX_COUNT
): NotificationCommerceMigrationBoundary {
  if (!prefixMatches || appliedCount < 0 || appliedCount > maxAllowedCount) return 'unsupported';
  if (appliedCount < NOTIFICATION_COMMERCE_CLEAN_PREFIX_COUNT) return 'earlier';
  if (appliedCount === NOTIFICATION_COMMERCE_CLEAN_PREFIX_COUNT) return 'clean';
  if (appliedCount < NOTIFICATION_COMMERCE_THROUGH_0025_PREFIX_COUNT) return 'partial';
  if (appliedCount === NOTIFICATION_COMMERCE_THROUGH_0025_PREFIX_COUNT) return 'through0025';
  if (appliedCount === NOTIFICATION_COMMERCE_THROUGH_0026_PREFIX_COUNT) return 'through0026';
  if (appliedCount === NOTIFICATION_COMMERCE_THROUGH_0027_PREFIX_COUNT) return 'through0027';
  if (appliedCount === NOTIFICATION_COMMERCE_THROUGH_0028_PREFIX_COUNT) return 'through0028';
  if (appliedCount === NOTIFICATION_COMMERCE_THROUGH_0029_PREFIX_COUNT) return 'through0029';
  if (appliedCount === NOTIFICATION_COMMERCE_COMPLETE_PREFIX_COUNT) return 'complete';
  return 'unsupported';
}

export function getExpectedNotificationCommerceSchema(
  appliedCount: number,
  maxAllowedCount: number = NOTIFICATION_COMMERCE_COMPLETE_PREFIX_COUNT
): ExpectedNotificationCommerceSchema | undefined {
  if (
    appliedCount < NOTIFICATION_COMMERCE_CLEAN_PREFIX_COUNT ||
    appliedCount > maxAllowedCount ||
    appliedCount > NOTIFICATION_COMMERCE_COMPLETE_PREFIX_COUNT
  ) {
    return undefined;
  }

  return {
    tables: TABLE_INTRODUCTIONS.filter((entry) => appliedCount >= entry.introducedAt).map(
      (entry) => entry.table
    ),
    columns: NOTIFICATION_COMMERCE_MIGRATION_COLUMNS.filter(
      (entry) => appliedCount >= entry.introducedAt
    ).map((entry) => `${entry.table}.${entry.column}`),
  };
}

export function compareNotificationCommerceSchema(params: {
  expected: ExpectedNotificationCommerceSchema;
  actualTables: string[];
  actualColumns: string[];
}): NotificationCommerceSchemaComparison {
  const expectedTables = new Set(params.expected.tables);
  const actualTables = new Set(params.actualTables);
  const expectedColumns = new Set(params.expected.columns);
  const actualColumns = new Set(params.actualColumns);

  return {
    missingTables: [...expectedTables].filter((table) => !actualTables.has(table)).sort(),
    unexpectedTables: [...actualTables].filter((table) => !expectedTables.has(table)).sort(),
    missingColumns: [...expectedColumns].filter((column) => !actualColumns.has(column)).sort(),
    unexpectedColumns: [...actualColumns].filter((column) => !expectedColumns.has(column)).sort(),
  };
}

export function isNotificationCommerceSchemaCompatible(
  comparison: NotificationCommerceSchemaComparison
): boolean {
  return (
    comparison.missingTables.length === 0 &&
    comparison.unexpectedTables.length === 0 &&
    comparison.missingColumns.length === 0 &&
    comparison.unexpectedColumns.length === 0
  );
}
