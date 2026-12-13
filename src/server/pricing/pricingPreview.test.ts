import assert from 'node:assert/strict';
import test from 'node:test';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'pricing_preview_test_unused';
process.env.SQL_USER = 'pricing_preview_test_unused';
process.env.SQL_PASSWORD = 'pricing_preview_test_unused';

const [
  { getDefaultPricingConfiguration, formatINRFromPaise },
  {
    EMAIL_OVERAGE_NOTE,
    PREVIEW_DISCLAIMER,
    PricingPreviewError,
    WHATSAPP_TAXABILITY_NOTE,
    previewPricing,
    pricingPreviewRequestSchema,
  },
] = await Promise.all([
  import('./index.ts'),
  import('./pricingPreview.ts'),
]);

import type { PricingVersionConfigurationRow } from './persistedConfiguration.ts';

function draftPayloadFromDefaults(
  offer: 'LAUNCH' | 'STANDARD',
  overrides: Record<string, unknown> = {}
) {
  const defaults = getDefaultPricingConfiguration(offer);
  return {
    offer: defaults.offer,
    effectiveFrom: defaults.effectiveFrom,
    firstPropertyMonthlyPaise: defaults.firstPropertyMonthlyPaise,
    additionalPropertyMonthlyPaise: defaults.additionalPropertyMonthlyPaise,
    perBedMonthlyPaise: defaults.perBedMonthlyPaise,
    minimumMonthlyPaise: defaults.minimumMonthlyPaise,
    annualDiscountBasisPoints: defaults.annualDiscountBasisPoints,
    trialDurationDays: defaults.trialDurationDays,
    priceLockMonths: defaults.priceLockMonths,
    whatsappUtilityPerMessagePaise: defaults.whatsappUtilityPerMessagePaise,
    whatsappMarketingPerMessagePaise: defaults.whatsappMarketingPerMessagePaise,
    emailFreePerBedPerMonth: defaults.freeEmailsPerBedPerMonth,
    ...overrides,
  };
}

function savedRowFromDefaults(
  offer: 'LAUNCH' | 'STANDARD',
  status: 'DRAFT' | 'PUBLISHED' | 'RETIRED',
  versionId: string
): PricingVersionConfigurationRow {
  const defaults = getDefaultPricingConfiguration(offer);
  return {
    versionId,
    offer: defaults.offer,
    effectiveFrom: defaults.effectiveFrom,
    firstPropertyMonthlyPaise: BigInt(defaults.firstPropertyMonthlyPaise),
    additionalPropertyMonthlyPaise: BigInt(defaults.additionalPropertyMonthlyPaise),
    perBedMonthlyPaise: BigInt(defaults.perBedMonthlyPaise),
    minimumMonthlyPaise: BigInt(defaults.minimumMonthlyPaise),
    annualDiscountBasisPoints: defaults.annualDiscountBasisPoints,
    trialDurationDays: defaults.trialDurationDays,
    priceLockMonths: defaults.priceLockMonths,
    whatsappUtilityPerMessagePaise: BigInt(defaults.whatsappUtilityPerMessagePaise),
    whatsappMarketingPerMessagePaise: BigInt(defaults.whatsappMarketingPerMessagePaise),
    emailFreePerBedPerMonth: defaults.freeEmailsPerBedPerMonth,
    inAppPerMessagePaise: 0n,
    status,
  };
}

