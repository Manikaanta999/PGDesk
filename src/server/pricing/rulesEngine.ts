import { checkedNumber, roundRatioHalfUp } from './annualDiscount.ts';
import { calculateTaxPaise, validateTaxConfiguration } from './tax.ts';
import type { PricingOffer, TaxConfiguration, WhatsAppUsage } from './types.ts';
import { assertSafeNonNegativeInteger, assertValidIsoDate } from './validation.ts';
import type { CouponEvaluationResult, CouponSnapshot } from '../coupons/couponPolicy.ts';

export type BillingPeriod = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'CUSTOM';
export type PricingRuleScope =
  | 'GLOBAL_DEFAULT'
  | 'PLAN_SPECIFIC'
  | 'NEW_ORG'
  | 'EXISTING_ORG'
  | 'GLOBAL_PROMOTIONAL'
  | 'ORG_PROMOTIONAL'
  | 'ORG_OVERRIDE'
  | 'CUSTOM_NEGOTIATED';
export type PricingModel = 'PER_BED_PLUS_PLATFORM' | 'FLAT_RATE' | 'TIERED' | 'CUSTOM';
export type IntroEligibilityUnit = 'NONE' | 'ORGANIZATIONS' | 'BEDS' | 'TENANTS';
export type PricingRuleStatus = 'DRAFT' | 'PUBLISHED' | 'RETIRED';
export type OrganizationAssignmentType = 'ORG_OVERRIDE' | 'CUSTOM_NEGOTIATED' | 'ORG_PROMOTIONAL';

export interface PricingRuleRecord {
  ruleId: string;
  name: string;
  description: string;
  scope: PricingRuleScope;
  pricingModel: PricingModel;
  offer: PricingOffer | null;
  planTier: string | null;
  billingPeriod: BillingPeriod;
  customBillingMonths: number | null;
  perBedChargePaise: number;
  fixedPlatformChargePaise: number;
  additionalPropertyChargePaise: number;
  minimumMonthlyPaise: number;
  annualDiscountBasisPoints: number;
  gstRateBasisPoints: number;
  gstEnabled: boolean;
  minBedCount: number | null;
  maxBedCount: number | null;
  minTenantCount: number | null;
  maxTenantCount: number | null;
  introEligibilityUnit: IntroEligibilityUnit;
  introEligibilityThreshold: number | null;
  firstYearEligible: boolean;
  renewalEligible: boolean;
  introductoryEligible: boolean;
  commercialRuleConfirmed: boolean;
  priority: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: PricingRuleStatus;
  revision: number;
  replacesRuleId: string | null;
}

export interface OrganizationPricingAssignmentRecord {
  id: number;
  organizationId: number;
  ruleId: string;
  assignmentType: OrganizationAssignmentType;
  customPerBedPaise: number | null;
  customFixedPlatformPaise: number | null;
  customMinimumMonthlyPaise: number | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  priceLockUntil: Date | null;
  isActive: boolean;
  reason: string;
}

export interface PricingResolutionContext {
  organizationId: number;
  planTier?: string | null;
  isNewOrganization: boolean;
  isRenewal: boolean;
  isFirstYear: boolean;
  propertyCount: number;
  billableBedCount: number;
  activeTenantCount: number;
  eligibleOrganizationOrdinal?: number | null;
  effectiveDate: string;
  now?: Date;
}

export interface CandidateEvaluation {
  ruleId: string;
  name: string;
  scope: PricingRuleScope;
  precedenceTier: number;
  priority: number;
  effectiveFrom: string;
  matched: boolean;
  rejectionReasons: string[];
}

export interface PricingResolutionResult {
  selectedRule: PricingRuleRecord;
  selectedAssignment: OrganizationPricingAssignmentRecord | null;
  precedenceTier: number;
  reason: string;
  evaluatedCandidates: CandidateEvaluation[];
}

export class PricingRuleResolutionError extends Error {
  readonly code: string;
  readonly evaluatedCandidates: CandidateEvaluation[];

  constructor(code: string, message: string, evaluatedCandidates: CandidateEvaluation[] = []) {
    super(message);
    this.name = 'PricingRuleResolutionError';
    this.code = code;
    this.evaluatedCandidates = evaluatedCandidates;
  }
}

export type SubscriptionQuoteLineType =
  | 'PLATFORM_CHARGE'
  | 'ADDITIONAL_PROPERTY'
  | 'BILLABLE_BEDS'
  | 'MINIMUM_BILL_ADJUSTMENT'
  | 'ANNUAL_DISCOUNT'
  | 'COUPON_DISCOUNT'
  | 'WHATSAPP_UTILITY'
  | 'WHATSAPP_MARKETING'
  | 'TAX';

export interface SubscriptionQuoteLineItem {
  type: SubscriptionQuoteLineType;
  description: string;
  quantity: number;
  unitAmountPaise: number;
  amountPaise: number;
}

export interface PricingRuleSnapshot {
  readonly schemaVersion: 1;
  readonly ruleId: string;
  readonly revision: number;
  readonly ruleName: string;
  readonly scope: PricingRuleScope;
  readonly pricingModel: PricingModel;
  readonly billingPeriod: BillingPeriod;
  readonly billingMonths: number;
  readonly commercialRuleConfirmed: boolean;
  readonly confirmationStatus: 'CONFIRMED' | 'AWAITING_CONFIRMATION';
  readonly introEligibilityUnit: IntroEligibilityUnit;
  readonly introEligibilityThreshold: number | null;
  readonly effectiveDate: string;
  readonly propertyCount: number;
  readonly billableBedCount: number;
  readonly rates: {
    readonly perBedChargePaise: number;
    readonly fixedPlatformChargePaise: number;
    readonly additionalPropertyChargePaise: number;
    readonly minimumMonthlyPaise: number;
    readonly annualDiscountBasisPoints: number;
    readonly gstEnabled: boolean;
    readonly gstRateBasisPoints: number;
  };
  readonly assignmentOverrideApplied: boolean;
  readonly assignmentId: number | null;
  readonly resolutionReason: string;
  readonly couponSnapshot: CouponSnapshot | null;
}

