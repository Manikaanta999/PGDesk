import { checkedNumber, roundRatioHalfUp } from '../pricing/annualDiscount.ts';
import { assertSafeNonNegativeInteger } from '../pricing/validation.ts';

export type CouponDiscountType = 'PERCENTAGE' | 'FIXED_AMOUNT';
export type CouponBillingPeriod = 'MONTHLY' | 'QUARTERLY' | 'ANNUAL' | 'CUSTOM';

export interface CouponRecord {
  id: number;
  code: string;
  name: string;
  description: string;
  discountType: CouponDiscountType;
  /**
   * For PERCENTAGE: basis points in range 1..10000 (e.g. 1500 = 15.00%).
   * For FIXED_AMOUNT: integer paise > 0 (e.g. 5000 = ₹50).
   */
  discountValue: number;
  maxDiscountCapPaise: number | null;
  minInvoiceSubtotalPaise: number;
  startsAt: Date;
  expiresAt: Date | null;
  isActive: boolean;
  retiredAt: Date | null;
  maxTotalRedemptions: number | null;
  maxRedemptionsPerOrg: number | null;
  currentRedemptionsCount: number;
  eligiblePlans: readonly string[];
  allowedBillingPeriods: readonly CouponBillingPeriod[];
  newCustomerEligible: boolean;
  existingCustomerEligible: boolean;
  firstSubscriptionEligible: boolean;
  renewalEligible: boolean;
  minBedCount: number | null;
  maxBedCount: number | null;
  minTenantCount: number | null;
  maxTenantCount: number | null;
  restrictToAssignedOrgs: boolean;
  stackable: boolean;
}

export interface CouponEvaluationContext {
  organizationId: number;
  planTier: string;
  billingPeriod: CouponBillingPeriod;
  subtotalPaise: number;
  billableBedCount: number;
  activeTenantCount: number;
  isNewCustomer: boolean;
  isFirstSubscription: boolean;
  isRenewal: boolean;
  orgRedemptionCount: number;
  isOrgAssigned: boolean;
  alreadyAppliedCouponCodes?: readonly string[];
  now?: Date;
}

export type CouponRejectionCode =
  | 'COUPON_NOT_FOUND'
  | 'COUPON_RETIRED'
  | 'COUPON_INACTIVE'
  | 'COUPON_NOT_YET_ACTIVE'
  | 'COUPON_EXPIRED'
  | 'COUPON_NOT_STACKABLE'
  | 'COUPON_TOTAL_LIMIT_REACHED'
  | 'COUPON_ORG_LIMIT_REACHED'
  | 'COUPON_ORG_NOT_ELIGIBLE'
  | 'COUPON_PLAN_NOT_ELIGIBLE'
  | 'COUPON_BILLING_PERIOD_NOT_ELIGIBLE'
  | 'COUPON_CUSTOMER_TYPE_NOT_ELIGIBLE'
  | 'COUPON_SUBSCRIPTION_STAGE_NOT_ELIGIBLE'
  | 'COUPON_BED_COUNT_OUT_OF_RANGE'
  | 'COUPON_TENANT_COUNT_OUT_OF_RANGE'
  | 'COUPON_MIN_SUBTOTAL_NOT_MET';

export interface CouponSnapshot {
  readonly schemaVersion: 1;
  readonly couponId: number;
  readonly code: string;
  readonly name: string;
  readonly discountType: CouponDiscountType;
  readonly discountValue: number;
  readonly maxDiscountCapPaise: number | null;
  readonly subtotalBeforeDiscountPaise: number;
  readonly discountAppliedPaise: number;
  readonly finalSubtotalPaise: number;
  readonly stackable: boolean;
}

export interface CouponEvaluationResult {
  eligible: boolean;
  couponId: number;
  code: string;
  reasonCode: CouponRejectionCode | null;
  reason: string;
  discountPaise: number;
  finalSubtotalPaise: number;
  snapshot: CouponSnapshot | null;
}

