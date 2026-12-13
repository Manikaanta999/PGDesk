import { calculatePricing } from './calculation.ts';
import type { PricingCalculationInput, PricingSnapshot } from './types.ts';
import type { DeepReadonly } from './types.ts';

function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
  }
  return value as DeepReadonly<T>;
}

export function createPricingSnapshot(input: PricingCalculationInput): PricingSnapshot {
  const configuration = { ...input.configuration };
  const tax = { ...input.tax };
  const whatsappUsage = {
    utilityDeliveredMessages: input.whatsappUsage?.utilityDeliveredMessages ?? 0,
    marketingDeliveredMessages: input.whatsappUsage?.marketingDeliveredMessages ?? 0,
  };
  const snapshotInput = {
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    billingInterval: input.billingInterval,
    effectiveDate: input.effectiveDate,
    tax,
    whatsappUsage,
  };
  const calculation = calculatePricing({ ...snapshotInput, configuration });
  return deepFreeze({
    schemaVersion: 1,
    pricingVersionId: configuration.versionId,
    offer: configuration.offer,
    effectiveDate: input.effectiveDate,
    trialDurationDays: configuration.trialDurationDays,
    priceLockMonths: configuration.priceLockMonths,
    configuration,
    input: snapshotInput,
    calculation,
  });
}

/**
 * Recalculates with the currently loaded formula. The stored calculation in a
 * snapshot remains the historical source of truth across formula changes.
 */
export function recalculatePricingSnapshot(snapshot: PricingSnapshot) {
  if (!snapshot || snapshot.schemaVersion !== 1) {
    throw new RangeError('Unsupported or invalid pricing snapshot.');
  }
  return calculatePricing({
    ...snapshot.input,
    configuration: { ...snapshot.configuration },
    tax: { ...snapshot.input.tax },
    whatsappUsage: { ...snapshot.input.whatsappUsage },
  });
}
