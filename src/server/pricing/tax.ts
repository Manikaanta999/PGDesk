import { checkedNumber, roundRatioHalfUp } from './annualDiscount.ts';
import { assertSafeNonNegativeInteger, assertValidIsoDate } from './validation.ts';
import type { TaxConfiguration } from './types.ts';

export function validateTaxConfiguration(configuration: TaxConfiguration): void {
  if (!configuration || typeof configuration !== 'object') {
    throw new TypeError('tax configuration is required.');
  }
  if (typeof configuration.enabled !== 'boolean') {
    throw new TypeError('tax.enabled must be a boolean.');
  }
  assertSafeNonNegativeInteger(configuration.rateBasisPoints, 'tax.rateBasisPoints');
  if (configuration.rateBasisPoints > 10_000) {
    throw new RangeError('tax.rateBasisPoints cannot exceed 10000.');
  }
  if (typeof configuration.description !== 'string' || !configuration.description.trim()) {
    throw new TypeError('tax.description must be a non-empty string.');
  }
  assertValidIsoDate(configuration.effectiveFrom, 'tax.effectiveFrom');
}

export function calculateTaxPaise(
  taxableAmountPaise: number,
  configuration: TaxConfiguration
): number {
  assertSafeNonNegativeInteger(taxableAmountPaise, 'taxableAmountPaise');
  validateTaxConfiguration(configuration);
  if (!configuration.enabled || configuration.rateBasisPoints === 0) return 0;
  return checkedNumber(
    roundRatioHalfUp(
      BigInt(taxableAmountPaise) * BigInt(configuration.rateBasisPoints),
      10_000n
    ),
    'tax amount'
  );
}