export interface SubscriptionQuoteInput {
  rule: PricingRuleRecord;
  assignment?: OrganizationPricingAssignmentRecord | null;
  propertyCount: number;
  billableBedCount: number;
  billingPeriod?: BillingPeriod;
  customBillingMonths?: number | null;
  effectiveDate: string;
  tax?: TaxConfiguration;
  coupon?: CouponEvaluationResult | null;
  whatsappUsage?: WhatsAppUsage;
  whatsappRatesPaise?: {
    utilityPerMessagePaise: number;
    marketingPerMessagePaise: number;
  };
  resolutionReason?: string;
}

export interface SubscriptionQuoteResult {
  ruleId: string;
  ruleName: string;
  scope: PricingRuleScope;
  commercialRuleConfirmed: boolean;
  confirmationStatus: 'CONFIRMED' | 'AWAITING_CONFIRMATION';
  billingPeriod: BillingPeriod;
  billingMonths: number;
  effectiveDate: string;
  propertyCount: number;
  billableBedCount: number;
  perBedAmountPaise: number;
  fixedPlatformAmountPaise: number;
  additionalPropertyAmountPaise: number;
  rawSubscriptionPaise: number;
  minimumPeriodChargePaise: number;
  minimumAdjustmentPaise: number;
  baseSubscriptionPaise: number;
  annualDiscountPaise: number;
  subscriptionAfterAnnualDiscountPaise: number;
  couponDiscountPaise: number;
  couponCode: string | null;
  subscriptionAfterCouponPaise: number;
  whatsappUsagePaise: number;
  taxableAmountPaise: number;
  taxPaise: number;
  finalPayablePaise: number;
  lineItems: SubscriptionQuoteLineItem[];
  pricingSnapshot: PricingRuleSnapshot;
}

/**
 * Default unconfirmed commercial rule templates reflecting Part 4.1:
 * Existing customers retain ₹1/occupied bed + ₹50 platform charge. The template is
 * still unconfirmed until the organization cohort assignment and billing period are
 * backed by an approved, immutable customer-cohort rule.
 */
export const UNCONFIRMED_COMMERCIAL_RULE_TEMPLATES: Readonly<{
  firstYearIntroductory: Readonly<Omit<PricingRuleRecord, 'effectiveFrom'>>;
  renewalStandard: Readonly<Omit<PricingRuleRecord, 'effectiveFrom'>>;
}> = Object.freeze({
  firstYearIntroductory: Object.freeze({
    ruleId: 'intro-first-year-unconfirmed-v1',
    name: 'First-Year Introductory Rule (Awaiting Confirmation)',
    description:
      'Proposed ₹1/bed + ₹50 platform charge; first-100 eligibility unit and billing period require admin confirmation.',
    scope: 'NEW_ORG',
    pricingModel: 'PER_BED_PLUS_PLATFORM',
    offer: null,
    planTier: null,
    billingPeriod: 'MONTHLY',
    customBillingMonths: null,
    perBedChargePaise: 100,
    fixedPlatformChargePaise: 5_000,
    additionalPropertyChargePaise: 0,
    minimumMonthlyPaise: 0,
    annualDiscountBasisPoints: 0,
    gstRateBasisPoints: 1_800,
    gstEnabled: false,
    minBedCount: null,
    maxBedCount: null,
    minTenantCount: null,
    maxTenantCount: null,
    introEligibilityUnit: 'NONE',
    introEligibilityThreshold: 100,
    firstYearEligible: true,
    renewalEligible: false,
    introductoryEligible: true,
    commercialRuleConfirmed: false,
    priority: 100,
    effectiveTo: null,
    status: 'DRAFT',
    revision: 1,
    replacesRuleId: null,
  }),
  renewalStandard: Object.freeze({
    ruleId: 'renewal-second-year-unconfirmed-v1',
    name: 'Second-Year Onward Renewal Rule (Awaiting Confirmation)',
    description:
      'Existing-customer price: ₹1 per occupied bed + ₹50 platform charge; cohort eligibility and billing period require confirmation.',
    scope: 'EXISTING_ORG',
    pricingModel: 'PER_BED_PLUS_PLATFORM',
    offer: null,
    planTier: null,
    billingPeriod: 'MONTHLY',
    customBillingMonths: null,
    perBedChargePaise: 100,
    fixedPlatformChargePaise: 5_000,
    additionalPropertyChargePaise: 0,
    minimumMonthlyPaise: 0,
    annualDiscountBasisPoints: 0,
    gstRateBasisPoints: 1_800,
    gstEnabled: false,
    minBedCount: null,
    maxBedCount: null,
    minTenantCount: null,
    maxTenantCount: null,
    introEligibilityUnit: 'NONE',
    introEligibilityThreshold: null,
    firstYearEligible: false,
    renewalEligible: true,
    introductoryEligible: false,
    commercialRuleConfirmed: false,
    priority: 100,
    effectiveTo: null,
    status: 'DRAFT',
    revision: 1,
    replacesRuleId: null,
  }),
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
  }
  return value;
}

