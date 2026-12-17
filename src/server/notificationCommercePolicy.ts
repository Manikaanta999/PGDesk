import { resolveSubscriptionAccess, type SubscriptionSnapshot } from '../lib/subscriptionPolicy.ts';
import { isEmailChannelAllowedForCategory } from './notificationPolicy.ts';
import {
  DEFAULT_FREE_WHATSAPP_MESSAGES,
  DEFAULT_META_UTILITY_COST_PAISE,
  DEFAULT_PLATFORM_SERVICE_MARGIN_PAISE,
  type WhatsAppSendingRoute,
} from './whatsappBillingConfig.ts';

export type NotificationFunding = 'PLATFORM' | 'OWNER' | 'FREE';
export interface NotificationPricingCandidate {
  id: number;
  organizationId: number | null;
  provider: string;
  channel: string;
  messageCategory: string;
  fundingSource: NotificationFunding;
  unitCostPaise: bigint;
  customerChargePaise: bigint;
  includedAllowancePerMonth: number;
  freeQuotaPerBedPerMonth: number;
  overagePricingConfirmed: boolean;
  effectiveFrom: Date;
  isActive: boolean;
}
export type PricingResolution =
  | { kind: 'RULE'; rule: NotificationPricingCandidate }
  | { kind: 'MISSING' }
  | { kind: 'AMBIGUOUS' };

export const CHARGEABLE_WHATSAPP_CATEGORIES = new Set([
  'RENT_DUE_REMINDER',
  'RENT_OVERDUE_REMINDER',
]);

export function classifyNotificationCategory(input: {
  notificationType: string;
  payload?: { reminderKind?: string | null } | null;
}): string {
  const normalizedType = (input.notificationType || '').trim().toUpperCase();
  if (normalizedType === 'RENT_REMINDER') {
    const kind = (input.payload?.reminderKind || '').trim().toUpperCase();
    if (kind === 'BEFORE_DUE' || kind === 'DUE') return 'RENT_DUE_REMINDER';
    if (kind === 'OVERDUE') return 'RENT_OVERDUE_REMINDER';
    return 'RENT_REMINDER';
  }
  return normalizedType;
}

export function isChargeableHostelCategory(channel: string, messageCategory: string): boolean {
  const normalizedChannel = (channel || '').trim().toUpperCase();
  const normalizedCategory = (messageCategory || '').trim().toUpperCase();
  if (normalizedChannel === 'IN_APP') return false;
  if (normalizedChannel === 'EMAIL') return false;
  if (normalizedChannel === 'WHATSAPP') {
    return normalizedCategory !== 'SUBSCRIPTION_ALERT' && normalizedCategory !== 'AUTH_OTP';
  }
  return false;
}

export function getCandidatePricingCategories(messageCategory: string): string[] {
  const normalized = (messageCategory || '').trim().toUpperCase();
  if (CHARGEABLE_WHATSAPP_CATEGORIES.has(normalized)) {
    return [normalized, 'RENT_REMINDER'];
  }
  if (normalized === 'RENT_REMINDER' || normalized === 'AUTH_OTP' || normalized === 'SUBSCRIPTION_ALERT') {
    return [normalized];
  }
  return [normalized, 'RENT_DUE_REMINDER', 'RENT_REMINDER'];
}

function resolveCandidateSet(
  eligible: NotificationPricingCandidate[],
  organizationId: number
): PricingResolution {
  const scoped = eligible.filter((r) => r.organizationId === organizationId);
  const candidates = scoped.length ? scoped : eligible.filter((r) => r.organizationId === null);
  if (!candidates.length) return { kind: 'MISSING' };
  const latest = Math.max(...candidates.map((r) => r.effectiveFrom.getTime()));
  const versions = candidates.filter((r) => r.effectiveFrom.getTime() === latest);
  if (versions.length !== 1) return { kind: 'AMBIGUOUS' };
  return { kind: 'RULE', rule: versions[0] };
}

export function resolveNotificationPricing(input: {
  rules: NotificationPricingCandidate[];
  organizationId: number;
  provider: string;
  channel: string;
  messageCategory: string;
  at: Date;
}): PricingResolution {
  const normalizedCategory = (input.messageCategory || '').trim().toUpperCase();
  const baseEligible = input.rules.filter(
    (r) =>
      r.isActive &&
      r.provider === input.provider &&
      r.channel === input.channel &&
      r.effectiveFrom.getTime() <= input.at.getTime()
  );
  const exactEligible = baseEligible.filter((r) => r.messageCategory === normalizedCategory);
  const exactResolution = resolveCandidateSet(exactEligible, input.organizationId);
  if (exactResolution.kind !== 'MISSING') {
    return exactResolution;
  }
  if (CHARGEABLE_WHATSAPP_CATEGORIES.has(normalizedCategory)) {
    const legacyEligible = baseEligible.filter((r) => r.messageCategory === 'RENT_REMINDER');
    return resolveCandidateSet(legacyEligible, input.organizationId);
  }
  if (
    input.channel.trim().toUpperCase() === 'WHATSAPP' &&
    normalizedCategory !== 'SUBSCRIPTION_ALERT' &&
    normalizedCategory !== 'AUTH_OTP'
  ) {
    const dueFallback = baseEligible.filter(
      (r) => r.messageCategory === 'RENT_DUE_REMINDER' || r.messageCategory === 'RENT_REMINDER'
    );
    return resolveCandidateSet(dueFallback, input.organizationId);
  }
  return { kind: 'MISSING' };
}

