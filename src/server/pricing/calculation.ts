import { calculateAnnualDiscountPaise, checkedNumber } from './annualDiscount.ts';
import { generatePricingLineItems } from './lineItems.ts';
import type {
  PricingCalculation,
  PricingCalculationInput,
  PricingConfiguration,
  PricingOffer,
  WhatsAppUsage,
} from './types.ts';
import { assertSafeNonNegativeInteger, assertValidIsoDate } from './validation.ts';
import { calculateTaxPaise, validateTaxConfiguration } from './tax.ts';

const MONTHS_PER_YEAR = 12n;
const ZERO_USAGE: WhatsAppUsage = {
  utilityDeliveredMessages: 0,
  marketingDeliveredMessages: 0,
};

function multiply(...values: number[]): number {
  return checkedNumber(
    values.reduce((result, value) => result * BigInt(value), 1n),
    'calculated amount'
  );
}

function sum(...values: number[]): number {
  return checkedNumber(values.reduce((result, value) => result + BigInt(value), 0n), 'calculated total');
}

export function validatePricingConfiguration(configuration: PricingConfiguration): void {
  if (!configuration || typeof configuration !== 'object') {
    throw new TypeError('pricing configuration is required.');
  }
  if (typeof configuration.versionId !== 'string' || !configuration.versionId.trim()) {
    throw new TypeError('configuration.versionId must be a non-empty string.');
  }
  if (configuration.offer !== 'LAUNCH' && configuration.offer !== 'STANDARD') {
    throw new TypeError('configuration.offer is invalid.');
  }
  assertValidIsoDate(configuration.effectiveFrom, 'configuration.effectiveFrom');

  assertSafeNonNegativeInteger(configuration.trialDurationDays, 'configuration.trialDurationDays');
  if (configuration.trialDurationDays === 0) {
    throw new RangeError('configuration.trialDurationDays must be positive.');
  }
  for (const [name, value] of Object.entries({
    firstPropertyMonthlyPaise: configuration.firstPropertyMonthlyPaise,
    additionalPropertyMonthlyPaise: configuration.additionalPropertyMonthlyPaise,
    perBedMonthlyPaise: configuration.perBedMonthlyPaise,
    minimumMonthlyPaise: configuration.minimumMonthlyPaise,
    annualDiscountBasisPoints: configuration.annualDiscountBasisPoints,
    whatsappUtilityPerMessagePaise: configuration.whatsappUtilityPerMessagePaise,
    whatsappMarketingPerMessagePaise: configuration.whatsappMarketingPerMessagePaise,
    freeEmailsPerBedPerMonth: configuration.freeEmailsPerBedPerMonth,
  })) {
    assertSafeNonNegativeInteger(value, `configuration.${name}`);
  }
  if (configuration.annualDiscountBasisPoints > 10_000) {
    throw new RangeError('configuration.annualDiscountBasisPoints cannot exceed 10000.');
  }
  if (
    configuration.priceLockMonths !== null &&
    (!Number.isSafeInteger(configuration.priceLockMonths) || configuration.priceLockMonths < 0)
  ) {
    throw new RangeError('configuration.priceLockMonths must be null or a non-negative safe integer.');
  }
  if (configuration.inAppPerMessagePaise !== 0) {
    throw new RangeError('configuration.inAppPerMessagePaise must remain zero.');
  }
}

export function selectPricingConfiguration(
  configurations: readonly PricingConfiguration[],
  offer: PricingOffer,
  effectiveDate: string
): PricingConfiguration {
  assertValidIsoDate(effectiveDate, 'effectiveDate');
  if (offer !== 'LAUNCH' && offer !== 'STANDARD') {
    throw new TypeError('offer is invalid.');
  }
  const offerVersions = configurations.filter((configuration) => {
    validatePricingConfiguration(configuration);
    return configuration.offer === offer;
  });
  const effectiveDates = new Set<string>();
  for (const configuration of offerVersions) {
    if (effectiveDates.has(configuration.effectiveFrom)) {
      throw new RangeError(
        `Duplicate ${offer} pricing effective date: ${configuration.effectiveFrom}.`
      );
    }
    effectiveDates.add(configuration.effectiveFrom);
  }
  const versions = offerVersions.filter(
    (configuration) => configuration.effectiveFrom <= effectiveDate
  );
  if (versions.length === 0) {
    throw new RangeError(`No ${offer} pricing version is effective on ${effectiveDate}.`);
  }
  versions.sort((left, right) => right.effectiveFrom.localeCompare(left.effectiveFrom));
  return { ...versions[0]! };
}