test('matches all 4 authoritative Launch and Standard examples with pre-tax monthly totals', async () => {
  const cases = [
    {
      properties: 1,
      beds: 12,
      launchPaise: 9_900,
      launchFormatted: '₹99',
      standardPaise: 14_900,
      standardFormatted: '₹149',
    },
    {
      properties: 1,
      beds: 30,
      launchPaise: 9_900,
      launchFormatted: '₹99',
      standardPaise: 18_900,
      standardFormatted: '₹189',
    },
    {
      properties: 1,
      beds: 100,
      launchPaise: 15_000,
      launchFormatted: '₹150',
      standardPaise: 39_900,
      standardFormatted: '₹399',
    },
    {
      properties: 3,
      beds: 200,
      launchPaise: 35_000,
      launchFormatted: '₹350',
      standardPaise: 79_900,
      standardFormatted: '₹799',
    },
  ];

  for (const c of cases) {
    const launch = await previewPricing(
      pricingPreviewRequestSchema.parse({
        draft: draftPayloadFromDefaults('LAUNCH'),
        propertyCount: c.properties,
        billableBedCount: c.beds,
        billingInterval: 'MONTHLY',
        tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
      })
    );
    assert.equal(launch.totalPayablePaise, c.launchPaise);
    assert.equal(launch.formatted.totalPayable, c.launchFormatted);
    assert.equal(launch.subscription.monthlySubtotalPaise, c.launchPaise);
    assert.equal(launch.subscription.annualSubtotalPaise, null);
    assert.equal(launch.subscription.discountedAnnualSubscriptionPaise, null);
    assert.equal(launch.isEstimate, true);
    assert.equal(launch.currency, 'INR');
    assert.equal(launch.disclaimer, PREVIEW_DISCLAIMER);
    assert.equal(launch.versionId, 'preview-draft');

    const standard = await previewPricing(
      pricingPreviewRequestSchema.parse({
        draft: draftPayloadFromDefaults('STANDARD'),
        propertyCount: c.properties,
        billableBedCount: c.beds,
        billingInterval: 'MONTHLY',
        tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
      })
    );
    assert.equal(standard.totalPayablePaise, c.standardPaise);
    assert.equal(standard.formatted.totalPayable, c.standardFormatted);
    assert.equal(standard.subscription.monthlySubtotalPaise, c.standardPaise);
  }
});

test('computes minimum monthly charge adjustments for monthly and annual intervals across bed counts', async () => {
  const monthlyZeroBeds = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH'),
      propertyCount: 1,
      billableBedCount: 0,
      billingInterval: 'MONTHLY',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
    })
  );
  assert.equal(monthlyZeroBeds.subscription.firstPropertyPaise, 5_000);
  assert.equal(monthlyZeroBeds.subscription.additionalPropertiesPaise, 0);
  assert.equal(monthlyZeroBeds.subscription.billableBedsPaise, 0);
  assert.equal(monthlyZeroBeds.subscription.minimumAdjustmentPaise, 4_900);
  assert.equal(monthlyZeroBeds.subscription.monthlySubtotalPaise, 9_900);
  assert.equal(monthlyZeroBeds.usage.freeEmailAllowance.totalEmails, 0);

  const annualZeroBeds = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH'),
      propertyCount: 1,
      billableBedCount: 0,
      billingInterval: 'ANNUAL',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
    })
  );
  assert.equal(annualZeroBeds.billingMonths, 12);
  assert.equal(annualZeroBeds.subscription.firstPropertyPaise, 60_000);
  assert.equal(annualZeroBeds.subscription.minimumAdjustmentPaise, 58_800);
  assert.equal(annualZeroBeds.subscription.monthlySubtotalPaise, 9_900);
  assert.equal(annualZeroBeds.subscription.annualSubtotalPaise, 118_800);
  assert.equal(annualZeroBeds.subscription.annualDiscountPaise, 11_880);
  assert.equal(annualZeroBeds.subscription.discountedAnnualSubscriptionPaise, 106_920);
  assert.equal(annualZeroBeds.subscription.subscriptionAfterDiscountPaise, 106_920);
  assert.equal(annualZeroBeds.formatted.annualSubtotal, '₹1,188');
  assert.equal(annualZeroBeds.formatted.annualDiscount, '₹118.80');
  assert.equal(annualZeroBeds.formatted.discountedAnnualSubscription, '₹1,069.20');
});

