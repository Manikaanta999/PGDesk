import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateAnnualDiscountPaise,
  calculatePricing,
  calculateTaxPaise,
  createPricingSnapshot,
  DEFAULT_PRICING_CONFIGURATIONS,
  formatINRFromPaise,
  getDefaultPricingConfiguration,
  recalculatePricingSnapshot,
  roundRatioHalfUp,
  selectPricingConfiguration,
  type PricingCalculationInput,
  type PricingConfiguration,
  type TaxConfiguration,
} from './index.ts';

const taxDisabled: TaxConfiguration = {
  enabled: false,
  rateBasisPoints: 1_800,
  description: 'Configured GST (subject to confirmation)',
  effectiveFrom: '2026-11-27',
};

function input(
  offer: 'LAUNCH' | 'STANDARD',
  billableBedCount: number,
  propertyCount: number,
  overrides: Partial<Omit<PricingCalculationInput, 'propertyCount' | 'billableBedCount'>> = {}
): PricingCalculationInput {
  return {
    configuration: getDefaultPricingConfiguration(offer),
    propertyCount,
    billableBedCount,
    billingInterval: 'MONTHLY',
    effectiveDate: '2026-11-27',
    tax: taxDisabled,
    ...overrides,
  };
}

test('matches all authoritative launch and standard monthly pricing examples', () => {
  const cases = [
    { beds: 12, properties: 1, launch: 9_900, standard: 14_900 },
    { beds: 30, properties: 1, launch: 9_900, standard: 18_900 },
    { beds: 100, properties: 1, launch: 15_000, standard: 39_900 },
    { beds: 200, properties: 3, launch: 35_000, standard: 79_900 },
  ];

  for (const item of cases) {
    assert.equal(
      calculatePricing(input('LAUNCH', item.beds, item.properties)).totalPaise,
      item.launch
    );
    assert.equal(
      calculatePricing(input('STANDARD', item.beds, item.properties)).totalPaise,
      item.standard
    );
  }
});

test('rejects zero, negative, fractional, and unsafe counts', () => {
  assert.throws(() => calculatePricing(input('LAUNCH', 12, 0)), /propertyCount/);
  assert.throws(() => calculatePricing(input('LAUNCH', 12, -1)), /propertyCount/);
  assert.throws(() => calculatePricing(input('LAUNCH', 12, 1.5)), /propertyCount/);
  assert.throws(() => calculatePricing(input('LAUNCH', -1, 1)), /billableBedCount/);
  assert.throws(() => calculatePricing(input('LAUNCH', 1.5, 1)), /billableBedCount/);
  assert.throws(
    () => calculatePricing(input('LAUNCH', Number.MAX_SAFE_INTEGER + 1, 1)),
    /billableBedCount/
  );
});

test('rejects negative, fractional, and unsafe WhatsApp delivery counts', () => {
  const invalidCounts = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1];
  for (const count of invalidCounts) {
    assert.throws(
      () =>
        calculatePricing(
          input('LAUNCH', 12, 1, {
            whatsappUsage: { utilityDeliveredMessages: count, marketingDeliveredMessages: 0 },
          })
        ),
      /utilityDeliveredMessages/
    );
    assert.throws(
      () =>
        calculatePricing(
          input('LAUNCH', 12, 1, {
            whatsappUsage: { utilityDeliveredMessages: 0, marketingDeliveredMessages: count },
          })
        ),
      /marketingDeliveredMessages/
    );
  }
});

test('uses the monthly minimum and represents its adjustment as a separate line', () => {
  const result = calculatePricing(input('LAUNCH', 0, 1));
  assert.equal(result.baseSubscriptionPaise, 9_900);
  assert.equal(result.lineItems.find((line) => line.type === 'MINIMUM_BILL_ADJUSTMENT')?.amountPaise, 4_900);
});

test('calculates additional property fees and includes exact item quantities', () => {
  const result = calculatePricing(input('LAUNCH', 200, 3));
  const additional = result.lineItems.find((line) => line.type === 'ADDITIONAL_PROPERTY');
  assert.equal(additional?.quantity, 2);
  assert.equal(additional?.unitAmountPaise, 5_000);
  assert.equal(additional?.amountPaise, 10_000);
});

test('annual discount applies to twelve months of subscription only', () => {
  const result = calculatePricing(
    input('LAUNCH', 100, 1, {
      billingInterval: 'ANNUAL',
      whatsappUsage: { utilityDeliveredMessages: 10, marketingDeliveredMessages: 2 },
    })
  );
  assert.equal(result.baseSubscriptionPaise, 180_000);
  assert.equal(result.annualDiscountPaise, 18_000);
  assert.equal(result.subscriptionAfterDiscountPaise, 162_000);
  assert.equal(result.whatsappUsagePaise, 450);
  assert.equal(result.taxableAmountPaise, 162_450);
  assert.equal(result.freeEmailAllowance.totalEmails, 12_000);
  assert.equal(result.lineItems.find((line) => line.type === 'FIRST_PROPERTY')?.unitAmountPaise, 60_000);
  assert.equal(result.lineItems.find((line) => line.type === 'BILLABLE_BEDS')?.unitAmountPaise, 1_200);
});

