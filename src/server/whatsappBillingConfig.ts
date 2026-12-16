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
export const DEFAULT_VERIFIED_FREE_ALLOWANCE_PER_MONTH = 0;

export const RESEND_FREE_TIER_LIMITS = {
  monthlyCap: 3_000,
  dailyCapUtc: 100,
  scopeNote:
    'Resend Free supports up to 3,000 emails/month and 100 emails/day (UTC midnight reset, multi-recipient emails count per address). Reserved exclusively for essential auth, OTP, invitation, password-reset, and account security alerts.',
} as const;

export const META_WHATSAPP_ALLOWANCE_FACT =
  'Meta provides 1,000 free monthly Service messages per WABA phone number for customer-initiated replies inside a 24h window. Utility templates (rent due/overdue reminders) are billed by Meta from the first delivered message (~₹0.115 + 18% GST = ~₹0.14 in India) unless an account carries a verified free allowance or Free Entry Point.';

export type WhatsAppSendingRoute = 'OWNER_WABA' | 'PLATFORM_FALLBACK' | 'UNAVAILABLE';
export type WhatsAppMetaBillingOwner = 'HOSTEL_WABA' | 'PGMANTRA_PLATFORM' | 'NONE';

export interface WhatsAppBillingRuntimeConfig {
  metaUtilityCostPaise: bigint;
  platformServiceMarginPaise: bigint;
  verifiedFreeAllowancePerMonth: number;
  platformFallbackAvailable: boolean;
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

export function resolveWhatsAppBillingConfig(
  environment: WhatsAppEnvironment = process.env
): WhatsAppBillingRuntimeConfig {
  const metaConfig = resolveMetaWhatsAppPlatformConfig(environment);
  return {
    metaUtilityCostPaise: parseNonNegativeBigIntEnv(
      environment.WHATSAPP_META_UTILITY_COST_PAISE,
      DEFAULT_META_UTILITY_COST_PAISE
    ),
    platformServiceMarginPaise: parseNonNegativeBigIntEnv(
      environment.WHATSAPP_PLATFORM_MARGIN_PAISE,
      DEFAULT_PLATFORM_SERVICE_MARGIN_PAISE
    ),
    verifiedFreeAllowancePerMonth: parseNonNegativeIntEnv(
      environment.WHATSAPP_VERIFIED_FREE_ALLOWANCE_PER_MONTH,
      DEFAULT_VERIFIED_FREE_ALLOWANCE_PER_MONTH
    ),
    platformFallbackAvailable: metaConfig.platformFallbackAvailable,
  };
}

export function resolveWhatsAppSendingRoute(input: {
  orgConfig: Pick<OrganizationWhatsAppSenderRecord, 'status' | 'usePlatformFallback'> | null;
  platformFallbackAvailable: boolean;
}): WhatsAppSendingRoute {
  if (input.orgConfig && input.orgConfig.status === 'CONNECTED') {
    return 'OWNER_WABA';
  }
  if (input.orgConfig && input.orgConfig.usePlatformFallback === false) {
    return 'UNAVAILABLE';
  }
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
  const envAllowance = Math.max(0, input.verifiedEnvAllowancePerMonth ?? 0);
  if (envAllowance > 0) {
    return { freeAllowance: envAllowance, allowanceSource: 'ENV_VERIFIED' };
  }
  return { freeAllowance: 0, allowanceSource: 'NONE' };
}

export interface WhatsAppBillingBreakdown {
  sendingRoute: WhatsAppSendingRoute;
  metaBillingOwner: WhatsAppMetaBillingOwner;
  freeAllowance: number;
  allowanceSource: 'OWNER_WABA_DIRECT' | 'RULE' | 'ENV_VERIFIED' | 'NONE';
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
  const usedThisMonth = Math.max(0, Math.trunc(input.usedThisMonth));

  if (input.route === 'OWNER_WABA') {
    return {
      sendingRoute: 'OWNER_WABA',
      metaBillingOwner: 'HOSTEL_WABA',
      freeAllowance: 0,
      allowanceSource: 'OWNER_WABA_DIRECT',
      messagesUsed: 0,
      remainingFreeMessages: 0,
      paidMessages: 0,
      metaUnitCostPaise: '0',
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: '0',
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        'Your hostel sends through your own connected WhatsApp Business Account. Meta bills your WABA directly (PGMantra wallet charge: ₹0.00, service margin: ₹0.00). Meta’s 1,000 free monthly replies apply only to Service messages inside a 24h customer window; Utility templates follow Meta’s India rates.',
    };
  }