test('computes multi-property breakdown, annual 10% Launch & 15% Standard discounts, and reconciles line items', async () => {
  const launchAnnual = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH', { versionId: 'launch-custom-draft' }),
      propertyCount: 3,
      billableBedCount: 200,
      billingInterval: 'ANNUAL',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
    })
  );
  assert.equal(launchAnnual.versionId, 'launch-custom-draft');
  assert.equal(launchAnnual.trialDurationDays, 30);
  assert.equal(launchAnnual.priceLockMonths, 12);
  assert.equal(launchAnnual.subscription.firstPropertyPaise, 60_000);
  assert.equal(launchAnnual.subscription.additionalPropertiesPaise, 120_000);
  assert.equal(launchAnnual.subscription.billableBedsPaise, 240_000);
  assert.equal(launchAnnual.subscription.minimumAdjustmentPaise, 0);
  assert.equal(launchAnnual.subscription.monthlySubtotalPaise, 35_000);
  assert.equal(launchAnnual.subscription.annualSubtotalPaise, 420_000);
  assert.equal(launchAnnual.subscription.annualDiscountPaise, 42_000);
  assert.equal(launchAnnual.subscription.discountedAnnualSubscriptionPaise, 378_000);
  assert.equal(launchAnnual.totalPayablePaise, 378_000);

  const standardAnnual = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('STANDARD'),
      propertyCount: 3,
      billableBedCount: 200,
      billingInterval: 'ANNUAL',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
    })
  );
  assert.equal(standardAnnual.priceLockMonths, null);
  assert.equal(standardAnnual.subscription.monthlySubtotalPaise, 79_900);
  assert.equal(standardAnnual.subscription.annualSubtotalPaise, 958_800);
  assert.equal(standardAnnual.subscription.annualDiscountPaise, 143_820);
  assert.equal(standardAnnual.subscription.discountedAnnualSubscriptionPaise, 814_980);
  assert.equal(
    standardAnnual.lineItems.reduce((acc, item) => acc + item.amountPaise, 0),
    standardAnnual.totalPayablePaise
  );
});