export type DispatchDecision =
  | {
      allowed: true;
      fundingSource: NotificationFunding;
      pricingRuleId: number;
      providerCostPaise: bigint;
      customerChargePaise: bigint;
      billingStatus: 'FREE_QUOTA' | 'PLATFORM_FUNDED' | 'RECORDED' | 'DEDUCTED';
    }
  | {
      allowed: false;
      reason:
        | 'PRICING_MISSING'
        | 'PRICING_AMBIGUOUS'
        | 'OVERAGE_UNCONFIRMED'
        | 'INSUFFICIENT_BALANCE'
        | 'WALLET_UNAVAILABLE'
        | 'EMAIL_CATEGORY_NOT_ALLOWED'
        | 'WHATSAPP_NOT_CONNECTED';
    };

export type CampaignEstimate =
  | {
      kind: 'ESTIMATE';
      estimatedWalletDeductionPaise: bigint;
      providerCostPaise: bigint;
      remainingAfterPaise: bigint;
      canProceed: boolean;
      includedQuantity: number;
    }
  | {
      kind: 'BLOCKED';
      reason:
        | 'PRICING_MISSING'
        | 'PRICING_AMBIGUOUS'
        | 'OVERAGE_UNCONFIRMED'
        | 'EMAIL_CATEGORY_NOT_ALLOWED'
        | 'WHATSAPP_NOT_CONNECTED';
    };

export function paidNotificationSubscriptionAllowed(
  decision: DispatchDecision,
  subscription: SubscriptionSnapshot | null,
  now: Date
): boolean {
  if (!decision.allowed) return false;
  return subscriptionAllowsPaidNotificationCharge(decision.customerChargePaise, subscription, now);
}

export function subscriptionAllowsPaidNotificationCharge(
  chargePaise: bigint,
  subscription: SubscriptionSnapshot | null,
  now: Date
): boolean {
  if (chargePaise <= 0n) return true;
  return subscription ? resolveSubscriptionAccess(subscription, now).accessAllowed : false;
}

/** Preview only: this does not reserve funds or authorize dispatch. */
export function estimateNotificationCampaign(input: {
  resolution: PricingResolution;
  channel: string;
  messageCategory?: string;
  quantity: number;
  usedThisMonth: number;
  bedCount: number;
  availablePaise: bigint;
  whatsappRoute?: WhatsAppSendingRoute;
  envVerifiedAllowancePerMonth?: number;
}): CampaignEstimate {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 10_000) {
    throw new RangeError('quantity must be an integer between 1 and 10000.');
  }
  const normalizedChannel = (input.channel || '').trim().toUpperCase();
  const category = (input.messageCategory ?? '').trim().toUpperCase();
  if (normalizedChannel === 'EMAIL' && category && !isEmailChannelAllowedForCategory('EMAIL', category)) {
    return { kind: 'BLOCKED', reason: 'EMAIL_CATEGORY_NOT_ALLOWED' };
  }
  if (normalizedChannel === 'WHATSAPP' && input.whatsappRoute === 'UNAVAILABLE') {
    return { kind: 'BLOCKED', reason: 'WHATSAPP_NOT_CONNECTED' };
  }
  if (normalizedChannel !== 'WHATSAPP') {
    const chargeable = category ? isChargeableHostelCategory(input.channel, category) : true;
    if (chargeable && input.resolution.kind === 'MISSING') {
      return { kind: 'BLOCKED', reason: 'PRICING_MISSING' };
    }
  }
  if (input.resolution.kind === 'AMBIGUOUS') {
    return { kind: 'BLOCKED', reason: 'PRICING_AMBIGUOUS' };
  }
  let charge = 0n;
  let providerCost = 0n;
  let includedQuantity = 0;
  const unlimitedBalance = 9_223_372_036_854_775_807n;
  for (let index = 0; index < input.quantity; index += 1) {
    const decision = decideNotificationDispatch({
      resolution: input.resolution,
      channel: input.channel,
      messageCategory: input.messageCategory,
      usedThisMonth: input.usedThisMonth + index,
      bedCount: input.bedCount,
      availablePaise: unlimitedBalance,
      whatsappRoute: input.whatsappRoute,
      envVerifiedAllowancePerMonth:
        input.envVerifiedAllowancePerMonth ??
        (normalizedChannel === 'WHATSAPP' ? DEFAULT_FREE_WHATSAPP_MESSAGES : 0),
    });
    if (!decision.allowed) {
      if (
        decision.reason === 'OVERAGE_UNCONFIRMED' ||
        decision.reason === 'PRICING_MISSING' ||
        decision.reason === 'PRICING_AMBIGUOUS' ||
        decision.reason === 'EMAIL_CATEGORY_NOT_ALLOWED' ||
        decision.reason === 'WHATSAPP_NOT_CONNECTED'
      ) {
        return { kind: 'BLOCKED', reason: decision.reason };
      }
      throw new RangeError('Campaign estimate could not be calculated safely.');
    }
    charge += decision.customerChargePaise;
    providerCost += decision.providerCostPaise;
    if (decision.customerChargePaise === 0n) includedQuantity += 1;
    if (charge > unlimitedBalance || providerCost > unlimitedBalance) {
      throw new RangeError('Campaign estimate exceeds the supported amount range.');
    }
  }
  return {
    kind: 'ESTIMATE',
    estimatedWalletDeductionPaise: charge,
    providerCostPaise: providerCost,
    remainingAfterPaise: input.availablePaise - charge,
    canProceed: input.availablePaise >= charge,
    includedQuantity,
  };
}