function multiplyBigInt(...values: number[]): number {
  return checkedNumber(
    values.reduce((acc, v) => acc * BigInt(v), 1n),
    'calculated pricing amount'
  );
}

function sumBigInt(...values: number[]): number {
  return checkedNumber(
    values.reduce((acc, v) => acc + BigInt(v), 0n),
    'calculated pricing sum'
  );
}

export function getBillingPeriodMonths(
  billingPeriod: BillingPeriod,
  customBillingMonths: number | null = null
): number {
  switch (billingPeriod) {
    case 'MONTHLY':
      return 1;
    case 'QUARTERLY':
      return 3;
    case 'ANNUAL':
      return 12;
    case 'CUSTOM': {
      if (
        customBillingMonths === null ||
        !Number.isSafeInteger(customBillingMonths) ||
        customBillingMonths <= 0
      ) {
        throw new RangeError('CUSTOM billingPeriod requires a positive customBillingMonths.');
      }
      return customBillingMonths;
    }
    default:
      throw new TypeError(`Unsupported billingPeriod: ${String(billingPeriod)}`);
  }
}

export function validatePricingRule(rule: PricingRuleRecord): void {
  if (!rule || typeof rule !== 'object') {
    throw new TypeError('Pricing rule is required.');
  }
  if (typeof rule.ruleId !== 'string' || !rule.ruleId.trim()) {
    throw new TypeError('rule.ruleId must be a non-empty string.');
  }
  if (typeof rule.name !== 'string' || !rule.name.trim()) {
    throw new TypeError('rule.name must be a non-empty string.');
  }
  assertValidIsoDate(rule.effectiveFrom, 'rule.effectiveFrom');
  if (rule.effectiveTo !== null) {
    assertValidIsoDate(rule.effectiveTo, 'rule.effectiveTo');
    if (rule.effectiveTo < rule.effectiveFrom) {
      throw new RangeError('rule.effectiveTo must be on or after rule.effectiveFrom.');
    }
  }
  getBillingPeriodMonths(rule.billingPeriod, rule.customBillingMonths);

  assertSafeNonNegativeInteger(rule.perBedChargePaise, 'rule.perBedChargePaise');
  assertSafeNonNegativeInteger(rule.fixedPlatformChargePaise, 'rule.fixedPlatformChargePaise');
  assertSafeNonNegativeInteger(
    rule.additionalPropertyChargePaise,
    'rule.additionalPropertyChargePaise'
  );
  assertSafeNonNegativeInteger(rule.minimumMonthlyPaise, 'rule.minimumMonthlyPaise');
  assertSafeNonNegativeInteger(rule.annualDiscountBasisPoints, 'rule.annualDiscountBasisPoints');
  assertSafeNonNegativeInteger(rule.gstRateBasisPoints, 'rule.gstRateBasisPoints');

  if (rule.annualDiscountBasisPoints > 10_000) {
    throw new RangeError('rule.annualDiscountBasisPoints cannot exceed 10000.');
  }
  if (rule.gstRateBasisPoints > 10_000) {
    throw new RangeError('rule.gstRateBasisPoints cannot exceed 10000.');
  }
  if (rule.minBedCount !== null) {
    assertSafeNonNegativeInteger(rule.minBedCount, 'rule.minBedCount');
  }
  if (rule.maxBedCount !== null) {
    assertSafeNonNegativeInteger(rule.maxBedCount, 'rule.maxBedCount');
  }
  if (
    rule.minBedCount !== null &&
    rule.maxBedCount !== null &&
    rule.maxBedCount < rule.minBedCount
  ) {
    throw new RangeError('rule.maxBedCount must be >= rule.minBedCount.');
  }
  if (rule.minTenantCount !== null) {
    assertSafeNonNegativeInteger(rule.minTenantCount, 'rule.minTenantCount');
  }
  if (rule.maxTenantCount !== null) {
    assertSafeNonNegativeInteger(rule.maxTenantCount, 'rule.maxTenantCount');
  }
  if (
    rule.minTenantCount !== null &&
    rule.maxTenantCount !== null &&
    rule.maxTenantCount < rule.minTenantCount
  ) {
    throw new RangeError('rule.maxTenantCount must be >= rule.minTenantCount.');
  }
  if (rule.introEligibilityThreshold !== null) {
    assertSafeNonNegativeInteger(rule.introEligibilityThreshold, 'rule.introEligibilityThreshold');
  }
}

export function getScopePrecedenceTier(
  scope: PricingRuleScope,
  assignment: OrganizationPricingAssignmentRecord | null
): number {
  if (assignment) {
    if (
      assignment.assignmentType === 'CUSTOM_NEGOTIATED' ||
      assignment.assignmentType === 'ORG_OVERRIDE'
    ) {
      return 6;
    }
    if (assignment.assignmentType === 'ORG_PROMOTIONAL') {
      return 5;
    }
  }
  switch (scope) {
    case 'CUSTOM_NEGOTIATED':
    case 'ORG_OVERRIDE':
      return 6;
    case 'ORG_PROMOTIONAL':
      return 5;
    case 'GLOBAL_PROMOTIONAL':
      return 4;
    case 'PLAN_SPECIFIC':
      return 3;
    case 'NEW_ORG':
    case 'EXISTING_ORG':
      return 2;
    case 'GLOBAL_DEFAULT':
    default:
      return 1;
  }
}

