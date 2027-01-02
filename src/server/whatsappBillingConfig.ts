import type { PricingResolution } from './notificationCommercePolicy.ts';
import {
  resolveMetaWhatsAppPlatformConfig,
  type OrganizationWhatsAppSenderRecord,
  type WhatsAppEnvironment,
} from './whatsappCloudApi.ts';

/**
 * India Meta WhatsApp Cloud API per-delivered-message rates (effective 2025/2026):
 * - Marketing template: ₹0.8631 excl. GST
 * - Utility template: ₹0.115 excl. GST (~₹0.1357 incl. 18% GST -> 14 paise conservative cost basis)
 * - Authentication template: ₹0.115 excl. GST
 * - Service conversations (free-form replies inside 24h customer window):
 *   1,000 free per WABA phone number/month; Utility templates are billed from message #1.
 */
export const DEFAULT_META_UTILITY_COST_PAISE = 14n;
export const DEFAULT_PLATFORM_SERVICE_MARGIN_PAISE = 0n;
export const DEFAULT_FREE_WHATSAPP_MESSAGES = 150;
export const DEFAULT_VERIFIED_FREE_ALLOWANCE_PER_MONTH = DEFAULT_FREE_WHATSAPP_MESSAGES;
export const WHATSAPP_QUOTA_TIMEZONE = 'Asia/Kolkata';

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export const FREE_QUOTA_EXHAUSTED_MESSAGE =
  'Your 150 monthly free WhatsApp messages limit is over. Recharge your wallet to keep sending WhatsApp messages, or wait until the next monthly reset on the 1st (IST).';

export const RESEND_FREE_TIER_LIMITS = {
  monthlyCap: 3_000,
  dailyCapUtc: 100,
  scopeNote:
    'Resend Free supports up to 3,000 emails/month and 100 emails/day (UTC midnight reset, multi-recipient emails count per address). Reserved exclusively for essential auth, OTP, invitation, password-reset, and account security alerts.',
} as const;

export const META_WHATSAPP_ALLOWANCE_FACT =
  'PGMantra sends all hostel WhatsApp reminders, payment receipts, and tenant alerts centrally through PGMantra’s WhatsApp Cloud API sender. Every organization receives 150 free WhatsApp messages every calendar month (resets on the 1st at 12:00 AM IST; unused messages do not carry over). Additional messages in the same month are billed from your notification wallet.';

export type WhatsAppSendingRoute = 'PLATFORM_FALLBACK' | 'UNAVAILABLE';
export type WhatsAppMetaBillingOwner = 'PGMANTRA_PLATFORM' | 'NONE';

export interface MonthlyQuotaWindow {
  timezone: typeof WHATSAPP_QUOTA_TIMEZONE;
  periodKey: string;
  monthStart: Date;
  nextResetAt: Date;
}

/** Returns exact [monthStart, nextResetAt) calendar-month bounds in Asia/Kolkata (IST, UTC+05:30). */
export function getMonthlyQuotaWindow(at: Date = new Date()): MonthlyQuotaWindow {
  const istShifted = new Date(at.getTime() + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const monthIndex = istShifted.getUTCMonth();
  const monthStart = new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0, 0) - IST_OFFSET_MS);
  const nextResetAt = new Date(Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0) - IST_OFFSET_MS);
  const periodKey = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  return {
    timezone: WHATSAPP_QUOTA_TIMEZONE,
    periodKey,
    monthStart,
    nextResetAt,
  };
}

export interface WhatsAppBillingRuntimeConfig {
  metaUtilityCostPaise: bigint;
  platformServiceMarginPaise: bigint;
  verifiedFreeAllowancePerMonth: number;
  freeMessagesTotal: number;
  platformFallbackAvailable: boolean;
}