test('computes standard annual discount using integer basis points', () => {
  assert.equal(calculateAnnualDiscountPaise(39_900 * 12, 'ANNUAL', 1_500), 71_820);
  assert.equal(calculateAnnualDiscountPaise(39_900, 'MONTHLY', 1_500), 0);
  assert.equal(calculateAnnualDiscountPaise(48, 'ANNUAL', 1_000), 5);
});

test('tax can be enabled or disabled, and rounds half up to one paise', () => {
  const enabled = { ...taxDisabled, enabled: true };
  assert.equal(calculateTaxPaise(101, { ...enabled, rateBasisPoints: 500 }), 5);
  assert.equal(calculateTaxPaise(100, { ...enabled, rateBasisPoints: 50 }), 1);
  assert.equal(calculateTaxPaise(101, taxDisabled), 0);

  const result = calculatePricing(input('STANDARD', 12, 1, { tax: enabled }));
  assert.equal(result.taxPaise, 2_682);
  assert.equal(result.totalPaise, 17_582);
  assert.equal(result.lineItems.at(-1)?.type, 'TAX');
});

test('rounding is exact for basis-point calculations', () => {
  assert.equal(roundRatioHalfUp(1n, 2n), 1n);
  assert.equal(roundRatioHalfUp(2n, 3n), 1n);
  assert.equal(roundRatioHalfUp(5n, 2n), 3n);
  assert.throws(() => roundRatioHalfUp(-1n, 2n), /non-negative/);
  assert.throws(() => roundRatioHalfUp(1n, 0n), /positive denominator/);
});

test('rejects overflow and invalid pricing or tax configurations', () => {
  const unsafe = {
    ...getDefaultPricingConfiguration('STANDARD'),
    perBedMonthlyPaise: Number.MAX_SAFE_INTEGER,
  };
  assert.throws(
    () => calculatePricing(input('STANDARD', 2, 1, { configuration: unsafe })),
    /safe integer range/
  );
  assert.throws(
    () => calculatePricing(
      input('STANDARD', 1, 1, {
        configuration: { ...getDefaultPricingConfiguration('STANDARD'), annualDiscountBasisPoints: 10_001 },
      })
    ),
    /cannot exceed/
  );
  assert.throws(
    () =>
      calculatePricing(
        input('STANDARD', 1, 1, {
          configuration: { ...getDefaultPricingConfiguration('STANDARD'), trialDurationDays: 0 },
        })
      ),
    /trialDurationDays must be positive/
  );
  assert.throws(
    () => calculatePricing(
      input('STANDARD', 1, 1, {
        tax: { ...taxDisabled, rateBasisPoints: -1 },
      })
    ),
    /non-negative/
  );
  assert.throws(
    () => calculatePricing(
      input('STANDARD', 1, 1, {
        tax: { ...taxDisabled, effectiveFrom: '2026-02-30' },
      })
    ),
    /valid YYYY-MM-DD/
  );
});

test('validates tax activation and effective dates', () => {
  assert.throws(
    () =>
      calculatePricing(
        input('STANDARD', 1, 1, {
          configuration: {
            ...getDefaultPricingConfiguration('STANDARD'),
            effectiveFrom: '2026-01-01',
          },
          effectiveDate: '2026-11-26',
          tax: { ...taxDisabled, enabled: true, effectiveFrom: '2026-11-27' },
        })
      ),
    /tax configuration is not effective/
  );
  assert.throws(
    () => calculatePricing(input('STANDARD', 1, 1, { effectiveDate: 'not-a-date' })),
    /valid YYYY-MM-DD/
  );
});

test('selects the latest effective pricing version and rejects missing versions', () => {
  const earlier = getDefaultPricingConfiguration('STANDARD');
  const later: PricingConfiguration = {
    ...earlier,
    versionId: 'standard-v2',
    effectiveFrom: '2027-01-01',
    perBedMonthlyPaise: 400,
  };
  assert.equal(
    selectPricingConfiguration([later, earlier], 'STANDARD', '2026-12-31').versionId,
    'standard-v1'
  );
  assert.equal(
    selectPricingConfiguration([earlier, later], 'STANDARD', '2027-01-01').versionId,
    'standard-v2'
  );
  assert.throws(
    () => selectPricingConfiguration([later], 'STANDARD', '2026-12-31'),
    /No STANDARD pricing version/
  );
  assert.throws(
    () =>
      selectPricingConfiguration(
        [earlier, { ...earlier, versionId: 'standard-duplicate' }],
        'STANDARD',
        '2026-11-27'
      ),
    /Duplicate STANDARD pricing effective date/
  );
});