export function decideNotificationDispatch(input: {
  resolution: PricingResolution;
  channel: string;
  messageCategory?: string;
  usedThisMonth: number;
  bedCount: number;
  availablePaise: bigint;
  whatsappRoute?: WhatsAppSendingRoute;
  envVerifiedAllowancePerMonth?: number;
  platformOperatingCostPaise?: bigint;
}): DispatchDecision {
  const normalizedChannel = (input.channel || '').trim().toUpperCase();
  if (normalizedChannel === 'IN_APP') {
    return {
      allowed: true,
      fundingSource: 'FREE',
      pricingRuleId: 0,
      providerCostPaise: 0n,
      customerChargePaise: 0n,
      billingStatus: 'FREE_QUOTA',
    };
  }
  const category = (input.messageCategory ?? '').trim().toUpperCase();
  if (normalizedChannel === 'EMAIL' && category && !isEmailChannelAllowedForCategory('EMAIL', category)) {
    return { allowed: false, reason: 'EMAIL_CATEGORY_NOT_ALLOWED' };
  }
  if (normalizedChannel === 'WHATSAPP' && category === 'SUBSCRIPTION_ALERT') {
    const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
    const providerCost =
      rule && rule.unitCostPaise >= 0n
        ? rule.unitCostPaise
        : input.platformOperatingCostPaise && input.platformOperatingCostPaise >= 0n
          ? input.platformOperatingCostPaise
          : 0n;
    return {
      allowed: true,
      fundingSource: 'PLATFORM',
      pricingRuleId: rule?.id ?? 0,
      providerCostPaise: providerCost,
      customerChargePaise: 0n,
      billingStatus: 'PLATFORM_FUNDED',
    };
  }

  if (normalizedChannel === 'WHATSAPP') {
    if (input.whatsappRoute === 'UNAVAILABLE') {
      return { allowed: false, reason: 'WHATSAPP_NOT_CONNECTED' };
    }
    if (input.resolution.kind === 'AMBIGUOUS') {
      return { allowed: false, reason: 'PRICING_AMBIGUOUS' };
    }

    const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
    if (rule && (rule.unitCostPaise < 0n || rule.customerChargePaise < 0n)) {
      return { allowed: false, reason: 'PRICING_MISSING' };
    }
    if (rule && rule.fundingSource === 'FREE') {
      return {
        allowed: true,
        fundingSource: 'FREE',
        pricingRuleId: rule.id,
        providerCostPaise: rule.unitCostPaise,
        customerChargePaise: 0n,
        billingStatus: 'RECORDED',
      };
    }
    if (rule && rule.fundingSource === 'PLATFORM') {
      return {
        allowed: true,
        fundingSource: 'PLATFORM',
        pricingRuleId: rule.id,
        providerCostPaise: rule.unitCostPaise,
        customerChargePaise: 0n,
        billingStatus: 'PLATFORM_FUNDED',
      };
    }

    const defaultProviderCost = DEFAULT_META_UTILITY_COST_PAISE;
    const defaultCustomerCharge =
      DEFAULT_META_UTILITY_COST_PAISE + DEFAULT_PLATFORM_SERVICE_MARGIN_PAISE;
    const unitCostPaise = rule ? rule.unitCostPaise : defaultProviderCost;
    const customerChargePaise = rule
      ? rule.customerChargePaise > 0n
        ? rule.customerChargePaise
        : defaultCustomerCharge
      : defaultCustomerCharge;

    const ruleIncluded = rule
      ? rule.includedAllowancePerMonth + rule.freeQuotaPerBedPerMonth * input.bedCount
      : 0;
    const envIncluded = Math.max(
      0,
      input.envVerifiedAllowancePerMonth ?? DEFAULT_FREE_WHATSAPP_MESSAGES
    );
    const included = ruleIncluded > 0 ? ruleIncluded : envIncluded;

    if (input.usedThisMonth < included) {
      return {
        allowed: true,
        fundingSource: 'OWNER',
        pricingRuleId: rule?.id ?? 0,
        providerCostPaise: unitCostPaise,
        customerChargePaise: 0n,
        billingStatus: 'FREE_QUOTA',
      };
    }

    if (rule && !rule.overagePricingConfirmed) {
      return { allowed: false, reason: 'OVERAGE_UNCONFIRMED' };
    }
    if (input.availablePaise < customerChargePaise || input.availablePaise <= 0n) {
      return { allowed: false, reason: 'INSUFFICIENT_BALANCE' };
    }
    return {
      allowed: true,
      fundingSource: 'OWNER',
      pricingRuleId: rule?.id ?? 0,
      providerCostPaise: unitCostPaise,
      customerChargePaise,
      billingStatus: 'DEDUCTED',
    };
  }

  if (category && !isChargeableHostelCategory(normalizedChannel, category)) {
    const rule = input.resolution.kind === 'RULE' ? input.resolution.rule : null;
    const providerCost = rule && rule.unitCostPaise >= 0n ? rule.unitCostPaise : 0n;
    const fundingSource: NotificationFunding = rule?.fundingSource === 'FREE' ? 'FREE' : 'PLATFORM';
    return {
      allowed: true,
      fundingSource,
      pricingRuleId: rule?.id ?? 0,
      providerCostPaise: providerCost,
      customerChargePaise: 0n,
      billingStatus: fundingSource === 'FREE' ? 'RECORDED' : 'PLATFORM_FUNDED',
    };
  }
  if (input.resolution.kind === 'MISSING') return { allowed: false, reason: 'PRICING_MISSING' };
  if (input.resolution.kind === 'AMBIGUOUS') return { allowed: false, reason: 'PRICING_AMBIGUOUS' };
  const rule = input.resolution.rule;
  if (rule.unitCostPaise < 0n || rule.customerChargePaise < 0n) {
    return { allowed: false, reason: 'PRICING_MISSING' };
  }
  if (rule.fundingSource === 'FREE') {
    return {
      allowed: true,
      fundingSource: 'FREE',
      pricingRuleId: rule.id,
      providerCostPaise: rule.unitCostPaise,
      customerChargePaise: 0n,
      billingStatus: 'RECORDED',
    };
  }
  if (rule.fundingSource === 'PLATFORM') {
    return {
      allowed: true,
      fundingSource: 'PLATFORM',
      pricingRuleId: rule.id,
      providerCostPaise: rule.unitCostPaise,
      customerChargePaise: 0n,
      billingStatus: 'PLATFORM_FUNDED',
    };
  }
  const ruleIncluded = rule.includedAllowancePerMonth + rule.freeQuotaPerBedPerMonth * input.bedCount;
  const envIncluded = Math.max(0, input.envVerifiedAllowancePerMonth ?? 0);
  const included = ruleIncluded > 0 ? ruleIncluded : envIncluded;
  if (input.usedThisMonth < included) {
    return {
      allowed: true,
      fundingSource: 'OWNER',
      pricingRuleId: rule.id,
      providerCostPaise: rule.unitCostPaise,
      customerChargePaise: 0n,
      billingStatus: 'FREE_QUOTA',
    };
  }
  if (rule.customerChargePaise === 0n) {
    return {
      allowed: true,
      fundingSource: 'OWNER',
      pricingRuleId: rule.id,
      providerCostPaise: rule.unitCostPaise,
      customerChargePaise: 0n,
      billingStatus: 'RECORDED',
    };
  }
  if (!rule.overagePricingConfirmed) return { allowed: false, reason: 'OVERAGE_UNCONFIRMED' };
  if (input.availablePaise < rule.customerChargePaise) {
    return { allowed: false, reason: 'INSUFFICIENT_BALANCE' };
  }
  return {
    allowed: true,
    fundingSource: 'OWNER',
    pricingRuleId: rule.id,
    providerCostPaise: rule.unitCostPaise,
    customerChargePaise: rule.customerChargePaise,
    billingStatus: 'DEDUCTED',
  };
}