  if (input.route === 'UNAVAILABLE') {
    return {
      sendingRoute: 'UNAVAILABLE',
      metaBillingOwner: 'NONE',
      freeAllowance: 0,
      allowanceSource: 'NONE',
      messagesUsed: usedThisMonth,
      remainingFreeMessages: 0,
      paidMessages: 0,
      metaUnitCostPaise: '0',
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: '0',
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        'WhatsApp is not connected for this organization and platform fallback is unavailable or disabled. Connect your WhatsApp Business number or enable platform fallback to send reminders.',
    };
  }

  if (!input.chargeableCategory) {
    const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
    const metaUnit = rule ? (rule.unitCostPaise > 0n ? rule.unitCostPaise : 0n) : 0n;
    const totalMetaCost = metaUnit * BigInt(quantity);
    return {
      sendingRoute: 'PLATFORM_FALLBACK',
      metaBillingOwner: 'PGMANTRA_PLATFORM',
      freeAllowance: 0,
      allowanceSource: 'NONE',
      messagesUsed: usedThisMonth,
      remainingFreeMessages: 0,
      paidMessages: 0,
      metaUnitCostPaise: String(metaUnit),
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: String(totalMetaCost),
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        'This WhatsApp notification category is non-chargeable to your hostel wallet (₹0.00 wallet deduction, ₹0.00 service margin).',
    };
  }

  const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
  if (rule && (rule.fundingSource === 'FREE' || rule.fundingSource === 'PLATFORM')) {
    const metaUnit = rule.unitCostPaise > 0n ? rule.unitCostPaise : 0n;
    return {
      sendingRoute: 'PLATFORM_FALLBACK',
      metaBillingOwner: 'PGMANTRA_PLATFORM',
      freeAllowance: 0,
      allowanceSource: 'RULE',
      messagesUsed: usedThisMonth,
      remainingFreeMessages: 0,
      paidMessages: 0,
      metaUnitCostPaise: String(metaUnit),
      serviceMarginUnitPaise: '0',
      customerUnitChargePaise: '0',
      metaCostPaise: String(metaUnit * BigInt(quantity)),
      serviceMarginPaise: '0',
      totalWalletChargePaise: '0',
      explanation:
        rule.fundingSource === 'PLATFORM'
          ? 'Platform-funded promotional WhatsApp allowance covers these reminders (₹0.00 wallet charge).'
          : 'Configured free pricing rule covers these reminders (₹0.00 wallet charge).',
    };
  }

  const { freeAllowance, allowanceSource } = resolveEffectiveWhatsAppMonthlyAllowance({
    ruleIncludedAllowancePerMonth: rule?.includedAllowancePerMonth,
    ruleFreeQuotaPerBedPerMonth: rule?.freeQuotaPerBedPerMonth,
    bedCount: input.bedCount,
    verifiedEnvAllowancePerMonth: config.verifiedFreeAllowancePerMonth,
  });

  const remainingFreeBefore = Math.max(0, freeAllowance - usedThisMonth);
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
    messagesUsed: usedThisMonth,
    remainingFreeMessages: remainingFreeBefore,
    paidMessages,
    metaUnitCostPaise: String(metaUnit),
    serviceMarginUnitPaise: String(marginUnit),
    customerUnitChargePaise: String(customerUnit),
    metaCostPaise: String(metaCost),
    serviceMarginPaise: String(marginTotal),
    totalWalletChargePaise: String(walletTotal),
    explanation:
      freeAllowance > 0
        ? `PGMantra Platform Fallback is active with ${freeAllowance} verified free monthly reminder(s). After free quota exhaustion, delivered rent reminders are billed at Meta cost (${metaUnit} paise) + PGMantra service margin (${marginUnit} paise) = ${customerUnit} paise per message.`
        : `PGMantra Platform Fallback is active. Meta bills Utility templates from message #1 (1,000 free monthly replies on Meta apply to Service messages only). Delivered rent reminders debit Meta cost (${metaUnit} paise) + PGMantra service margin (${marginUnit} paise) = ${customerUnit} paise per message.`,
  };
}
