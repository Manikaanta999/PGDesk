import { selectPricingConfiguration, validatePricingConfiguration } from './calculation.ts';
import type { PricingConfiguration, PricingOffer } from './types.ts';

export type PricingVersionStatus = 'DRAFT' | 'PUBLISHED' | 'RETIRED';

export interface PricingVersionConfigurationRow {
  versionId: string;
  offer: string;
  effectiveFrom: string;
  firstPropertyMonthlyPaise: bigint;
  additionalPropertyMonthlyPaise: bigint;
  perBedMonthlyPaise: bigint;
  minimumMonthlyPaise: bigint;
  annualDiscountBasisPoints: number;
  trialDurationDays: number;
  priceLockMonths: number | null;
  whatsappUtilityPerMessagePaise: bigint;
  whatsappMarketingPerMessagePaise: bigint;
  emailFreePerBedPerMonth: number;
  inAppPerMessagePaise: bigint;
  status: string;
}

function toSafePaiseNumber(value: bigint, fieldName: string): number {
  if (
    typeof value !== 'bigint' ||
    value < 0n ||
    value > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new RangeError(`${fieldName} must be a non-negative safe integer amount in paise.`);
  }
  return Number(value);
}

export function toPricingConfiguration(row: PricingVersionConfigurationRow): PricingConfiguration {
  if (row.offer !== 'LAUNCH' && row.offer !== 'STANDARD') {
    throw new RangeError('Pricing version has an unsupported offer.');
  }
  if (row.inAppPerMessagePaise !== 0n) {
    throw new RangeError('In-app notification pricing must remain zero.');
  }

  const configuration: PricingConfiguration = {
    versionId: row.versionId,
    offer: row.offer,
    effectiveFrom: row.effectiveFrom,
    firstPropertyMonthlyPaise: toSafePaiseNumber(
      row.firstPropertyMonthlyPaise,
      'firstPropertyMonthlyPaise'
    ),
    additionalPropertyMonthlyPaise: toSafePaiseNumber(
      row.additionalPropertyMonthlyPaise,
      'additionalPropertyMonthlyPaise'
    ),
    perBedMonthlyPaise: toSafePaiseNumber(row.perBedMonthlyPaise, 'perBedMonthlyPaise'),
    minimumMonthlyPaise: toSafePaiseNumber(row.minimumMonthlyPaise, 'minimumMonthlyPaise'),
    annualDiscountBasisPoints: row.annualDiscountBasisPoints,
    trialDurationDays: row.trialDurationDays,
    priceLockMonths: row.priceLockMonths,
    inAppPerMessagePaise: 0,
    whatsappUtilityPerMessagePaise: toSafePaiseNumber(
      row.whatsappUtilityPerMessagePaise,
      'whatsappUtilityPerMessagePaise'
    ),
    whatsappMarketingPerMessagePaise: toSafePaiseNumber(
      row.whatsappMarketingPerMessagePaise,
      'whatsappMarketingPerMessagePaise'
    ),
    freeEmailsPerBedPerMonth: row.emailFreePerBedPerMonth,
  };
  validatePricingConfiguration(configuration);
  return configuration;
}

export function toPublishedPricingConfiguration(
  row: PricingVersionConfigurationRow
): PricingConfiguration {
  if (row.status !== 'PUBLISHED') {
    throw new RangeError('Only published pricing versions can be used for pricing.');
  }
  return toPricingConfiguration(row);
}

export function selectPersistedPricingConfiguration(
  rows: readonly PricingVersionConfigurationRow[],
  offer: PricingOffer,
  effectiveDate: string
): PricingConfiguration {
  const publishedConfigurations = rows
    .filter((row) => row.status === 'PUBLISHED')
    .map(toPublishedPricingConfiguration);
  return selectPricingConfiguration(publishedConfigurations, offer, effectiveDate);
}