test('preserves rate, version, effective-date, tax, email, and price-lock metadata', () => {
  const launch = calculatePricing(input('LAUNCH', 12, 1));
  const standard = calculatePricing(input('STANDARD', 12, 1));
  assert.equal(launch.pricingVersionId, 'launch-v1');
  assert.equal(launch.effectiveDate, '2026-11-27');
  assert.equal(launch.trialDurationDays, 30);
  assert.equal(standard.trialDurationDays, 30);
  assert.equal(launch.priceLockMonths, 12);
  assert.equal(standard.priceLockMonths, null);
  assert.equal(launch.rates.inAppPerMessagePaise, 0);
  assert.equal(standard.rates.inAppPerMessagePaise, 0);
  assert.equal(launch.rates.whatsappUtilityPerMessagePaise, 18);
  assert.equal(launch.rates.whatsappMarketingPerMessagePaise, 135);
  assert.equal(launch.freeEmailAllowance.emailsPerBedPerMonth, 10);
  assert.equal(launch.freeEmailAllowance.totalEmails, 120);
  assert.equal(launch.taxSnapshot.rateBasisPoints, 1_800);
  assert.deepEqual(DEFAULT_PRICING_CONFIGURATIONS.map((configuration) => configuration.offer), [
    'LAUNCH',
    'STANDARD',
  ]);
});

test('annual subscription, discount, WhatsApp, and tax line items reconcile exactly', () => {
  const result = calculatePricing(
    input('STANDARD', 100, 2, {
      billingInterval: 'ANNUAL',
      whatsappUsage: { utilityDeliveredMessages: 11, marketingDeliveredMessages: 7 },
      tax: { ...taxDisabled, enabled: true },
    })
  );

  assert.equal(result.baseSubscriptionPaise, 538_800);
  assert.equal(result.annualDiscountPaise, 80_820);
  assert.equal(result.whatsappUsagePaise, 1_143);
  assert.equal(result.taxPaise, 82_642);
  assert.equal(
    result.lineItems.reduce((total, line) => total + line.amountPaise, 0),
    result.totalPaise
  );
});

test('itemized line totals reconcile to the calculated total', () => {
  const result = calculatePricing(
    input('STANDARD', 30, 2, {
      whatsappUsage: { utilityDeliveredMessages: 3, marketingDeliveredMessages: 4 },
      tax: { ...taxDisabled, enabled: true, rateBasisPoints: 1_800 },
    })
  );
  assert.equal(
    result.lineItems.reduce((total, line) => total + line.amountPaise, 0),
    result.totalPaise
  );
  assert.equal(result.lineItems.find((line) => line.type === 'WHATSAPP_UTILITY')?.amountPaise, 54);
  assert.equal(result.lineItems.find((line) => line.type === 'WHATSAPP_MARKETING')?.amountPaise, 540);
});

test('pricing snapshots reproduce historical calculations after source config changes', () => {
  const originalInput = input('LAUNCH', 100, 1, {
    billingInterval: 'ANNUAL',
    whatsappUsage: { utilityDeliveredMessages: 9, marketingDeliveredMessages: 1 },
    tax: { ...taxDisabled, enabled: true, rateBasisPoints: 1_800 },
  });
  const snapshot = createPricingSnapshot(originalInput);
  const historical = structuredClone(snapshot);
  const recalculated = recalculatePricingSnapshot(historical);
  assert.deepEqual(recalculated, historical.calculation);
  assert.equal(snapshot.pricingVersionId, 'launch-v1');
  assert.equal(snapshot.offer, 'LAUNCH');
  assert.equal(snapshot.effectiveDate, '2026-11-27');
  assert.equal(snapshot.trialDurationDays, 30);
  assert.equal(snapshot.priceLockMonths, 12);
  assert.deepEqual(snapshot.configuration, originalInput.configuration);
  assert.equal(snapshot.calculation.lineItems.length, historical.calculation.lineItems.length);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.configuration), true);
  assert.equal(Object.isFrozen(snapshot.input.whatsappUsage), true);
  assert.equal(Object.isFrozen(snapshot.calculation.lineItems), true);

  originalInput.configuration.perBedMonthlyPaise = 9_999;
  assert.deepEqual(recalculatePricingSnapshot(historical), historical.calculation);
  assert.equal(Reflect.set(snapshot.configuration, 'perBedMonthlyPaise', 9_999), false);
});

test('formats integer paise without losing fractional currency precision', () => {
  assert.equal(formatINRFromPaise(0), '₹0');
  assert.equal(formatINRFromPaise(1), '₹0.01');
  assert.equal(formatINRFromPaise(12_345_678), '₹1,23,456.78');
  assert.equal(formatINRFromPaise(-125), '-₹1.25');
  assert.throws(() => formatINRFromPaise(Number.MAX_SAFE_INTEGER + 1), /safe integer/);
});
