import type { PricingVersionStatus } from './persistedConfiguration.ts';

const allowedStatusTransitions: Record<PricingVersionStatus, readonly PricingVersionStatus[]> = {
  DRAFT: ['DRAFT', 'PUBLISHED'],
  PUBLISHED: ['PUBLISHED', 'RETIRED'],
  RETIRED: ['RETIRED'],
};

export function assertPricingVersionEditable(status: PricingVersionStatus): void {
  if (status !== 'DRAFT') {
    throw new RangeError('Only draft pricing versions may be edited.');
  }
}

export function assertPricingVersionStatusTransition(
  current: PricingVersionStatus,
  next: PricingVersionStatus
): void {
  if (!allowedStatusTransitions[current].includes(next)) {
    throw new RangeError(`Pricing version cannot transition from ${current} to ${next}.`);
  }
}
