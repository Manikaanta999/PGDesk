import { desc, eq, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db, schema } from '../db/index.ts';
import { FUTURE_PLAN_ENTITLEMENTS } from '../lib/entitlements.ts';
import { DEFAULT_LEAD_MONETIZATION_CONFIG, resolveLeadMonetizationConfig } from '../lib/leadMonetization.ts';
import { recordAuditTx, type AuditTxExecutor } from './audit.ts';
import { checkedNumber } from './pricing/annualDiscount.ts';
import { PG_INT4_MAX } from './pricing/pricingVersionDrafts.ts';

export type DefaultBillingPeriod = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'CUSTOM' | 'UNCONFIRMED';
export type SettingsIntroEligibilityUnit = 'NONE' | 'ORGANIZATIONS' | 'BEDS' | 'TENANTS';
export type ExpiryBehavior = 'READ_ONLY_GRACE' | 'SUSPEND_WRITES' | 'LOCK_PORTAL';
export type WalletInsufficientBalancePolicy =
  | 'PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP'
  | 'BLOCK_OWNER_FUNDED'
  | 'ALLOW_POSTPAID_GRACE';

export interface PlatformSettingsActor {
  id: number;
  organizationId: number;
  name: string;
  role: string;
}

export interface PlatformSettingsRecord {
  id: number | null;
  versionNumber: number;
  isDefaultFallback: boolean;
  trialDurationDays: number;
  gracePeriodDays: number;
  defaultBillingPeriod: DefaultBillingPeriod;
  commercialRuleConfirmed: boolean;
  introEligibilityUnit: SettingsIntroEligibilityUnit;
  introEligibilityThreshold: number | null;
  paymentRetryMaxAttempts: number;
  paymentRetryBackoffHours: number;
  expiryBehavior: ExpiryBehavior;
  suspensionPolicy: string;
  walletLowBalanceThresholdPaise: number;
  walletInsufficientBalancePolicy: WalletInsufficientBalancePolicy;
  planEntitlementsJson: Record<string, unknown>;
  notificationFundingPolicyJson: Record<string, unknown>;
  commercialDescriptionsJson: Record<string, unknown>;
  listingMonthlyPricePaise: number;
  showListingPricePublicly: boolean;
  createdByUserId: number | null;
  reason: string;
  effectiveFrom: Date;
  isActive: boolean;
  createdAt: Date;
}

export const DEFAULT_NOTIFICATION_FUNDING_POLICY: Record<string, unknown> = {
  inAppFree: true,
  platformFundedCategories: [
    'AUTH_OTP',
    'OWNER_ONBOARDING',
    'SUBSCRIPTION_RECEIPT',
    'SUBSCRIPTION_REMINDER',
    'PLATFORM_ANNOUNCEMENT',
    'APPROVED_PROMOTIONAL',
  ],
  ownerFundedCategories: [
    'RENT_DUE_REMINDER',
    'RENT_OVERDUE_REMINDER',
    'PAYMENT_CONFIRMATION',
    'OPERATIONAL_NOTICE',
    'COMPLAINT_UPDATE',
    'TENANT_ADMISSION',
  ],
};

export const DEFAULT_COMMERCIAL_DESCRIPTIONS: Record<string, unknown> = {
  pricingStatus: 'AWAITING_CONFIRMATION',
  trialSummary: '30-day full trial starts on owner account activation.',
  whatsappBillingSummary: 'WhatsApp charges apply only on confirmed DELIVERED messages.',
  emailAllowanceSummary: '10 free emails per billable bed per month; overage pricing unconfirmed.',
  leadMonetization: structuredClone(DEFAULT_LEAD_MONETIZATION_CONFIG),
};

export async function getActiveLeadMonetizationConfig() {
  const active = await getActivePlatformSettings();
  return resolveLeadMonetizationConfig(active.commercialDescriptionsJson);
}

const safeNonNegInt = z
  .number()
  .int()
  .min(0)
  .refine((v) => Number.isSafeInteger(v), 'Must be a non-negative safe integer.');
const int4Pos = z.number().int().min(1).max(PG_INT4_MAX);
const int4NonNeg = z.number().int().min(0).max(PG_INT4_MAX);