test('separates WhatsApp usage from subscription discount, sets email allowance & in-app 0, and applies 18% GST with half-up rounding', async () => {
  const preview = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH'),
      propertyCount: 1,
      billableBedCount: 100,
      billingInterval: 'ANNUAL',
      tax: { enabled: true, rateBasisPoints: 1_800, description: '  GST 18%  ' },
      whatsappUsage: {
        utilityDeliveredMessages: 10,
        marketingDeliveredMessages: 2,
      },
    })
  );

  // Subscription: 15,000 * 12 = 180,000; 10% discount = 18,000 -> 162,000
  assert.equal(preview.subscription.annualSubtotalPaise, 180_000);
  assert.equal(preview.subscription.annualDiscountPaise, 18_000);
  assert.equal(preview.subscription.subscriptionAfterDiscountPaise, 162_000);

  // WhatsApp usage: 10 * 18 + 2 * 135 = 180 + 270 = 450 (NO annual discount applied)
  assert.equal(preview.usage.whatsappUtilityPerMessagePaise, 18);
  assert.equal(preview.usage.whatsappMarketingPerMessagePaise, 135);
  assert.equal(preview.usage.whatsappUtilityDeliveredMessages, 10);
  assert.equal(preview.usage.whatsappMarketingDeliveredMessages, 2);
  assert.equal(preview.usage.whatsappUsagePaise, 450);
  assert.equal(preview.usage.whatsappAnnualDiscountApplied, false);

  // Email & in-app
  assert.deepEqual(preview.usage.freeEmailAllowance, {
    emailsPerBedPerMonth: 10,
    totalEmails: 12_000,
  });
  assert.equal(preview.usage.emailOverageRatePaise, null);
  assert.equal(preview.usage.emailOverageChargeable, false);
  assert.equal(preview.usage.emailOverageNote, EMAIL_OVERAGE_NOTE);
  assert.equal(preview.usage.inAppPerMessagePaise, 0);
  assert.equal(preview.usage.inAppNotificationCostPaise, 0);

  // Tax: 162,450 * 1800 / 10000 = 29,241
  assert.equal(preview.tax.assumptions.enabled, true);
  assert.equal(preview.tax.assumptions.rateBasisPoints, 1_800);
  assert.equal(preview.tax.assumptions.description, 'GST 18%');
  assert.equal(preview.tax.assumptions.effectiveFrom, '2026-11-27');
  assert.equal(preview.tax.taxableAmountPaise, 162_450);
  assert.equal(preview.tax.taxPaise, 29_241);
  assert.equal(preview.tax.whatsappTaxabilityNote, WHATSAPP_TAXABILITY_NOTE);
  assert.equal(preview.totalPayablePaise, 191_691);
  assert.equal(preview.formatted.totalPayable, formatINRFromPaise(191_691));
  assert.equal(
    preview.lineItems.reduce((acc, item) => acc + item.amountPaise, 0),
    preview.totalPayablePaise
  );

  // Half-up rounding boundaries (odd paise: 101 * 500 / 10000 = 5.05 -> 5; 100 * 50 / 10000 = 0.5 -> 1)
  const boundaryHalfUp = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH', {
        firstPropertyMonthlyPaise: 100,
        additionalPropertyMonthlyPaise: 0,
        perBedMonthlyPaise: 0,
        minimumMonthlyPaise: 100,
      }),
      propertyCount: 1,
      billableBedCount: 0,
      billingInterval: 'MONTHLY',
      tax: { enabled: true, rateBasisPoints: 50, description: '0.5% boundary' },
    })
  );
  assert.equal(boundaryHalfUp.tax.taxableAmountPaise, 100);
  assert.equal(boundaryHalfUp.tax.taxPaise, 1);
  assert.equal(boundaryHalfUp.totalPayablePaise, 101);

  const boundaryOddDown = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH', {
        firstPropertyMonthlyPaise: 101,
        additionalPropertyMonthlyPaise: 0,
        perBedMonthlyPaise: 0,
        minimumMonthlyPaise: 101,
      }),
      propertyCount: 1,
      billableBedCount: 0,
      billingInterval: 'MONTHLY',
      tax: { enabled: true, rateBasisPoints: 500, description: '5% boundary' },
    })
  );
  assert.equal(boundaryOddDown.tax.taxPaise, 5);

  const annualDiscountRounding = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('LAUNCH', {
        firstPropertyMonthlyPaise: 4,
        additionalPropertyMonthlyPaise: 0,
        perBedMonthlyPaise: 0,
        minimumMonthlyPaise: 4,
        annualDiscountBasisPoints: 1_000,
      }),
      propertyCount: 1,
      billableBedCount: 0,
      billingInterval: 'ANNUAL',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST 18%' },
    })
  );
  // 4 * 12 = 48; 48 * 1000 / 10000 = 4.8 -> 5 paise half-up
  assert.equal(annualDiscountRounding.subscription.annualSubtotalPaise, 48);
  assert.equal(annualDiscountRounding.subscription.annualDiscountPaise, 5);
  assert.equal(annualDiscountRounding.subscription.discountedAnnualSubscriptionPaise, 43);
});