export interface FreeMessagesStatus {
  free_messages_total: number;
  free_messages_used: number;
  free_messages_remaining: number;
  free_quota_period: string;
  free_quota_timezone: typeof WHATSAPP_QUOTA_TIMEZONE;
  free_quota_resets_at: string;
  freeMessagesTotal: number;
  freeMessagesUsed: number;
  freeMessagesRemaining: number;
  freeQuotaExhausted: boolean;
  freeQuotaPeriod: string;
  freeQuotaTimezone: typeof WHATSAPP_QUOTA_TIMEZONE;
  freeQuotaResetsAt: string;
}

export function buildFreeMessagesStatus(
  usedCount: number,
  freeTotal = DEFAULT_FREE_WHATSAPP_MESSAGES,
  at: Date = new Date()
): FreeMessagesStatus {
  const safeTotal = Math.max(0, Math.trunc(freeTotal));
  const safeUsed = Math.min(safeTotal, Math.max(0, Math.trunc(usedCount)));
  const remaining = Math.max(0, safeTotal - safeUsed);
  const window = getMonthlyQuotaWindow(at);
  const resetsAtIso = window.nextResetAt.toISOString();
  return {
    free_messages_total: safeTotal,
    free_messages_used: safeUsed,
    free_messages_remaining: remaining,
    free_quota_period: window.periodKey,
    free_quota_timezone: window.timezone,
    free_quota_resets_at: resetsAtIso,
    freeMessagesTotal: safeTotal,
    freeMessagesUsed: safeUsed,
    freeMessagesRemaining: remaining,
    freeQuotaExhausted: remaining === 0,
    freeQuotaPeriod: window.periodKey,
    freeQuotaTimezone: window.timezone,
    freeQuotaResetsAt: resetsAtIso,
  };
}

function parseNonNegativeBigIntEnv(raw: string | undefined, fallback: bigint): bigint {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (!/^\d{1,12}$/.test(trimmed)) return fallback;
  const value = BigInt(trimmed);
  return value >= 0n ? value : fallback;
}