function getTierDescription(tier: number): string {
  switch (tier) {
    case 6:
      return 'Explicit Organization Override / Custom Negotiated';
    case 5:
      return 'Organization-Assigned Promotional';
    case 4:
      return 'Global Promotional';
    case 3:
      return 'Plan-Specific';
    case 2:
      return 'New/Existing Organization Scope';
    default:
      return 'Global Default';
  }
}

export function resolveApplicablePricingRule(
  rules: readonly PricingRuleRecord[],
  assignments: readonly OrganizationPricingAssignmentRecord[],
  context: PricingResolutionContext
): PricingResolutionResult {
  assertValidIsoDate(context.effectiveDate, 'context.effectiveDate');
  assertSafeNonNegativeInteger(context.propertyCount, 'context.propertyCount');
  assertSafeNonNegativeInteger(context.billableBedCount, 'context.billableBedCount');
  assertSafeNonNegativeInteger(context.activeTenantCount, 'context.activeTenantCount');

  const now = context.now ?? new Date();
  const activeAssignmentsByRuleId = new Map<string, OrganizationPricingAssignmentRecord>();
  for (const assignment of assignments) {
    if (assignment.organizationId !== context.organizationId || !assignment.isActive) continue;
    if (assignment.effectiveFrom.getTime() > now.getTime()) continue;
    if (assignment.effectiveTo && assignment.effectiveTo.getTime() < now.getTime()) continue;
    activeAssignmentsByRuleId.set(assignment.ruleId, assignment);
  }

  const evaluatedCandidates: CandidateEvaluation[] = [];
  const matchedCandidates: Array<{
    rule: PricingRuleRecord;
    assignment: OrganizationPricingAssignmentRecord | null;
    precedenceTier: number;
  }> = [];

  for (const rule of rules) {
    validatePricingRule(rule);
    const assignment = activeAssignmentsByRuleId.get(rule.ruleId) ?? null;
    const precedenceTier = getScopePrecedenceTier(rule.scope, assignment);
    const rejectionReasons: string[] = [];

    if (rule.status !== 'PUBLISHED') {
      rejectionReasons.push(`Status is ${rule.status} (must be PUBLISHED).`);
    }
    if (context.effectiveDate < rule.effectiveFrom) {
      rejectionReasons.push(`Rule is not effective until ${rule.effectiveFrom}.`);
    }
    if (rule.effectiveTo !== null && context.effectiveDate > rule.effectiveTo) {
      rejectionReasons.push(`Rule expired after ${rule.effectiveTo}.`);
    }

    const isOrgScopedRule =
      rule.scope === 'ORG_OVERRIDE' ||
      rule.scope === 'CUSTOM_NEGOTIATED' ||
      rule.scope === 'ORG_PROMOTIONAL';
    if (isOrgScopedRule && !assignment) {
      rejectionReasons.push(`Organization ${context.organizationId} does not have an active assignment to this rule.`);
    }

    if (rule.scope === 'PLAN_SPECIFIC' || rule.planTier !== null) {
      const normalizedContextPlan = context.planTier?.trim().toUpperCase() ?? null;
      const normalizedRulePlan = rule.planTier?.trim().toUpperCase() ?? null;
      if (normalizedRulePlan && normalizedContextPlan !== normalizedRulePlan) {
        rejectionReasons.push(
          `Requires plan ${normalizedRulePlan} (organization plan is ${normalizedContextPlan ?? 'NONE'}).`
        );
      }
    }

    if (rule.scope === 'NEW_ORG' && !context.isNewOrganization) {
      rejectionReasons.push('Applies only to new organizations.');
    }
    if (rule.scope === 'EXISTING_ORG' && context.isNewOrganization) {
      rejectionReasons.push('Applies only to existing organizations.');
    }

    if (context.isFirstYear && !rule.firstYearEligible) {
      rejectionReasons.push('Not eligible for first-year organizations.');
    }
    if (context.isRenewal && !rule.renewalEligible) {
      rejectionReasons.push('Not eligible for renewals.');
    }

    if (rule.minBedCount !== null && context.billableBedCount < rule.minBedCount) {
      rejectionReasons.push(
        `Requires at least ${rule.minBedCount} beds (got ${context.billableBedCount}).`
      );
    }
    if (rule.maxBedCount !== null && context.billableBedCount > rule.maxBedCount) {
      rejectionReasons.push(
        `Allows at most ${rule.maxBedCount} beds (got ${context.billableBedCount}).`
      );
    }

    if (rule.minTenantCount !== null && context.activeTenantCount < rule.minTenantCount) {
      rejectionReasons.push(
        `Requires at least ${rule.minTenantCount} tenants (got ${context.activeTenantCount}).`
      );
    }
    if (rule.maxTenantCount !== null && context.activeTenantCount > rule.maxTenantCount) {
      rejectionReasons.push(
        `Allows at most ${rule.maxTenantCount} tenants (got ${context.activeTenantCount}).`
      );
    }

    if (rule.introEligibilityUnit !== 'NONE') {
      if (rule.introEligibilityThreshold === null) {
        rejectionReasons.push(
          `Introductory eligibility unit ${rule.introEligibilityUnit} has no confirmed threshold.`
        );
      } else if (rule.introEligibilityUnit === 'ORGANIZATIONS') {
        if (
          context.eligibleOrganizationOrdinal === undefined ||
          context.eligibleOrganizationOrdinal === null
        ) {
          rejectionReasons.push(
            'Organization eligibility ordinal is missing for ORGANIZATIONS intro cap.'
          );
        } else if (
          context.eligibleOrganizationOrdinal < 1 ||
          context.eligibleOrganizationOrdinal > rule.introEligibilityThreshold
        ) {
          rejectionReasons.push(
            `Organization ordinal ${context.eligibleOrganizationOrdinal} exceeds cap ${rule.introEligibilityThreshold}.`
          );
        }
      } else if (rule.introEligibilityUnit === 'BEDS') {
        if (context.billableBedCount > rule.introEligibilityThreshold) {
          rejectionReasons.push(
            `Bed count ${context.billableBedCount} exceeds introductory bed cap ${rule.introEligibilityThreshold}.`
          );
        }
      } else if (rule.introEligibilityUnit === 'TENANTS') {
        if (context.activeTenantCount > rule.introEligibilityThreshold) {
          rejectionReasons.push(
            `Tenant count ${context.activeTenantCount} exceeds introductory tenant cap ${rule.introEligibilityThreshold}.`
          );
        }
      }
    }

    const matched = rejectionReasons.length === 0;
    evaluatedCandidates.push({
      ruleId: rule.ruleId,
      name: rule.name,
      scope: rule.scope,
      precedenceTier,
      priority: rule.priority,
      effectiveFrom: rule.effectiveFrom,
      matched,
      rejectionReasons,
    });

    if (matched) {
      matchedCandidates.push({ rule, assignment, precedenceTier });
    }
  }

  if (matchedCandidates.length === 0) {
    throw new PricingRuleResolutionError(
      'NO_APPLICABLE_PRICING_RULE',
      `No published pricing rule matches organization ${context.organizationId} on ${context.effectiveDate}.`,
      evaluatedCandidates
    );
  }

  // Deterministic precedence:
  // 1. Precedence tier DESC (Org Override > Org Promo > Global Promo > Plan > New/Existing Org > Global Default)
  // 2. Priority DESC
  // 3. EffectiveFrom DESC
  // 4. RuleId ASC
  matchedCandidates.sort((a, b) => {
    if (a.precedenceTier !== b.precedenceTier) return b.precedenceTier - a.precedenceTier;
    if (a.rule.priority !== b.rule.priority) return b.rule.priority - a.rule.priority;
    if (a.rule.effectiveFrom !== b.rule.effectiveFrom) {
      return b.rule.effectiveFrom.localeCompare(a.rule.effectiveFrom);
    }
    return a.rule.ruleId.localeCompare(b.rule.ruleId);
  });

  const winner = matchedCandidates[0]!;
  const tierLabel = getTierDescription(winner.precedenceTier);
  const overrideSuffix =
    winner.assignment &&
    (winner.assignment.customPerBedPaise !== null ||
      winner.assignment.customFixedPlatformPaise !== null ||
      winner.assignment.customMinimumMonthlyPaise !== null)
      ? ' with organization custom rate overrides'
      : '';

  const reason = `Selected "${winner.rule.name}" (${winner.rule.ruleId}) via tier ${winner.precedenceTier} (${tierLabel}), priority ${winner.rule.priority}, effective ${winner.rule.effectiveFrom}${overrideSuffix}.`;

  return {
    selectedRule: winner.rule,
    selectedAssignment: winner.assignment,
    precedenceTier: winner.precedenceTier,
    reason,
    evaluatedCandidates,
  };
}