test('loads saved DRAFT, PUBLISHED, and RETIRED versions read-only and throws 404 when missing', async () => {
  const rows = new Map<string, PricingVersionConfigurationRow>([
    ['draft-v1', savedRowFromDefaults('LAUNCH', 'DRAFT', 'draft-v1')],
    ['published-v1', savedRowFromDefaults('STANDARD', 'PUBLISHED', 'published-v1')],
    ['retired-v1', savedRowFromDefaults('LAUNCH', 'RETIRED', 'retired-v1')],
  ]);
  const calls: string[] = [];
  const loader = async (versionId: string) => {
    calls.push(versionId);
    return rows.get(versionId) ?? null;
  };

  const draftPreview = await previewPricing(
    pricingPreviewRequestSchema.parse({
      versionId: 'draft-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
    }),
    loader
  );
  assert.equal(draftPreview.versionId, 'draft-v1');
  assert.equal(draftPreview.totalPayablePaise, 9_900);

  const publishedPreview = await previewPricing(
    pricingPreviewRequestSchema.parse({
      versionId: 'published-v1',
      propertyCount: 1,
      billableBedCount: 30,
      billingInterval: 'MONTHLY',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
    }),
    loader
  );
  assert.equal(publishedPreview.versionId, 'published-v1');
  assert.equal(publishedPreview.totalPayablePaise, 18_900);

  const retiredPreview = await previewPricing(
    pricingPreviewRequestSchema.parse({
      versionId: 'retired-v1',
      propertyCount: 3,
      billableBedCount: 200,
      billingInterval: 'MONTHLY',
      tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
    }),
    loader
  );
  assert.equal(retiredPreview.versionId, 'retired-v1');
  assert.equal(retiredPreview.totalPayablePaise, 35_000);

  await assert.rejects(
    () =>
      previewPricing(
        pricingPreviewRequestSchema.parse({
          versionId: 'missing-v1',
          propertyCount: 1,
          billableBedCount: 12,
          billingInterval: 'MONTHLY',
          tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
        }),
        loader
      ),
    (error: unknown) =>
      error instanceof PricingPreviewError &&
      error.statusCode === 404 &&
      error.code === 'PRICING_VERSION_NOT_FOUND'
  );
  assert.deepEqual(calls, ['draft-v1', 'published-v1', 'retired-v1', 'missing-v1']);
});

test('maps effective date mismatches and BigInt safe-integer overflow cleanly to 400 PricingPreviewError', async () => {
  await assert.rejects(
    () =>
      previewPricing(
        pricingPreviewRequestSchema.parse({
          draft: draftPayloadFromDefaults('LAUNCH', { effectiveFrom: '2026-12-10' }),
          propertyCount: 1,
          billableBedCount: 12,
          billingInterval: 'MONTHLY',
          effectiveDate: '2026-12-01',
          tax: { enabled: false, rateBasisPoints: 1_800, description: 'GST' },
        })
      ),
    (error: unknown) =>
      error instanceof PricingPreviewError &&
      error.statusCode === 400 &&
      error.code === 'EFFECTIVE_DATE_OUT_OF_RANGE'
  );

  await assert.rejects(
    () =>
      previewPricing(
        pricingPreviewRequestSchema.parse({
          draft: draftPayloadFromDefaults('LAUNCH', { effectiveFrom: '2026-12-01' }),
          propertyCount: 1,
          billableBedCount: 12,
          billingInterval: 'MONTHLY',
          effectiveDate: '2026-12-05',
          tax: {
            enabled: true,
            rateBasisPoints: 1_800,
            description: 'GST',
            effectiveFrom: '2026-12-20',
          },
        })
      ),
    (error: unknown) =>
      error instanceof PricingPreviewError &&
      error.statusCode === 400 &&
      error.code === 'EFFECTIVE_DATE_OUT_OF_RANGE'
  );

  // Overflow: propertyCount * additionalPropertyMonthlyPaise * 12 > MAX_SAFE_INTEGER
  await assert.rejects(
    () =>
      previewPricing(
        pricingPreviewRequestSchema.parse({
          draft: draftPayloadFromDefaults('STANDARD', {
            perBedMonthlyPaise: Number.MAX_SAFE_INTEGER,
          }),
          propertyCount: 1,
          billableBedCount: 2,
          billingInterval: 'MONTHLY',
          tax: { enabled: false, rateBasisPoints: 0, description: 'GST' },
        })
      ),
    (error: unknown) =>
      error instanceof PricingPreviewError &&
      error.statusCode === 400 &&
      error.code === 'PRICING_PREVIEW_OVERFLOW'
  );

  // Large valid values within safe integer range compute accurately without precision loss
  const largeValid = await previewPricing(
    pricingPreviewRequestSchema.parse({
      draft: draftPayloadFromDefaults('STANDARD'),
      propertyCount: 100_000,
      billableBedCount: 1_000_000,
      billingInterval: 'ANNUAL',
      tax: { enabled: true, rateBasisPoints: 1_800, description: 'GST 18%' },
      whatsappUsage: { utilityDeliveredMessages: 500_000, marketingDeliveredMessages: 100_000 },
    })
  );
  // Monthly sub: 9900 + 99999 * 5000 + 1000000 * 300 = 9900 + 499,995,000 + 300,000,000 = 800,004,900
  assert.equal(largeValid.subscription.monthlySubtotalPaise, 800_004_900);
  // Annual sub: 800,004,900 * 12 = 9,600,058,800
  assert.equal(largeValid.subscription.annualSubtotalPaise, 9_600_058_800);
  // 15% discount: 9,600,058,800 * 1500 / 10000 = 1,440,008,820
  assert.equal(largeValid.subscription.annualDiscountPaise, 1_440_008_820);
  assert.equal(largeValid.subscription.subscriptionAfterDiscountPaise, 8_160_049_980);
  // WhatsApp: 500000*18 + 100000*135 = 9,000,000 + 13,500,000 = 22,500,000
  assert.equal(largeValid.usage.whatsappUsagePaise, 22_500_000);
  // Taxable: 8,182,549,980; 18% GST: 8,182,549,980 * 1800 / 10000 = 1,472,858,996.4 -> 1,472,858,996
  assert.equal(largeValid.tax.taxPaise, 1_472_858_996);
  assert.equal(largeValid.totalPayablePaise, 9_655_408_976);
});

