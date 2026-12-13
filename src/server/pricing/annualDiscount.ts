import type { BillingInterval } from './types.ts';
import { assertSafeNonNegativeInteger } from './validation.ts';

export function roundRatioHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) {
    throw new RangeError('Rounding requires a non-negative numerator and positive denominator.');
  }
  return (numerator + denominator / 2n) / denominator;
}

export function calculateAnnualDiscountPaise(
  baseSubscriptionPaise: number,
  billingInterval: BillingInterval,
  discountBasisPoints: number
): number {
  assertSafeNonNegativeInteger(baseSubscriptionPaise, 'baseSubscriptionPaise');
  assertSafeNonNegativeInteger(discountBasisPoints, 'discountBasisPoints');
  if (discountBasisPoints > 10_000) {
    throw new RangeError('discountBasisPoints cannot exceed 10000.');
  }
  if (billingInterval === 'MONTHLY') return 0;
  if (billingInterval !== 'ANNUAL') throw new RangeError('Unsupported billing interval.');

  const rounded = roundRatioHalfUp(
    BigInt(baseSubscriptionPaise) * BigInt(discountBasisPoints),
    10_000n
  );
  return checkedNumber(rounded, 'annual discount');
}

export function checkedNumber(value: bigint, description: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`${description} exceeds the safe integer range.`);
  }
  return Number(value);
}