export function calculateSubscriptionQuote(
  input: SubscriptionQuoteInput
): SubscriptionQuoteResult {
  const { rule } = input;
  validatePricingRule(rule);
  assertValidIsoDate(input.effectiveDate, 'effectiveDate');
  if (input.effectiveDate < rule.effectiveFrom) {
    throw new RangeError('Selected pricing rule is not effective on effectiveDate.');
  }
  if (rule.effectiveTo !== null && input.effectiveDate > rule.effectiveTo) {
    throw new RangeError('Selected pricing rule has expired before effectiveDate.');
  }
  if (!Number.isSafeInteger(input.propertyCount) || input.propertyCount < 1) {
    throw new RangeError('propertyCount must be a positive safe integer.');
  }
  assertSafeNonNegativeInteger(input.billableBedCount, 'billableBedCount');

  const assignment = input.assignment ?? null;
  const effectivePerBedPaise =
    assignment?.customPerBedPaise !== null && assignment?.customPerBedPaise !== undefined
      ? assignment.customPerBedPaise
      : rule.perBedChargePaise;
  const effectiveFixedPlatformPaise =
    assignment?.customFixedPlatformPaise !== null &&
    assignment?.customFixedPlatformPaise !== undefined
      ? assignment.customFixedPlatformPaise
      : rule.fixedPlatformChargePaise;
  const effectiveMinimumMonthlyPaise =
    assignment?.customMinimumMonthlyPaise !== null &&
    assignment?.customMinimumMonthlyPaise !== undefined
      ? assignment.customMinimumMonthlyPaise
      : rule.minimumMonthlyPaise;

  assertSafeNonNegativeInteger(effectivePerBedPaise, 'effectivePerBedPaise');
  assertSafeNonNegativeInteger(effectiveFixedPlatformPaise, 'effectiveFixedPlatformPaise');
  assertSafeNonNegativeInteger(effectiveMinimumMonthlyPaise, 'effectiveMinimumMonthlyPaise');

  const billingPeriod = input.billingPeriod ?? rule.billingPeriod;
  const billingMonths = getBillingPeriodMonths(
    billingPeriod,
    input.customBillingMonths ?? rule.customBillingMonths
  );

  const effectiveTax: TaxConfiguration = input.tax ?? {
    enabled: rule.gstEnabled,
    rateBasisPoints: rule.gstRateBasisPoints,
    description: rule.gstEnabled
      ? `GST (${(rule.gstRateBasisPoints / 100).toFixed(2).replace(/\.00$/, '')}%)`
      : 'GST disabled',
    effectiveFrom: rule.effectiveFrom,
  };
  validateTaxConfiguration(effectiveTax);
  if (input.effectiveDate < effectiveTax.effectiveFrom) {
    throw new RangeError('Tax configuration is not effective on effectiveDate.');
  }

  const fixedPlatformAmountPaise = multiplyBigInt(effectiveFixedPlatformPaise, billingMonths);
  const additionalPropertyAmountPaise = multiplyBigInt(
    Math.max(0, input.propertyCount - 1),
    rule.additionalPropertyChargePaise,
    billingMonths
  );
  const perBedAmountPaise = multiplyBigInt(
    input.billableBedCount,
    effectivePerBedPaise,
    billingMonths
  );
  const rawSubscriptionPaise = sumBigInt(
    fixedPlatformAmountPaise,
    additionalPropertyAmountPaise,
    perBedAmountPaise
  );

  const minimumPeriodChargePaise = multiplyBigInt(effectiveMinimumMonthlyPaise, billingMonths);
  const baseSubscriptionPaise = Math.max(rawSubscriptionPaise, minimumPeriodChargePaise);
  const minimumAdjustmentPaise = baseSubscriptionPaise - rawSubscriptionPaise;

  const annualDiscountPaise =
    billingPeriod === 'ANNUAL' && rule.annualDiscountBasisPoints > 0
      ? checkedNumber(
          roundRatioHalfUp(
            BigInt(baseSubscriptionPaise) * BigInt(rule.annualDiscountBasisPoints),
            10_000n
          ),
          'annual discount'
        )
      : 0;

  const subscriptionAfterAnnualDiscountPaise = Math.max(
    0,
    baseSubscriptionPaise - annualDiscountPaise
  );

  let couponDiscountPaise = 0;
  let couponCode: string | null = null;
  let couponSnapshot: CouponSnapshot | null = null;
  if (input.coupon) {
    if (!input.coupon.eligible) {
      throw new RangeError(`Ineligible coupon ${input.coupon.code}: ${input.coupon.reason}`);
    }
    assertSafeNonNegativeInteger(input.coupon.discountPaise, 'coupon.discountPaise');
    couponDiscountPaise = Math.min(
      input.coupon.discountPaise,
      subscriptionAfterAnnualDiscountPaise
    );
    couponCode = input.coupon.code;
    couponSnapshot = input.coupon.snapshot;
  }

  const subscriptionAfterCouponPaise = Math.max(
    0,
    subscriptionAfterAnnualDiscountPaise - couponDiscountPaise
  );

  const usage = input.whatsappUsage ?? {
    utilityDeliveredMessages: 0,
    marketingDeliveredMessages: 0,
  };
  assertSafeNonNegativeInteger(
    usage.utilityDeliveredMessages,
    'whatsappUsage.utilityDeliveredMessages'
  );
  assertSafeNonNegativeInteger(
    usage.marketingDeliveredMessages,
    'whatsappUsage.marketingDeliveredMessages'
  );
  const utilityRate = input.whatsappRatesPaise?.utilityPerMessagePaise ?? 0;
  const marketingRate = input.whatsappRatesPaise?.marketingPerMessagePaise ?? 0;
  assertSafeNonNegativeInteger(utilityRate, 'whatsappRatesPaise.utilityPerMessagePaise');
  assertSafeNonNegativeInteger(marketingRate, 'whatsappRatesPaise.marketingPerMessagePaise');

  const utilityUsagePaise = multiplyBigInt(usage.utilityDeliveredMessages, utilityRate);
  const marketingUsagePaise = multiplyBigInt(usage.marketingDeliveredMessages, marketingRate);
  const whatsappUsagePaise = sumBigInt(utilityUsagePaise, marketingUsagePaise);

  const taxableAmountPaise = sumBigInt(subscriptionAfterCouponPaise, whatsappUsagePaise);
  const taxPaise = calculateTaxPaise(taxableAmountPaise, effectiveTax);
  const finalPayablePaise = sumBigInt(taxableAmountPaise, taxPaise);

  const lineItems: SubscriptionQuoteLineItem[] = [];
  lineItems.push({
    type: 'PLATFORM_CHARGE',
    description: `Platform base charge (${billingMonths} month${billingMonths === 1 ? '' : 's'})`,
    quantity: billingMonths,
    unitAmountPaise: effectiveFixedPlatformPaise,
    amountPaise: fixedPlatformAmountPaise,
  });

  if (input.propertyCount > 1 && rule.additionalPropertyChargePaise > 0) {
    lineItems.push({
      type: 'ADDITIONAL_PROPERTY',
      description: `Additional properties (${billingMonths} month${billingMonths === 1 ? '' : 's'})`,
      quantity: input.propertyCount - 1,
      unitAmountPaise: multiplyBigInt(rule.additionalPropertyChargePaise, billingMonths),
      amountPaise: additionalPropertyAmountPaise,
    });
  }

  if (input.billableBedCount > 0) {
    lineItems.push({
      type: 'BILLABLE_BEDS',
      description: `Billable beds (${billingMonths} month${billingMonths === 1 ? '' : 's'})`,
      quantity: input.billableBedCount,
      unitAmountPaise: multiplyBigInt(effectivePerBedPaise, billingMonths),
      amountPaise: perBedAmountPaise,
    });
  }

  if (minimumAdjustmentPaise > 0) {
    lineItems.push({
      type: 'MINIMUM_BILL_ADJUSTMENT',
      description: `Minimum bill adjustment (${billingMonths} month${billingMonths === 1 ? '' : 's'})`,
      quantity: 1,
      unitAmountPaise: minimumAdjustmentPaise,
      amountPaise: minimumAdjustmentPaise,
    });
  }

  if (annualDiscountPaise > 0) {
    lineItems.push({
      type: 'ANNUAL_DISCOUNT',
      description: `Annual discount (${rule.annualDiscountBasisPoints} bps)`,
      quantity: 1,
      unitAmountPaise: -annualDiscountPaise,
      amountPaise: -annualDiscountPaise,
    });
  }

  if (couponDiscountPaise > 0 && couponCode) {
    lineItems.push({
      type: 'COUPON_DISCOUNT',
      description: `Coupon discount (${couponCode})`,
      quantity: 1,
      unitAmountPaise: -couponDiscountPaise,
      amountPaise: -couponDiscountPaise,
    });
  }

  if (utilityUsagePaise > 0) {
    lineItems.push({
      type: 'WHATSAPP_UTILITY',
      description: 'WhatsApp utility messages delivered',
      quantity: usage.utilityDeliveredMessages,
      unitAmountPaise: utilityRate,
      amountPaise: utilityUsagePaise,
    });
  }

  if (marketingUsagePaise > 0) {
    lineItems.push({
      type: 'WHATSAPP_MARKETING',
      description: 'WhatsApp marketing messages delivered',
      quantity: usage.marketingDeliveredMessages,
      unitAmountPaise: marketingRate,
      amountPaise: marketingUsagePaise,
    });
  }

  if (taxPaise > 0) {
    lineItems.push({
      type: 'TAX',
      description: effectiveTax.description.trim(),
      quantity: 1,
      unitAmountPaise: taxPaise,
      amountPaise: taxPaise,
    });
  }

  const assignmentOverrideApplied = Boolean(
    assignment &&
      (assignment.customPerBedPaise !== null ||
        assignment.customFixedPlatformPaise !== null ||
        assignment.customMinimumMonthlyPaise !== null)
  );
  const confirmationStatus = rule.commercialRuleConfirmed
    ? 'CONFIRMED'
    : 'AWAITING_CONFIRMATION';

  const pricingSnapshot: PricingRuleSnapshot = deepFreeze({
    schemaVersion: 1,
    ruleId: rule.ruleId,
    revision: rule.revision,
    ruleName: rule.name,
    scope: rule.scope,
    pricingModel: rule.pricingModel,
    billingPeriod,
    billingMonths,
    commercialRuleConfirmed: rule.commercialRuleConfirmed,
    confirmationStatus,
    introEligibilityUnit: rule.introEligibilityUnit,
    introEligibilityThreshold: rule.introEligibilityThreshold,
    effectiveDate: input.effectiveDate,
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    rates: {
      perBedChargePaise: effectivePerBedPaise,
      fixedPlatformChargePaise: effectiveFixedPlatformPaise,
      additionalPropertyChargePaise: rule.additionalPropertyChargePaise,
      minimumMonthlyPaise: effectiveMinimumMonthlyPaise,
      annualDiscountBasisPoints: rule.annualDiscountBasisPoints,
      gstEnabled: effectiveTax.enabled,
      gstRateBasisPoints: effectiveTax.rateBasisPoints,
    },
    assignmentOverrideApplied,
    assignmentId: assignment?.id ?? null,
    resolutionReason:
      input.resolutionReason ?? `Direct quote using rule "${rule.name}" (${rule.ruleId}).`,
    couponSnapshot,
  });

  return {
    ruleId: rule.ruleId,
    ruleName: rule.name,
    scope: rule.scope,
    commercialRuleConfirmed: rule.commercialRuleConfirmed,
    confirmationStatus,
    billingPeriod,
    billingMonths,
    effectiveDate: input.effectiveDate,
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    perBedAmountPaise,
    fixedPlatformAmountPaise,
    additionalPropertyAmountPaise,
    rawSubscriptionPaise,
    minimumPeriodChargePaise,
    minimumAdjustmentPaise,
    baseSubscriptionPaise,
    annualDiscountPaise,
    subscriptionAfterAnnualDiscountPaise,
    couponDiscountPaise,
    couponCode,
    subscriptionAfterCouponPaise,
    whatsappUsagePaise,
    taxableAmountPaise,
    taxPaise,
    finalPayablePaise,
    lineItems,
    pricingSnapshot,
  };
}