export function calculatePricing(input: PricingCalculationInput): PricingCalculation {
  const { configuration, billingInterval, effectiveDate } = input;
  validatePricingConfiguration(configuration);
  validateTaxConfiguration(input.tax);
  assertValidIsoDate(effectiveDate, 'effectiveDate');
  if (effectiveDate < configuration.effectiveFrom) {
    throw new RangeError('The selected pricing version is not effective on effectiveDate.');
  }
  if (effectiveDate < input.tax.effectiveFrom) {
    throw new RangeError('The selected tax configuration is not effective on effectiveDate.');
  }
  if (billingInterval !== 'MONTHLY' && billingInterval !== 'ANNUAL') {
    throw new TypeError('billingInterval must be MONTHLY or ANNUAL.');
  }
  if (!Number.isSafeInteger(input.propertyCount) || input.propertyCount < 1) {
    throw new RangeError('propertyCount must be a positive safe integer.');
  }
  assertSafeNonNegativeInteger(input.billableBedCount, 'billableBedCount');

  const usage = input.whatsappUsage ?? ZERO_USAGE;
  assertSafeNonNegativeInteger(usage.utilityDeliveredMessages, 'whatsappUsage.utilityDeliveredMessages');
  assertSafeNonNegativeInteger(usage.marketingDeliveredMessages, 'whatsappUsage.marketingDeliveredMessages');

  const billingMonths = billingInterval === 'ANNUAL' ? Number(MONTHS_PER_YEAR) : 1;
  const firstPropertyPaise = multiply(configuration.firstPropertyMonthlyPaise, billingMonths);
  const additionalPropertiesPaise = multiply(
    input.propertyCount - 1,
    configuration.additionalPropertyMonthlyPaise,
    billingMonths
  );
  const billableBedsPaise = multiply(
    input.billableBedCount,
    configuration.perBedMonthlyPaise,
    billingMonths
  );
  const rawSubscriptionPaise = sum(
    firstPropertyPaise,
    additionalPropertiesPaise,
    billableBedsPaise
  );
  const minimumSubscriptionPaise = multiply(configuration.minimumMonthlyPaise, billingMonths);
  const baseSubscriptionPaise = Math.max(rawSubscriptionPaise, minimumSubscriptionPaise);
  const minimumAdjustmentPaise = baseSubscriptionPaise - rawSubscriptionPaise;
  const annualDiscountPaise = calculateAnnualDiscountPaise(
    baseSubscriptionPaise,
    billingInterval,
    configuration.annualDiscountBasisPoints
  );
  const subscriptionAfterDiscountPaise = baseSubscriptionPaise - annualDiscountPaise;
  const utilityUsagePaise = multiply(
    usage.utilityDeliveredMessages,
    configuration.whatsappUtilityPerMessagePaise
  );
  const marketingUsagePaise = multiply(
    usage.marketingDeliveredMessages,
    configuration.whatsappMarketingPerMessagePaise
  );
  const whatsappUsagePaise = sum(utilityUsagePaise, marketingUsagePaise);
  // WhatsApp taxability requires accounting confirmation; this is not tax advice.
  const taxableAmountPaise = sum(subscriptionAfterDiscountPaise, whatsappUsagePaise);
  const taxPaise = calculateTaxPaise(taxableAmountPaise, input.tax);
  const totalPaise = sum(taxableAmountPaise, taxPaise);
  const totalEmails = multiply(
    input.billableBedCount,
    configuration.freeEmailsPerBedPerMonth,
    billingMonths
  );

  const lineItems = generatePricingLineItems({
    configuration,
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    billingMonths,
    firstPropertyPaise,
    additionalPropertiesPaise,
    billableBedsPaise,
    minimumAdjustmentPaise,
    annualDiscountPaise,
    utilityMessages: usage.utilityDeliveredMessages,
    marketingMessages: usage.marketingDeliveredMessages,
    utilityUsagePaise,
    marketingUsagePaise,
    taxPaise,
    taxDescription: input.tax.description.trim(),
  });

  return {
    pricingVersionId: configuration.versionId,
    offer: configuration.offer,
    effectiveDate,
    trialDurationDays: configuration.trialDurationDays,
    billingInterval,
    propertyCount: input.propertyCount,
    billableBedCount: input.billableBedCount,
    billingMonths,
    priceLockMonths: configuration.priceLockMonths,
    freeEmailAllowance: {
      emailsPerBedPerMonth: configuration.freeEmailsPerBedPerMonth,
      totalEmails,
    },
    rates: {
      firstPropertyMonthlyPaise: configuration.firstPropertyMonthlyPaise,
      additionalPropertyMonthlyPaise: configuration.additionalPropertyMonthlyPaise,
      perBedMonthlyPaise: configuration.perBedMonthlyPaise,
      minimumMonthlyPaise: configuration.minimumMonthlyPaise,
      annualDiscountBasisPoints: configuration.annualDiscountBasisPoints,
      inAppPerMessagePaise: configuration.inAppPerMessagePaise,
      whatsappUtilityPerMessagePaise: configuration.whatsappUtilityPerMessagePaise,
      whatsappMarketingPerMessagePaise: configuration.whatsappMarketingPerMessagePaise,
    },
    taxSnapshot: { ...input.tax, description: input.tax.description.trim() },
    baseSubscriptionPaise,
    annualDiscountPaise,
    subscriptionAfterDiscountPaise,
    whatsappUsagePaise,
    taxableAmountPaise,
    taxPaise,
    totalPaise,
    lineItems,
  };
}
