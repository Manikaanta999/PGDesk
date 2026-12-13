import type { PricingConfiguration, PricingOffer } from './types.ts';

const launch: Readonly<PricingConfiguration> = Object.freeze({
  versionId: 'launch-v1',
  offer: 'LAUNCH',
  effectiveFrom: '2026-11-27',
  trialDurationDays: 30,
  firstPropertyMonthlyPaise: 5_000,
  additionalPropertyMonthlyPaise: 5_000,
  perBedMonthlyPaise: 100,
  minimumMonthlyPaise: 9_900,
  annualDiscountBasisPoints: 1_000,
  priceLockMonths: 12,
  inAppPerMessagePaise: 0,
  whatsappUtilityPerMessagePaise: 18,
  whatsappMarketingPerMessagePaise: 135,
  freeEmailsPerBedPerMonth: 10,
});

const standard: Readonly<PricingConfiguration> = Object.freeze({
  versionId: 'standard-v1',
  offer: 'STANDARD',
  effectiveFrom: '2026-11-27',
  trialDurationDays: 30,
  firstPropertyMonthlyPaise: 9_900,
  additionalPropertyMonthlyPaise: 5_000,
  perBedMonthlyPaise: 300,
  minimumMonthlyPaise: 14_900,
  annualDiscountBasisPoints: 1_500,
  priceLockMonths: null,
  inAppPerMessagePaise: 0,
  whatsappUtilityPerMessagePaise: 18,
  whatsappMarketingPerMessagePaise: 135,
  freeEmailsPerBedPerMonth: 10,
});

export const DEFAULT_PRICING_CONFIGURATIONS: readonly PricingConfiguration[] = Object.freeze([
  launch,
  standard,
]);

export function getDefaultPricingConfiguration(offer: PricingOffer): PricingConfiguration {
  const configuration = DEFAULT_PRICING_CONFIGURATIONS.find((item) => item.offer === offer);
  if (!configuration) throw new RangeError(`Unsupported pricing offer: ${String(offer)}`);
  return { ...configuration };
}