export interface PricingComparisonSample {
  label: string;
  propertyCount: number;
  billableBedCount: number;
  billingPeriod?: BillingPeriod;
}

export interface PricingRuleComparisonResult {
  ruleAId: string;
  ruleBId: string;
  rateDiffs: {
    perBedDeltaPaise: number;
    fixedPlatformDeltaPaise: number;
    additionalPropertyDeltaPaise: number;
    minimumMonthlyDeltaPaise: number;
    annualDiscountBpsDelta: number;
  };
  sampleComparisons: Array<{
    label: string;
    propertyCount: number;
    billableBedCount: number;
    billingPeriod: BillingPeriod;
    ruleAPayablePaise: number;
    ruleBPayablePaise: number;
    deltaPaise: number;
  }>;
}

export function comparePricingRules(
  ruleA: PricingRuleRecord,
  ruleB: PricingRuleRecord,
  samples: readonly PricingComparisonSample[],
  effectiveDate: string
): PricingRuleComparisonResult {
  validatePricingRule(ruleA);
  validatePricingRule(ruleB);
  assertValidIsoDate(effectiveDate, 'effectiveDate');

  return {
    ruleAId: ruleA.ruleId,
    ruleBId: ruleB.ruleId,
    rateDiffs: {
      perBedDeltaPaise: ruleB.perBedChargePaise - ruleA.perBedChargePaise,
      fixedPlatformDeltaPaise: ruleB.fixedPlatformChargePaise - ruleA.fixedPlatformChargePaise,
      additionalPropertyDeltaPaise:
        ruleB.additionalPropertyChargePaise - ruleA.additionalPropertyChargePaise,
      minimumMonthlyDeltaPaise: ruleB.minimumMonthlyPaise - ruleA.minimumMonthlyPaise,
      annualDiscountBpsDelta: ruleB.annualDiscountBasisPoints - ruleA.annualDiscountBasisPoints,
    },
    sampleComparisons: samples.map((sample) => {
      const period = sample.billingPeriod ?? ruleB.billingPeriod;
      const quoteA = calculateSubscriptionQuote({
        rule: ruleA,
        propertyCount: sample.propertyCount,
        billableBedCount: sample.billableBedCount,
        billingPeriod: period,
        effectiveDate,
      });
      const quoteB = calculateSubscriptionQuote({
        rule: ruleB,
        propertyCount: sample.propertyCount,
        billableBedCount: sample.billableBedCount,
        billingPeriod: period,
        effectiveDate,
      });
      return {
        label: sample.label,
        propertyCount: sample.propertyCount,
        billableBedCount: sample.billableBedCount,
        billingPeriod: period,
        ruleAPayablePaise: quoteA.finalPayablePaise,
        ruleBPayablePaise: quoteB.finalPayablePaise,
        deltaPaise: quoteB.finalPayablePaise - quoteA.finalPayablePaise,
      };
    }),
  };
}