export function normalizeCouponCode(code: string): string {
  if (typeof code !== 'string') {
    throw new TypeError('Coupon code must be a string.');
  }
  const normalized = code.trim().toUpperCase();
  if (!normalized || !/^[A-Z0-9_-]{2,40}$/.test(normalized)) {
    throw new RangeError('Coupon code must be 2–40 alphanumeric, dash, or underscore characters.');
  }
  return normalized;
}

export function validateCouponDefinition(coupon: CouponRecord): void {
  if (!coupon || typeof coupon !== 'object') {
    throw new TypeError('Coupon definition is required.');
  }
  normalizeCouponCode(coupon.code);
  if (coupon.discountType !== 'PERCENTAGE' && coupon.discountType !== 'FIXED_AMOUNT') {
    throw new TypeError('Coupon discountType must be PERCENTAGE or FIXED_AMOUNT.');
  }
  assertSafeNonNegativeInteger(coupon.discountValue, 'coupon.discountValue');
  if (coupon.discountValue <= 0) {
    throw new RangeError('coupon.discountValue must be greater than zero.');
  }
  if (coupon.discountType === 'PERCENTAGE' && coupon.discountValue > 10_000) {
    throw new RangeError('Percentage coupon discountValue (basis points) cannot exceed 10000.');
  }
  if (coupon.maxDiscountCapPaise !== null) {
    assertSafeNonNegativeInteger(coupon.maxDiscountCapPaise, 'coupon.maxDiscountCapPaise');
  }
  assertSafeNonNegativeInteger(coupon.minInvoiceSubtotalPaise, 'coupon.minInvoiceSubtotalPaise');
  if (!(coupon.startsAt instanceof Date) || !Number.isFinite(coupon.startsAt.getTime())) {
    throw new TypeError('coupon.startsAt must be a valid Date.');
  }
  if (
    coupon.expiresAt !== null &&
    (!(coupon.expiresAt instanceof Date) ||
      !Number.isFinite(coupon.expiresAt.getTime()) ||
      coupon.expiresAt.getTime() <= coupon.startsAt.getTime())
  ) {
    throw new RangeError('coupon.expiresAt must be after coupon.startsAt.');
  }
  assertSafeNonNegativeInteger(coupon.currentRedemptionsCount, 'coupon.currentRedemptionsCount');
  if (coupon.maxTotalRedemptions !== null) {
    assertSafeNonNegativeInteger(coupon.maxTotalRedemptions, 'coupon.maxTotalRedemptions');
    if (coupon.maxTotalRedemptions === 0) {
      throw new RangeError('coupon.maxTotalRedemptions must be positive when set.');
    }
  }
  if (coupon.maxRedemptionsPerOrg !== null) {
    assertSafeNonNegativeInteger(coupon.maxRedemptionsPerOrg, 'coupon.maxRedemptionsPerOrg');
    if (coupon.maxRedemptionsPerOrg === 0) {
      throw new RangeError('coupon.maxRedemptionsPerOrg must be positive when set.');
    }
  }
}

