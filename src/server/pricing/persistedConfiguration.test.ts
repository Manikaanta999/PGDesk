import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertPricingVersionEditable,
  assertPricingVersionStatusTransition,
  getDefaultPricingConfiguration,
  selectPersistedPricingConfiguration,
  toPublishedPricingConfiguration,
  type PricingVersionConfigurationRow,
  type PricingVersionStatus,
} from './index.ts';
import { toPricingConfiguration } from './persistedConfiguration.ts';

function persistedRow(
  offer: 'LAUNCH' | 'STANDARD',
  status: PricingVersionStatus = 'PUBLISHED',
  overrides: Partial<PricingVersionConfigurationRow> = {}
): PricingVersionConfigurationRow {
  const configuration = getDefaultPricingConfiguration(offer);
  return {
    versionId: configuration.versionId,
    offer: configuration.offer,
    effectiveFrom: configuration.effectiveFrom,
    firstPropertyMonthlyPaise: BigInt(configuration.firstPropertyMonthlyPaise),
    additionalPropertyMonthlyPaise: BigInt(configuration.additionalPropertyMonthlyPaise),
    perBedMonthlyPaise: BigInt(configuration.perBedMonthlyPaise),
    minimumMonthlyPaise: BigInt(configuration.minimumMonthlyPaise),
    annualDiscountBasisPoints: configuration.annualDiscountBasisPoints,
    trialDurationDays: configuration.trialDurationDays,
    priceLockMonths: configuration.priceLockMonths,
    whatsappUtilityPerMessagePaise: BigInt(configuration.whatsappUtilityPerMessagePaise),
    whatsappMarketingPerMessagePaise: BigInt(configuration.whatsappMarketingPerMessagePaise),
    emailFreePerBedPerMonth: configuration.freeEmailsPerBedPerMonth,
    inAppPerMessagePaise: BigInt(configuration.inAppPerMessagePaise),
    status,
    ...overrides,
  };
}

test('maps a published persisted version to the engine without losing paise or metadata', () => {
  const row = persistedRow('LAUNCH', 'PUBLISHED', {
    versionId: 'launch-2026-11',
    firstPropertyMonthlyPaise: 5_001n,
    perBedMonthlyPaise: 101n,
  });

  assert.deepEqual(toPublishedPricingConfiguration(row), {
    ...getDefaultPricingConfiguration('LAUNCH'),
    versionId: 'launch-2026-11',
    firstPropertyMonthlyPaise: 5_001,
    perBedMonthlyPaise: 101,
  });
});

test('draft and retired versions cannot be converted for pricing', () => {
  assert.throws(
    () => toPublishedPricingConfiguration(persistedRow('LAUNCH', 'DRAFT')),
    /Only published/
  );
  assert.throws(
    () => toPublishedPricingConfiguration(persistedRow('LAUNCH', 'RETIRED')),
    /Only published/
  );
});

test('persisted configurations map all lifecycle states for read-only inspection', () => {
  for (const status of ['DRAFT', 'PUBLISHED', 'RETIRED'] as const) {
    const mapped = toPricingConfiguration(
      persistedRow('STANDARD', status, { perBedMonthlyPaise: 123_456n })
    );
    assert.equal(mapped.versionId, 'standard-v1');
    assert.equal(mapped.offer, 'STANDARD');
    assert.equal(mapped.perBedMonthlyPaise, 123_456);
  }
});