function parseNonNegativeIntEnv(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (!/^\d{1,7}$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export function resolveWhatsAppUnitPricePaise(environment: WhatsAppEnvironment = process.env): number {
  const unit = parseNonNegativeBigIntEnv(
    environment.WHATSAPP_UNIT_PRICE_PAISE ?? environment.WHATSAPP_META_UTILITY_COST_PAISE,
    DEFAULT_META_UTILITY_COST_PAISE
  );
  const margin = parseNonNegativeBigIntEnv(
    environment.WHATSAPP_PLATFORM_MARGIN_PAISE,
    DEFAULT_PLATFORM_SERVICE_MARGIN_PAISE
  );
  return Number(unit + margin);
}

export function resolveWhatsAppTrialCredits(environment: WhatsAppEnvironment = process.env): number {
  return parseNonNegativeIntEnv(environment.WHATSAPP_TRIAL_CREDITS, 0);
}

export function resolveWhatsAppBillingConfig(
  environment: WhatsAppEnvironment = process.env
): WhatsAppBillingRuntimeConfig {
  const metaConfig = resolveMetaWhatsAppPlatformConfig(environment);
  const configuredFree = parseNonNegativeIntEnv(
    environment.WHATSAPP_FREE_ALLOWANCE ?? environment.WHATSAPP_VERIFIED_FREE_ALLOWANCE_PER_MONTH,
    DEFAULT_FREE_WHATSAPP_MESSAGES
  );
  return {
    metaUtilityCostPaise: parseNonNegativeBigIntEnv(
      environment.WHATSAPP_UNIT_PRICE_PAISE ?? environment.WHATSAPP_META_UTILITY_COST_PAISE,
      DEFAULT_META_UTILITY_COST_PAISE
    ),
    platformServiceMarginPaise: parseNonNegativeBigIntEnv(
      environment.WHATSAPP_PLATFORM_MARGIN_PAISE,
      DEFAULT_PLATFORM_SERVICE_MARGIN_PAISE
    ),
    verifiedFreeAllowancePerMonth: configuredFree,
    freeMessagesTotal: configuredFree,
    platformFallbackAvailable: metaConfig.platformFallbackAvailable,
  };
}

export function resolveWhatsAppSendingRoute(input: {
  orgConfig?: Pick<OrganizationWhatsAppSenderRecord, 'status' | 'usePlatformFallback'> | null;
  platformFallbackAvailable: boolean;
}): WhatsAppSendingRoute {
  return input.platformFallbackAvailable ? 'PLATFORM_FALLBACK' : 'UNAVAILABLE';
}

export function resolveEffectiveWhatsAppMonthlyAllowance(input: {
  ruleIncludedAllowancePerMonth?: number;
  ruleFreeQuotaPerBedPerMonth?: number;
  bedCount: number;
  verifiedEnvAllowancePerMonth?: number;
}): { freeAllowance: number; allowanceSource: 'RULE' | 'ENV_VERIFIED' | 'NONE' } {
  const ruleAllowance =
    Math.max(0, input.ruleIncludedAllowancePerMonth ?? 0) +
    Math.max(0, input.ruleFreeQuotaPerBedPerMonth ?? 0) * Math.max(0, input.bedCount);
  if (ruleAllowance > 0) {
    return { freeAllowance: ruleAllowance, allowanceSource: 'RULE' };
  }
  const envAllowance = Math.max(
    0,
    input.verifiedEnvAllowancePerMonth ?? DEFAULT_FREE_WHATSAPP_MESSAGES
  );
  if (envAllowance > 0) {
    return { freeAllowance: envAllowance, allowanceSource: 'ENV_VERIFIED' };
  }
  return { freeAllowance: 0, allowanceSource: 'NONE' };
}

export interface WhatsAppBillingBreakdown {
  sendingRoute: WhatsAppSendingRoute;
  metaBillingOwner: WhatsAppMetaBillingOwner;
  freeAllowance: number;
  allowanceSource: 'RULE' | 'ENV_VERIFIED' | 'NONE';
  messagesUsed: number;
  remainingFreeMessages: number;
  paidMessages: number;
  metaUnitCostPaise: string;
  serviceMarginUnitPaise: string;
  customerUnitChargePaise: string;
  metaCostPaise: string;
  serviceMarginPaise: string;
  totalWalletChargePaise: string;
  explanation: string;
}

export function calculateWhatsAppBillingBreakdown(input: {
  route: WhatsAppSendingRoute;
  chargeableCategory: boolean;
  quantity: number;
  usedThisMonth: number;
  bedCount: number;
  resolution: PricingResolution;
  runtimeConfig?: WhatsAppBillingRuntimeConfig;
}): WhatsAppBillingBreakdown {
  const config = input.runtimeConfig ?? resolveWhatsAppBillingConfig();
  const quantity = Math.max(0, Math.trunc(input.quantity));
  const usedTotal = Math.max(0, Math.trunc(input.usedThisMonth));

  if (input.route === 'UNAVAILABLE') {
    return {
      sendingRoute: 'UNAVAILABLE',
      metaBillingOwner: 'NONE',
      freeAllowance: config.freeMessagesTotal,
      allowanceSource: config.freeMessagesTotal > 0 ? 'ENV_VERIFIED' : 'NONE',
      messagesUsed: usedTotal,
      remainingFreeMessages: Math.max(0, config.freeMessagesTotal - usedTotal),
      paidMessages: 0,
      metaUnitCostPaise: '0',
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: '0',
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        'PGMantra Central WhatsApp Cloud API credentials are not configured yet on the server.',
    };
  }

  const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
  if (!input.chargeableCategory) {
    const metaUnit = rule ? (rule.unitCostPaise > 0n ? rule.unitCostPaise : 0n) : 0n;
    const totalMetaCost = metaUnit * BigInt(quantity);
    return {
      sendingRoute: 'PLATFORM_FALLBACK',
      metaBillingOwner: 'PGMANTRA_PLATFORM',
      freeAllowance: config.freeMessagesTotal,
      allowanceSource: config.freeMessagesTotal > 0 ? 'ENV_VERIFIED' : 'NONE',
      messagesUsed: usedTotal,
      remainingFreeMessages: Math.max(0, config.freeMessagesTotal - usedTotal),
      paidMessages: 0,
      metaUnitCostPaise: String(metaUnit),
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: String(totalMetaCost),
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        'Platform subscription alerts are funded by PGMantra with zero deduction from your hostel wallet.',
    };
  }

  if (rule && (rule.fundingSource === 'FREE' || rule.fundingSource === 'PLATFORM')) {
    const metaUnit = rule.unitCostPaise > 0n ? rule.unitCostPaise : 0n;
    return {
      sendingRoute: 'PLATFORM_FALLBACK',
      metaBillingOwner: 'PGMANTRA_PLATFORM',
      freeAllowance: config.freeMessagesTotal,
      allowanceSource: 'RULE',
      messagesUsed: usedTotal,
      remainingFreeMessages: Math.max(0, config.freeMessagesTotal - usedTotal),
      paidMessages: 0,
      metaUnitCostPaise: String(metaUnit),
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: String(metaUnit * BigInt(quantity)),
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        rule.fundingSource === 'PLATFORM'
          ? 'Platform-funded WhatsApp allowance covers these messages (₹0.00 wallet charge).'
          : 'Configured free pricing rule covers these messages (₹0.00 wallet charge).',
    };
  }

  const { freeAllowance, allowanceSource } = resolveEffectiveWhatsAppMonthlyAllowance({
    ruleIncludedAllowancePerMonth: rule?.includedAllowancePerMonth,
    ruleFreeQuotaPerBedPerMonth: rule?.freeQuotaPerBedPerMonth,
    bedCount: input.bedCount,
    verifiedEnvAllowancePerMonth: config.verifiedFreeAllowancePerMonth,
  });

  const remainingFreeBefore = Math.max(0, freeAllowance - usedTotal);
  const coveredByAllowance = Math.min(quantity, remainingFreeBefore);
  const paidMessages = Math.max(0, quantity - coveredByAllowance);

  const metaUnit = rule ? rule.unitCostPaise : config.metaUtilityCostPaise;
  const customerUnit = rule
    ? rule.customerChargePaise
    : config.metaUtilityCostPaise + config.platformServiceMarginPaise;
  const marginUnit = customerUnit > metaUnit ? customerUnit - metaUnit : 0n;

  const metaCost = metaUnit * BigInt(paidMessages);
  const marginTotal = marginUnit * BigInt(paidMessages);
  const walletTotal = customerUnit * BigInt(paidMessages);

  return {
    sendingRoute: 'PLATFORM_FALLBACK',
    metaBillingOwner: 'PGMANTRA_PLATFORM',
    freeAllowance,
    allowanceSource,
    messagesUsed: usedTotal,
    remainingFreeMessages: remainingFreeBefore,
    paidMessages,
    metaUnitCostPaise: String(metaUnit),
    serviceMarginUnitPaise: String(marginUnit),
    customerUnitChargePaise: String(customerUnit),
    metaCostPaise: String(metaCost),
    serviceMarginPaise: String(marginTotal),
    totalWalletChargePaise: String(walletTotal),
    explanation:
      remainingFreeBefore > 0
        ? `PGMantra Central WhatsApp Sender is active. You have ${remainingFreeBefore} of ${freeAllowance} monthly free WhatsApp message(s) remaining this month (IST); once used up this month, messages debit ${customerUnit} paise/message from your wallet until next month’s reset.`
        : `Your ${freeAllowance} monthly free WhatsApp messages limit is over for this month (resets on the 1st, IST). Outbound WhatsApp messages debit ${customerUnit} paise/message from your notification wallet; keep a positive balance to avoid pauses.`,
  };
}