export function calculateCouponDiscountPaise(
  coupon: Pick<CouponRecord, 'discountType' | 'discountValue' | 'maxDiscountCapPaise'>,
  subtotalPaise: number
): number {
  assertSafeNonNegativeInteger(subtotalPaise, 'subtotalPaise');
  assertSafeNonNegativeInteger(coupon.discountValue, 'coupon.discountValue');
  if (coupon.discountValue <= 0) {
    throw new RangeError('coupon.discountValue must be positive.');
  }
  if (coupon.discountType !== 'PERCENTAGE' && coupon.discountType !== 'FIXED_AMOUNT') {
    throw new TypeError('coupon.discountType must be PERCENTAGE or FIXED_AMOUNT.');
  }
  if (coupon.discountType === 'PERCENTAGE' && coupon.discountValue > 10_000) {
    throw new RangeError('Percentage coupon discountValue cannot exceed 10000 basis points.');
  }
  if (coupon.maxDiscountCapPaise !== null) {
    assertSafeNonNegativeInteger(coupon.maxDiscountCapPaise, 'coupon.maxDiscountCapPaise');
  }

  if (subtotalPaise === 0) {
    return 0;
  }

  let rawDiscountPaise: number;
  if (coupon.discountType === 'PERCENTAGE') {
    const rounded = roundRatioHalfUp(
      BigInt(subtotalPaise) * BigInt(coupon.discountValue),
      10_000n
    );
    rawDiscountPaise = checkedNumber(rounded, 'coupon percentage discount');
  } else {
    rawDiscountPaise = coupon.discountValue;
  }

  const cappedDiscountPaise =
    coupon.maxDiscountCapPaise !== null
      ? Math.min(rawDiscountPaise, coupon.maxDiscountCapPaise)
      : rawDiscountPaise;

  // Floor guard: coupon discount must never exceed eligible subtotal.
  return Math.min(cappedDiscountPaise, subtotalPaise);
}

function rejectCoupon(
  coupon: CouponRecord,
  subtotalPaise: number,
  reasonCode: CouponRejectionCode,
  reason: string
): CouponEvaluationResult {
  return {
    eligible: false,
    couponId: coupon.id,
    code: coupon.code,
    reasonCode,
    reason,
    discountPaise: 0,
    finalSubtotalPaise: subtotalPaise,
    snapshot: null,
  };
}