test('selects only published versions effective on the requested date', () => {
  const current = persistedRow('STANDARD', 'PUBLISHED');
  const future = persistedRow('STANDARD', 'PUBLISHED', {
    versionId: 'standard-future',
    effectiveFrom: '2027-01-01',
    perBedMonthlyPaise: 400n,
  });
  const draft = persistedRow('STANDARD', 'DRAFT', {
    versionId: 'standard-draft',
    effectiveFrom: '2026-12-01',
    perBedMonthlyPaise: 999n,
  });
  const retired = persistedRow('STANDARD', 'RETIRED', {
    versionId: 'standard-retired',
    effectiveFrom: '2026-11-28',
    perBedMonthlyPaise: 888n,
  });

  assert.equal(
    selectPersistedPricingConfiguration([future, draft, current, retired], 'STANDARD', '2026-12-31')
      .versionId,
    'standard-v1'
  );
  assert.equal(
    selectPersistedPricingConfiguration([current, future], 'STANDARD', '2027-01-01')
      .versionId,
    'standard-future'
  );
  assert.throws(
    () => selectPersistedPricingConfiguration([future], 'STANDARD', '2026-12-31'),
    /No STANDARD pricing version/
  );
});

test('same-offer duplicate effective dates fail while different offers may share a date', () => {
  const launch = persistedRow('LAUNCH', 'PUBLISHED');
  const standard = persistedRow('STANDARD', 'PUBLISHED');
  assert.equal(
    selectPersistedPricingConfiguration([launch, standard], 'LAUNCH', '2026-11-27').offer,
    'LAUNCH'
  );
  assert.throws(
    () =>
      selectPersistedPricingConfiguration(
        [launch, { ...launch, versionId: 'launch-duplicate' }],
        'LAUNCH',
        '2026-11-27'
      ),
    /Duplicate LAUNCH pricing effective date/
  );
});

test('rejects persisted paise outside the engine safe-integer range or nonzero in-app rates', () => {
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { perBedMonthlyPaise: -1n })
      ),
    /non-negative safe integer amount/
  );
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', {
          perBedMonthlyPaise: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        })
      ),
    /safe integer amount/
  );
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { inAppPerMessagePaise: 1n })
      ),
    /must remain zero/
  );
});

test('validates persisted discounts, dates, trial duration, price lock, and email allowance', () => {
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { annualDiscountBasisPoints: 10_001 })
      ),
    /cannot exceed 10000/
  );
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { effectiveFrom: 'not-a-date' })
      ),
    /effectiveFrom/
  );
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { trialDurationDays: 0 })
      ),
    /trialDurationDays/
  );
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { priceLockMonths: -1 })
      ),
    /priceLockMonths/
  );
  assert.throws(
    () =>
      toPublishedPricingConfiguration(
        persistedRow('LAUNCH', 'PUBLISHED', { emailFreePerBedPerMonth: -1 })
      ),
    /freeEmailsPerBedPerMonth/
  );
});

test('only draft versions are editable and publication transitions are one-way', () => {
  assert.doesNotThrow(() => assertPricingVersionEditable('DRAFT'));
  assert.throws(() => assertPricingVersionEditable('PUBLISHED'), /Only draft/);
  assert.throws(() => assertPricingVersionEditable('RETIRED'), /Only draft/);
  assert.doesNotThrow(() => assertPricingVersionStatusTransition('DRAFT', 'DRAFT'));
  assert.doesNotThrow(() => assertPricingVersionStatusTransition('DRAFT', 'PUBLISHED'));
  assert.throws(
    () => assertPricingVersionStatusTransition('DRAFT', 'RETIRED'),
    /cannot transition/
  );
  assert.doesNotThrow(() => assertPricingVersionStatusTransition('PUBLISHED', 'PUBLISHED'));
  assert.doesNotThrow(() => assertPricingVersionStatusTransition('PUBLISHED', 'RETIRED'));
  assert.throws(
    () => assertPricingVersionStatusTransition('PUBLISHED', 'DRAFT'),
    /cannot transition/
  );
  assert.doesNotThrow(() => assertPricingVersionStatusTransition('RETIRED', 'RETIRED'));
  assert.throws(
    () => assertPricingVersionStatusTransition('RETIRED', 'PUBLISHED'),
    /cannot transition/
  );
  assert.throws(
    () => assertPricingVersionStatusTransition('RETIRED', 'DRAFT'),
    /cannot transition/
  );
});