export const publishPlatformSettingsSchema = z
  .object({
    trialDurationDays: int4Pos.default(30),
    gracePeriodDays: int4NonNeg.default(7),
    defaultBillingPeriod: z
      .enum(['MONTHLY', 'QUARTERLY', 'ANNUAL', 'CUSTOM', 'UNCONFIRMED'])
      .default('MONTHLY'),
    commercialRuleConfirmed: z.boolean().default(false),
    introEligibilityUnit: z
      .enum(['NONE', 'ORGANIZATIONS', 'BEDS', 'TENANTS'])
      .default('NONE'),
    introEligibilityThreshold: int4NonNeg.nullable().default(100),
    paymentRetryMaxAttempts: int4NonNeg.default(3),
    paymentRetryBackoffHours: int4NonNeg.default(24),
    expiryBehavior: z
      .enum(['READ_ONLY_GRACE', 'SUSPEND_WRITES', 'LOCK_PORTAL'])
      .default('READ_ONLY_GRACE'),
    suspensionPolicy: z
      .string()
      .trim()
      .min(2)
      .max(120)
      .default('MANUAL_AND_AUTO_PAST_DUE'),
    walletLowBalanceThresholdPaise: safeNonNegInt.default(10000),
    walletInsufficientBalancePolicy: z
      .enum([
        'PAUSE_WHATSAPP_CONTINUE_EMAIL_INAPP',
        'BLOCK_OWNER_FUNDED',
        'ALLOW_POSTPAID_GRACE',
      ])
      .default('BLOCK_OWNER_FUNDED'),
    planEntitlementsJson: z.record(z.string(), z.unknown()).optional(),
    notificationFundingPolicyJson: z.record(z.string(), z.unknown()).optional(),
    commercialDescriptionsJson: z.record(z.string(), z.unknown()).optional(),
    listingMonthlyPricePaise: int4NonNeg.default(0),
    showListingPricePublicly: z.boolean().default(false),
    effectiveFrom: z.coerce.date().optional(),
    reason: z.string().trim().min(3, 'Change reason is required (min 3 characters).').max(500),
  })
  .strict();

export type PublishPlatformSettingsInput = z.input<typeof publishPlatformSettingsSchema>;

export class PlatformSettingsError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'PlatformSettingsError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function getDefaultPlatformSettings(now: Date = new Date()): PlatformSettingsRecord {
  return {
    id: null,
    versionNumber: 0,
    isDefaultFallback: true,
    trialDurationDays: 30,
    gracePeriodDays: 7,
    defaultBillingPeriod: 'MONTHLY',
    commercialRuleConfirmed: false,
    introEligibilityUnit: 'NONE',
    introEligibilityThreshold: 100,
    paymentRetryMaxAttempts: 3,
    paymentRetryBackoffHours: 24,
    expiryBehavior: 'READ_ONLY_GRACE',
    suspensionPolicy: 'MANUAL_AND_AUTO_PAST_DUE',
    walletLowBalanceThresholdPaise: 10000,
    walletInsufficientBalancePolicy: 'BLOCK_OWNER_FUNDED',
    planEntitlementsJson: structuredClone(FUTURE_PLAN_ENTITLEMENTS) as unknown as Record<
      string,
      unknown
    >,
    notificationFundingPolicyJson: structuredClone(DEFAULT_NOTIFICATION_FUNDING_POLICY),
    commercialDescriptionsJson: structuredClone(DEFAULT_COMMERCIAL_DESCRIPTIONS),
    listingMonthlyPricePaise: 0,
    showListingPricePublicly: false,
    createdByUserId: null,
    reason: 'System fallback defaults (no published platform settings version yet).',
    effectiveFrom: now,
    isActive: true,
    createdAt: now,
  };
}

export type PersistedPlatformSettingsRow = typeof schema.platformSettingsVersions.$inferSelect;

