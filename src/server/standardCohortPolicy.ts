export const STANDARD_COHORT_POLICY_VERSION = 'STANDARD_COHORT_V1';
export const STANDARD_COHORT_FIRST_PRICE_LIMIT = 100;
export const STANDARD_COHORT_FIRST_PLATFORM_FEE_PAISE = 5_000n;
export const STANDARD_COHORT_LATER_PLATFORM_FEE_PAISE = 10_000n;

export function assignedStandardPlatformFeePaise(position: number): bigint {
  if (!Number.isSafeInteger(position) || position < 1) {
    throw new RangeError('Cohort position must be a positive safe integer.');
  }
  return position <= STANDARD_COHORT_FIRST_PRICE_LIMIT
    ? STANDARD_COHORT_FIRST_PLATFORM_FEE_PAISE
    : STANDARD_COHORT_LATER_PLATFORM_FEE_PAISE;
}

export function isEligibleStandardCohortOrganization(input: {
  commercialClassification: string | null | undefined;
  pilotEntitlement: boolean;
  trialStartedAt: Date | null;
}): boolean {
  return input.commercialClassification === 'CUSTOMER' && !input.pilotEntitlement && input.trialStartedAt === null;
}