export interface OrganizationImpactInput {
  organizationId: number;
  organizationName: string;
  planTier: string | null;
  isNewOrganization: boolean;
  isRenewal: boolean;
  isFirstYear: boolean;
  propertyCount: number;
  billableBedCount: number;
  activeTenantCount: number;
  eligibleOrganizationOrdinal?: number | null;
}

export interface AffectedOrganizationImpact {
  organizationId: number;
  organizationName: string;
  currentlySelectedRuleId: string | null;
  wouldSelectCandidateRule: boolean;
  currentPayablePaise: number | null;
  projectedPayablePaise: number | null;
  deltaPaise: number | null;
}

export function evaluateAffectedOrganizations(params: {
  candidateRule: PricingRuleRecord;
  existingRules: readonly PricingRuleRecord[];
  assignments: readonly OrganizationPricingAssignmentRecord[];
  organizations: readonly OrganizationImpactInput[];
  effectiveDate: string;
}): AffectedOrganizationImpact[] {
  const { candidateRule, existingRules, assignments, organizations, effectiveDate } = params;
  validatePricingRule(candidateRule);
  assertValidIsoDate(effectiveDate, 'effectiveDate');

  const publishedCandidate: PricingRuleRecord = { ...candidateRule, status: 'PUBLISHED' };
  const combinedRules = [
    ...existingRules.filter((r) => r.ruleId !== publishedCandidate.ruleId),
    publishedCandidate,
  ];

  return organizations.map((org) => {
    const context: PricingResolutionContext = {
      organizationId: org.organizationId,
      planTier: org.planTier,
      isNewOrganization: org.isNewOrganization,
      isRenewal: org.isRenewal,
      isFirstYear: org.isFirstYear,
      propertyCount: Math.max(1, org.propertyCount),
      billableBedCount: org.billableBedCount,
      activeTenantCount: org.activeTenantCount,
      eligibleOrganizationOrdinal: org.eligibleOrganizationOrdinal,
      effectiveDate,
    };

    let currentRuleId: string | null = null;
    let currentPayablePaise: number | null = null;
    try {
      const currentRes = resolveApplicablePricingRule(existingRules, assignments, context);
      currentRuleId = currentRes.selectedRule.ruleId;
      currentPayablePaise = calculateSubscriptionQuote({
        rule: currentRes.selectedRule,
        assignment: currentRes.selectedAssignment,
        propertyCount: context.propertyCount,
        billableBedCount: context.billableBedCount,
        effectiveDate,
      }).finalPayablePaise;
    } catch {
      currentRuleId = null;
      currentPayablePaise = null;
    }

    let wouldSelect = false;
    let projectedPayablePaise: number | null = null;
    try {
      const nextRes = resolveApplicablePricingRule(combinedRules, assignments, context);
      wouldSelect = nextRes.selectedRule.ruleId === publishedCandidate.ruleId;
      projectedPayablePaise = calculateSubscriptionQuote({
        rule: nextRes.selectedRule,
        assignment: nextRes.selectedAssignment,
        propertyCount: context.propertyCount,
        billableBedCount: context.billableBedCount,
        effectiveDate,
      }).finalPayablePaise;
    } catch {
      wouldSelect = false;
      projectedPayablePaise = null;
    }

    return {
      organizationId: org.organizationId,
      organizationName: org.organizationName,
      currentlySelectedRuleId: currentRuleId,
      wouldSelectCandidateRule: wouldSelect,
      currentPayablePaise,
      projectedPayablePaise,
      deltaPaise:
        currentPayablePaise !== null && projectedPayablePaise !== null
          ? projectedPayablePaise - currentPayablePaise
          : null,
    };
  });
}