export function toPlatformSettingsRecord(row: PersistedPlatformSettingsRow): PlatformSettingsRecord {
  return {
    id: row.id,
    versionNumber: row.versionNumber,
    isDefaultFallback: false,
    trialDurationDays: row.trialDurationDays,
    gracePeriodDays: row.gracePeriodDays,
    defaultBillingPeriod: row.defaultBillingPeriod as DefaultBillingPeriod,
    commercialRuleConfirmed: row.commercialRuleConfirmed,
    introEligibilityUnit: row.introEligibilityUnit as SettingsIntroEligibilityUnit,
    introEligibilityThreshold: row.introEligibilityThreshold,
    paymentRetryMaxAttempts: row.paymentRetryMaxAttempts,
    paymentRetryBackoffHours: row.paymentRetryBackoffHours,
    expiryBehavior: row.expiryBehavior as ExpiryBehavior,
    suspensionPolicy: row.suspensionPolicy,
    walletLowBalanceThresholdPaise: checkedNumber(
      row.walletLowBalanceThresholdPaise,
      'walletLowBalanceThresholdPaise'
    ),
    walletInsufficientBalancePolicy:
      row.walletInsufficientBalancePolicy as WalletInsufficientBalancePolicy,
    planEntitlementsJson:
      row.planEntitlementsJson && Object.keys(row.planEntitlementsJson).length > 0
        ? row.planEntitlementsJson
        : (structuredClone(FUTURE_PLAN_ENTITLEMENTS) as unknown as Record<string, unknown>),
    notificationFundingPolicyJson:
      row.notificationFundingPolicyJson &&
      Object.keys(row.notificationFundingPolicyJson).length > 0
        ? row.notificationFundingPolicyJson
        : structuredClone(DEFAULT_NOTIFICATION_FUNDING_POLICY),
    commercialDescriptionsJson:
      row.commercialDescriptionsJson && Object.keys(row.commercialDescriptionsJson).length > 0
        ? row.commercialDescriptionsJson
        : structuredClone(DEFAULT_COMMERCIAL_DESCRIPTIONS),
    listingMonthlyPricePaise: row.listingMonthlyPricePaise ?? 0,
    showListingPricePublicly: Boolean(row.showListingPricePublicly),
    createdByUserId: row.createdByUserId,
    reason: row.reason,
    effectiveFrom: row.effectiveFrom,
    isActive: row.isActive,
    createdAt: row.createdAt,
  };
}

export interface PlatformSettingsTx {
  findActiveSettings(now: Date): Promise<PersistedPlatformSettingsRow | null>;
  getMaxVersionNumber(): Promise<number>;
  deactivateActiveSettings(): Promise<void>;
  insertSettingsVersion(
    values: typeof schema.platformSettingsVersions.$inferInsert
  ): Promise<PersistedPlatformSettingsRow>;
  listVersions(): Promise<PersistedPlatformSettingsRow[]>;
  auditExecutor: AuditTxExecutor;
}

export interface PlatformSettingsRepository {
  transaction<T>(fn: (tx: PlatformSettingsTx) => Promise<T>): Promise<T>;
}

export function createDbPlatformSettingsTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0]
): PlatformSettingsTx {
  return {
    async findActiveSettings(now: Date) {
      const [active] = await tx
        .select()
        .from(schema.platformSettingsVersions)
        .where(eq(schema.platformSettingsVersions.isActive, true))
        .limit(1);
      if (active && active.effectiveFrom.getTime() <= now.getTime()) {
        return active;
      }
      const [latestEffective] = await tx
        .select()
        .from(schema.platformSettingsVersions)
        .where(lte(schema.platformSettingsVersions.effectiveFrom, now))
        .orderBy(desc(schema.platformSettingsVersions.versionNumber))
        .limit(1);
      return latestEffective ?? null;
    },
    async getMaxVersionNumber() {
      const [latest] = await tx
        .select({ versionNumber: schema.platformSettingsVersions.versionNumber })
        .from(schema.platformSettingsVersions)
        .orderBy(desc(schema.platformSettingsVersions.versionNumber))
        .limit(1);
      return latest?.versionNumber ?? 0;
    },
    async deactivateActiveSettings() {
      await tx
        .update(schema.platformSettingsVersions)
        .set({ isActive: false })
        .where(eq(schema.platformSettingsVersions.isActive, true));
    },
    async insertSettingsVersion(values) {
      const [inserted] = await tx
        .insert(schema.platformSettingsVersions)
        .values(values)
        .returning();
      if (!inserted) {
        throw new Error('Failed to insert platform settings version.');
      }
      return inserted;
    },
    async listVersions() {
      return tx
        .select()
        .from(schema.platformSettingsVersions)
        .orderBy(desc(schema.platformSettingsVersions.versionNumber));
    },
    auditExecutor: tx,
  };
}

export function createDbPlatformSettingsRepository(
  database: Pick<typeof db, 'transaction'> = db
): PlatformSettingsRepository {
  return {
    transaction<T>(fn: (tx: PlatformSettingsTx) => Promise<T>): Promise<T> {
      return database.transaction(async (tx) => fn(createDbPlatformSettingsTx(tx)));
    },
  };
}

export async function getActivePlatformSettingsTx(
  tx: Pick<PlatformSettingsTx, 'findActiveSettings'>,
  now: Date = new Date()
): Promise<PlatformSettingsRecord> {
  const row = await tx.findActiveSettings(now);
  return row ? toPlatformSettingsRecord(row) : getDefaultPlatformSettings(now);
}