export function evaluateCouponEligibility(
  coupon: CouponRecord,
  context: CouponEvaluationContext
): CouponEvaluationResult {
  validateCouponDefinition(coupon);
  assertSafeNonNegativeInteger(context.subtotalPaise, 'context.subtotalPaise');
  assertSafeNonNegativeInteger(context.billableBedCount, 'context.billableBedCount');
  assertSafeNonNegativeInteger(context.activeTenantCount, 'context.activeTenantCount');
  assertSafeNonNegativeInteger(context.orgRedemptionCount, 'context.orgRedemptionCount');

  const now = context.now ?? new Date();
  if (!Number.isFinite(now.getTime())) {
    throw new TypeError('context.now must be a valid Date.');
  }

  if (coupon.retiredAt !== null) {
    return rejectCoupon(coupon, context.subtotalPaise, 'COUPON_RETIRED', 'Coupon has been retired.');
  }
  if (!coupon.isActive) {
    return rejectCoupon(coupon, context.subtotalPaise, 'COUPON_INACTIVE', 'Coupon is inactive.');
  }
  if (now.getTime() < coupon.startsAt.getTime()) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_NOT_YET_ACTIVE',
      `Coupon is not active until ${coupon.startsAt.toISOString()}.`
    );
  }
  if (coupon.expiresAt !== null && now.getTime() > coupon.expiresAt.getTime()) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_EXPIRED',
      `Coupon expired on ${coupon.expiresAt.toISOString()}.`
    );
  }

  const appliedCodes = (context.alreadyAppliedCouponCodes ?? []).map((item) =>
    item.trim().toUpperCase()
  );
  if (appliedCodes.length > 0 && !coupon.stackable) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_NOT_STACKABLE',
      'Coupons cannot be stacked by default on this invoice.'
    );
  }

  if (
    coupon.maxTotalRedemptions !== null &&
    coupon.currentRedemptionsCount >= coupon.maxTotalRedemptions
  ) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_TOTAL_LIMIT_REACHED',
      'Coupon total redemption limit has been reached.'
    );
  }
  if (
    coupon.maxRedemptionsPerOrg !== null &&
    context.orgRedemptionCount >= coupon.maxRedemptionsPerOrg
  ) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_ORG_LIMIT_REACHED',
      'Organization redemption limit for this coupon has been reached.'
    );
  }
  if (coupon.restrictToAssignedOrgs && !context.isOrgAssigned) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_ORG_NOT_ELIGIBLE',
      'Coupon is restricted to assigned organizations.'
    );
  }

  const normalizedPlan = context.planTier.trim().toUpperCase();
  if (
    coupon.eligiblePlans.length > 0 &&
    !coupon.eligiblePlans.map((p) => p.trim().toUpperCase()).includes(normalizedPlan)
  ) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_PLAN_NOT_ELIGIBLE',
      `Coupon is not eligible for plan ${normalizedPlan}.`
    );
  }

  if (
    coupon.allowedBillingPeriods.length > 0 &&
    !coupon.allowedBillingPeriods.includes(context.billingPeriod)
  ) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_BILLING_PERIOD_NOT_ELIGIBLE',
      `Coupon is not eligible for ${context.billingPeriod} billing.`
    );
  }

  if (context.isNewCustomer && !coupon.newCustomerEligible) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_CUSTOMER_TYPE_NOT_ELIGIBLE',
      'Coupon is not eligible for new customers.'
    );
  }
  if (!context.isNewCustomer && !coupon.existingCustomerEligible) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_CUSTOMER_TYPE_NOT_ELIGIBLE',
      'Coupon is only eligible for new customers.'
    );
  }

  if (context.isFirstSubscription && !coupon.firstSubscriptionEligible) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_SUBSCRIPTION_STAGE_NOT_ELIGIBLE',
      'Coupon is not eligible for first subscription.'
    );
  }
  if (context.isRenewal && !coupon.renewalEligible) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_SUBSCRIPTION_STAGE_NOT_ELIGIBLE',
      'Coupon is not eligible for subscription renewals.'
    );
  }

  if (coupon.minBedCount !== null && context.billableBedCount < coupon.minBedCount) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_BED_COUNT_OUT_OF_RANGE',
      `Coupon requires at least ${coupon.minBedCount} billable beds.`
    );
  }
  if (coupon.maxBedCount !== null && context.billableBedCount > coupon.maxBedCount) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_BED_COUNT_OUT_OF_RANGE',
      `Coupon allows at most ${coupon.maxBedCount} billable beds.`
    );
  }

  if (coupon.minTenantCount !== null && context.activeTenantCount < coupon.minTenantCount) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_TENANT_COUNT_OUT_OF_RANGE',
      `Coupon requires at least ${coupon.minTenantCount} tenants.`
    );
  }
  if (coupon.maxTenantCount !== null && context.activeTenantCount > coupon.maxTenantCount) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_TENANT_COUNT_OUT_OF_RANGE',
      `Coupon allows at most ${coupon.maxTenantCount} tenants.`
    );
  }

  if (context.subtotalPaise < coupon.minInvoiceSubtotalPaise) {
    return rejectCoupon(
      coupon,
      context.subtotalPaise,
      'COUPON_MIN_SUBTOTAL_NOT_MET',
      `Coupon requires a minimum subtotal of ${coupon.minInvoiceSubtotalPaise} paise.`
    );
  }

  const discountPaise = calculateCouponDiscountPaise(coupon, context.subtotalPaise);
  const finalSubtotalPaise = Math.max(0, context.subtotalPaise - discountPaise);

  const snapshot: CouponSnapshot = Object.freeze({
    schemaVersion: 1,
    couponId: coupon.id,
    code: coupon.code,
    name: coupon.name,
    discountType: coupon.discountType,
    discountValue: coupon.discountValue,
    maxDiscountCapPaise: coupon.maxDiscountCapPaise,
    subtotalBeforeDiscountPaise: context.subtotalPaise,
    discountAppliedPaise: discountPaise,
    finalSubtotalPaise,
    stackable: coupon.stackable,
  });

  return {
    eligible: true,
    couponId: coupon.id,
    code: coupon.code,
    reasonCode: null,
    reason: 'Coupon applied.',
    discountPaise,
    finalSubtotalPaise,
    snapshot,
  };
}