test('request schema rejects invalid inputs, both/neither versionId & draft, and client-supplied totals or prices', () => {
  const validTax = { enabled: true, rateBasisPoints: 1_800, description: 'GST 18%' };
  const invalidRequests: unknown[] = [
    // Neither versionId nor draft
    { propertyCount: 1, billableBedCount: 12, billingInterval: 'MONTHLY', tax: validTax },
    // Both versionId and draft
    {
      versionId: 'launch-v1',
      draft: draftPayloadFromDefaults('LAUNCH'),
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    // Whitespace versionId
    {
      versionId: '   ',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    // Invalid counts & intervals
    {
      versionId: 'launch-v1',
      propertyCount: 0,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: -1,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 1.5,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'QUARTERLY',
      tax: validTax,
    },
    // Invalid tax
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: { enabled: true, rateBasisPoints: 10_001, description: 'GST' },
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: { enabled: true, rateBasisPoints: -1, description: 'GST' },
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: { enabled: true, rateBasisPoints: 1_800, description: '   ' },
    },
    // Invalid dates
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      effectiveDate: '2026-02-30',
      tax: validTax,
    },
    // Invalid draft fields
    {
      draft: draftPayloadFromDefaults('LAUNCH', { inAppPerMessagePaise: 1 }),
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    {
      draft: draftPayloadFromDefaults('LAUNCH', { trialDurationDays: 2_147_483_648 }),
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
    // Client-supplied calculated totals/prices rejected by .strict()
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
      totalPayablePaise: 100,
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
      monthlySubtotalPaise: 100,
    },
    {
      versionId: 'launch-v1',
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
      taxPaise: 0,
    },
    {
      draft: draftPayloadFromDefaults('LAUNCH', { totalPayablePaise: 100 }),
      propertyCount: 1,
      billableBedCount: 12,
      billingInterval: 'MONTHLY',
      tax: validTax,
    },
  ];

  for (const payload of invalidRequests) {
    const parsed = pricingPreviewRequestSchema.safeParse(payload);
    assert.equal(parsed.success, false, `Expected schema rejection for ${JSON.stringify(payload)}`);
  }
});