export async function getActivePlatformSettings(
  repository: PlatformSettingsRepository = createDbPlatformSettingsRepository(),
  now: Date = new Date()
): Promise<PlatformSettingsRecord> {
  return repository.transaction((tx) => getActivePlatformSettingsTx(tx, now));
}

export async function listPlatformSettingsVersions(
  repository: PlatformSettingsRepository = createDbPlatformSettingsRepository()
): Promise<PlatformSettingsRecord[]> {
  return repository.transaction(async (tx) => {
    const rows = await tx.listVersions();
    return rows.map(toPlatformSettingsRecord);
  });
}

export async function publishPlatformSettingsVersion(
  params: {
    input: PublishPlatformSettingsInput;
    actor: PlatformSettingsActor;
    requestId?: string;
    now?: Date;
  },
  repository: PlatformSettingsRepository = createDbPlatformSettingsRepository()
): Promise<PlatformSettingsRecord> {
  const parsed = publishPlatformSettingsSchema.parse(params.input);
  const now = params.now ?? new Date();
  const effectiveFrom = parsed.effectiveFrom ?? now;

  return repository.transaction(async (tx) => {
    const current = await getActivePlatformSettingsTx(tx, now);
    const maxVersion = await tx.getMaxVersionNumber();
    const nextVersionNumber = maxVersion + 1;
    const shouldActivateImmediately = effectiveFrom.getTime() <= now.getTime();

    if (shouldActivateImmediately) {
      await tx.deactivateActiveSettings();
    }

    const planEntitlementsJson =
      parsed.planEntitlementsJson ?? current.planEntitlementsJson;
    const notificationFundingPolicyJson =
      parsed.notificationFundingPolicyJson ?? current.notificationFundingPolicyJson;
    const commercialDescriptionsJson =
      parsed.commercialDescriptionsJson ?? current.commercialDescriptionsJson;

    const inserted = await tx.insertSettingsVersion({
      versionNumber: nextVersionNumber,
      trialDurationDays: parsed.trialDurationDays,
      gracePeriodDays: parsed.gracePeriodDays,
      defaultBillingPeriod: parsed.defaultBillingPeriod,
      commercialRuleConfirmed: parsed.commercialRuleConfirmed,
      introEligibilityUnit: parsed.introEligibilityUnit,
      introEligibilityThreshold: parsed.introEligibilityThreshold,
      paymentRetryMaxAttempts: parsed.paymentRetryMaxAttempts,
      paymentRetryBackoffHours: parsed.paymentRetryBackoffHours,
      expiryBehavior: parsed.expiryBehavior,
      suspensionPolicy: parsed.suspensionPolicy,
      walletLowBalanceThresholdPaise: BigInt(parsed.walletLowBalanceThresholdPaise),
      walletInsufficientBalancePolicy: parsed.walletInsufficientBalancePolicy,
      planEntitlementsJson,
      notificationFundingPolicyJson,
      commercialDescriptionsJson,
      listingMonthlyPricePaise: parsed.listingMonthlyPricePaise,
      showListingPricePublicly: parsed.showListingPricePublicly,
      createdByUserId: params.actor.id,
      reason: parsed.reason,
      effectiveFrom,
      isActive: shouldActivateImmediately,
    });

    const record = toPlatformSettingsRecord(inserted);
    await recordAuditTx(tx.auditExecutor, {
      organizationId: params.actor.organizationId,
      actorUserId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: 'PLATFORM_SETTINGS_PUBLISHED',
      entityType: 'PLATFORM_SETTINGS_VERSION',
      entityId: record.id ?? record.versionNumber,
      metadata: {
        versionNumber: record.versionNumber,
        previousVersionNumber: current.versionNumber,
        trialDurationDays: record.trialDurationDays,
        gracePeriodDays: record.gracePeriodDays,
        defaultBillingPeriod: record.defaultBillingPeriod,
        commercialRuleConfirmed: record.commercialRuleConfirmed,
        introEligibilityUnit: record.introEligibilityUnit,
        introEligibilityThreshold: record.introEligibilityThreshold,
        paymentRetryMaxAttempts: record.paymentRetryMaxAttempts,
        paymentRetryBackoffHours: record.paymentRetryBackoffHours,
        expiryBehavior: record.expiryBehavior,
        suspensionPolicy: record.suspensionPolicy,
        walletLowBalanceThresholdPaise: record.walletLowBalanceThresholdPaise,
        walletInsufficientBalancePolicy: record.walletInsufficientBalancePolicy,
        effectiveFrom: record.effectiveFrom.toISOString(),
        isActive: record.isActive,
        reason: record.reason,
        requestId: params.requestId ?? null,
      },
    });

    return record;
  });
}
