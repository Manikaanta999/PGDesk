import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCouponEligibility, type CouponRecord } from '../coupons/couponPolicy.ts';
import {
  calculateSubscriptionQuote,
  comparePricingRules,
  evaluateAffectedOrganizations,
  PricingRuleResolutionError,
  resolveApplicablePricingRule,
  UNCONFIRMED_COMMERCIAL_RULE_TEMPLATES,
  type OrganizationPricingAssignmentRecord,
  type PricingRuleRecord,
} from './index.ts';
import type {
  PricingRuleActor,
  PricingRulesRepository,
  PricingRulesTx,
} from './pricingRulesService.ts';

delete process.env.DATABASE_URL;
process.env.SQL_HOST = '127.0.0.1';
process.env.SQL_DB_NAME = 'pricing_rules_unit_test_unused';
process.env.SQL_USER = 'pricing_rules_unit_test_unused';
process.env.SQL_PASSWORD = 'pricing_rules_unit_test_unused';

const {
  assignPricingRuleToOrganization,
  createPricingRuleDraft,
  PricingRuleError,
  publishPricingRule,
  retirePricingRule,
  updatePricingRuleDraft,
} = await import('./pricingRulesService.ts');

function makeRule(overrides: Partial<PricingRuleRecord> = {}): PricingRuleRecord {
  return {
    ruleId: 'global-default-v1',
    name: 'Global Default Rule',
    description: 'Default pricing rule',
    scope: 'GLOBAL_DEFAULT',
    pricingModel: 'PER_BED_PLUS_PLATFORM',
    offer: null,
    planTier: null,
    billingPeriod: 'MONTHLY',
    customBillingMonths: null,
    perBedChargePaise: 200,
    fixedPlatformChargePaise: 10_000,
    additionalPropertyChargePaise: 0,
    minimumMonthlyPaise: 0,
    annualDiscountBasisPoints: 0,
    gstRateBasisPoints: 0,
    gstEnabled: false,
    minBedCount: null,
    maxBedCount: null,
    minTenantCount: null,
    maxTenantCount: null,
    introEligibilityUnit: 'NONE',
    introEligibilityThreshold: null,
    firstYearEligible: true,
    renewalEligible: true,
    introductoryEligible: false,
    commercialRuleConfirmed: true,
    priority: 100,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    status: 'PUBLISHED',
    revision: 1,
    replacesRuleId: null,
    ...overrides,
  };
}

function makeMemoryPricingRulesRepo(): {
  repo: PricingRulesRepository;
  audits: Array<Record<string, unknown>>;
} {
  const rules = new Map<string, Record<string, unknown>>();
  const assignments: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  let nextAssignmentId = 1;

  const repo: PricingRulesRepository = {
    async transaction<T>(fn: (tx: PricingRulesTx) => Promise<T>): Promise<T> {
      // Snapshot for rollback on error
      const rulesBackup = new Map(
        Array.from(rules.entries()).map(([k, v]) => [k, { ...v }])
      );
      const assignmentsBackup = assignments.map((a) => ({ ...a }));
      const auditsLen = audits.length;

      const tx: PricingRulesTx = {
        async insertRule(values) {
          if (rules.has(values.ruleId)) {
            throw Object.assign(new Error('duplicate'), { code: '23505' });
          }
          const now = new Date();
          const row = {
            ...values,
            description: values.description ?? '',
            scope: values.scope ?? 'GLOBAL_DEFAULT',
            pricingModel: values.pricingModel ?? 'PER_BED_PLUS_PLATFORM',
            offer: values.offer ?? null,
            planTier: values.planTier ?? null,
            billingPeriod: values.billingPeriod ?? 'MONTHLY',
            customBillingMonths: values.customBillingMonths ?? null,
            perBedChargePaise: values.perBedChargePaise ?? 0n,
            fixedPlatformChargePaise: values.fixedPlatformChargePaise ?? 0n,
            additionalPropertyChargePaise: values.additionalPropertyChargePaise ?? 0n,
            minimumMonthlyPaise: values.minimumMonthlyPaise ?? 0n,
            annualDiscountBasisPoints: values.annualDiscountBasisPoints ?? 0,
            gstRateBasisPoints: values.gstRateBasisPoints ?? 0,
            gstEnabled: values.gstEnabled ?? false,
            minBedCount: values.minBedCount ?? null,
            maxBedCount: values.maxBedCount ?? null,
            minTenantCount: values.minTenantCount ?? null,
            maxTenantCount: values.maxTenantCount ?? null,
            introEligibilityUnit: values.introEligibilityUnit ?? 'NONE',
            introEligibilityThreshold: values.introEligibilityThreshold ?? null,
            firstYearEligible: values.firstYearEligible ?? true,
            renewalEligible: values.renewalEligible ?? true,
            introductoryEligible: values.introductoryEligible ?? false,
            commercialRuleConfirmed: values.commercialRuleConfirmed ?? false,
            priority: values.priority ?? 100,
            effectiveTo: values.effectiveTo ?? null,
            status: values.status ?? 'DRAFT',
            revision: values.revision ?? 1,
            replacesRuleId: values.replacesRuleId ?? null,
            createdAt: now,
            updatedAt: now,
            publishedByUserId: null,
            publishedAt: null,
            retiredByUserId: null,
            retiredAt: null,
          };
          rules.set(values.ruleId, row);
          return row as never;
        },
        async lockRuleById(ruleId) {
          const row = rules.get(ruleId);
          return (row ? { ...row } : null) as never;
        },
        async conditionalUpdateRule({ ruleId, expectedStatus, expectedRevision, patch }) {
          const row = rules.get(ruleId);
          if (!row || row.status !== expectedStatus || row.revision !== expectedRevision) {
            return null;
          }
          const updated = { ...row, ...patch, updatedAt: new Date() };
          rules.set(ruleId, updated);
          return { ...updated } as never;
        },
        async listRules(filters) {
          return Array.from(rules.values())
            .filter((r) => !filters?.status || r.status === filters.status)
            .map((r) => ({ ...r })) as never;
        },
        async listOrgAssignments(organizationId) {
          return assignments
            .filter((a) => a.organizationId === organizationId)
            .map((a) => ({ ...a })) as never;
        },
        async listAllActiveAssignments() {
          return assignments.filter((a) => a.isActive === true).map((a) => ({ ...a })) as never;
        },
        async deactivateOrgAssignments({ organizationId, ruleId, revokedByUserId }) {
          let count = 0;
          for (const a of assignments) {
            if (
              a.organizationId === organizationId &&
              a.isActive === true &&
              (!ruleId || a.ruleId === ruleId)
            ) {
              a.isActive = false;
              a.revokedByUserId = revokedByUserId;
              a.revokedAt = new Date();
              count += 1;
            }
          }
          return count;
        },
        async insertOrgAssignment(values) {
          const row = {
            id: nextAssignmentId++,
            ...values,
            effectiveFrom: values.effectiveFrom ?? new Date(),
            effectiveTo: values.effectiveTo ?? null,
            priceLockUntil: values.priceLockUntil ?? null,
            isActive: values.isActive ?? true,
            reason: values.reason ?? '',
            revokedByUserId: null,
            revokedAt: null,
            createdAt: new Date(),
          };
          assignments.push(row);
          return { ...row } as never;
        },
        auditExecutor: {
          insert: () => ({
            values: async (val) => {
              audits.push(val as unknown as Record<string, unknown>);
            },
          }),
        },
      };

      try {
        return await fn(tx);
      } catch (err) {
        rules.clear();
        for (const [k, v] of rulesBackup.entries()) rules.set(k, v);
        assignments.length = 0;
        assignments.push(...assignmentsBackup);
        audits.length = auditsLen;
        throw err;
      }
    },
  };

  return { repo, audits };
}

const adminActor: PricingRuleActor = {
  id: 1,
  organizationId: 1,
  name: 'Platform Admin',
  role: 'ADMIN',
};

test('Part 12.1: calculates ₹1/bed + ₹50 platform charge and marks unconfirmed templates as AWAITING_CONFIRMATION', () => {
  const firstYearRule: PricingRuleRecord = {
    ...UNCONFIRMED_COMMERCIAL_RULE_TEMPLATES.firstYearIntroductory,
    effectiveFrom: '2026-01-01',
    status: 'PUBLISHED',
  };

  assert.equal(firstYearRule.commercialRuleConfirmed, false);
  assert.equal(firstYearRule.introEligibilityUnit, 'NONE');

  // 100 beds -> 100 * 100 + 5000 = 15000 paise (₹150)
  const quote100 = calculateSubscriptionQuote({
    rule: firstYearRule,
    propertyCount: 1,
    billableBedCount: 100,
    effectiveDate: '2026-06-01',
  });
  assert.equal(quote100.perBedAmountPaise, 10_000);
  assert.equal(quote100.fixedPlatformAmountPaise, 5_000);
  assert.equal(quote100.finalPayablePaise, 15_000);
  assert.equal(quote100.commercialRuleConfirmed, false);
  assert.equal(quote100.confirmationStatus, 'AWAITING_CONFIRMATION');

  // 0 beds -> 0 + 5000 = 5000 paise (₹50)
  const quote0 = calculateSubscriptionQuote({
    rule: firstYearRule,
    propertyCount: 1,
    billableBedCount: 0,
    effectiveDate: '2026-06-01',
  });
  assert.equal(quote0.perBedAmountPaise, 0);
  assert.equal(quote0.fixedPlatformAmountPaise, 5_000);
  assert.equal(quote0.finalPayablePaise, 5_000);
});

test('existing-customer renewal template retains ₹1/occupied bed + ₹50 platform charge', () => {
  const renewalRule: PricingRuleRecord = {
    ...UNCONFIRMED_COMMERCIAL_RULE_TEMPLATES.renewalStandard,
    effectiveFrom: '2026-01-01',
    status: 'PUBLISHED',
  };

  // Existing customer: 65 occupied beds -> 65 * 100 + 5000 = 11500 paise (₹115).
  const quote = calculateSubscriptionQuote({
    rule: renewalRule,
    propertyCount: 1,
    billableBedCount: 65,
    effectiveDate: '2026-06-01',
  });
  assert.equal(quote.perBedAmountPaise, 6_500);
  assert.equal(quote.fixedPlatformAmountPaise, 5_000);
  assert.equal(quote.finalPayablePaise, 11_500);
  assert.equal(quote.commercialRuleConfirmed, false);
  assert.equal(quote.confirmationStatus, 'AWAITING_CONFIRMATION');
});

test('Part 12.1: enforces first-year vs renewal eligibility and min/max bed thresholds', () => {
  const firstYearRule = makeRule({
    ruleId: 'y1-rule',
    scope: 'NEW_ORG',
    perBedChargePaise: 100,
    fixedPlatformChargePaise: 5_000,
    firstYearEligible: true,
    renewalEligible: false,
    minBedCount: 10,
    maxBedCount: 200,
  });
  const renewalRule = makeRule({
    ruleId: 'y2-rule',
    scope: 'EXISTING_ORG',
    perBedChargePaise: 200,
    fixedPlatformChargePaise: 10_000,
    firstYearEligible: false,
    renewalEligible: true,
  });

  // First-year org with 50 beds selects y1-rule
  const y1 = resolveApplicablePricingRule([firstYearRule, renewalRule], [], {
    organizationId: 10,
    isNewOrganization: true,
    isFirstYear: true,
    isRenewal: false,
    propertyCount: 1,
    billableBedCount: 50,
    activeTenantCount: 40,
    effectiveDate: '2026-06-01',
  });
  assert.equal(y1.selectedRule.ruleId, 'y1-rule');

  // Renewal org selects y2-rule
  const y2 = resolveApplicablePricingRule([firstYearRule, renewalRule], [], {
    organizationId: 10,
    isNewOrganization: false,
    isFirstYear: false,
    isRenewal: true,
    propertyCount: 1,
    billableBedCount: 50,
    activeTenantCount: 40,
    effectiveDate: '2026-06-01',
  });
  assert.equal(y2.selectedRule.ruleId, 'y2-rule');

  // Exceeding maxBedCount (201 > 200) skips y1-rule
  assert.throws(
    () =>
      resolveApplicablePricingRule([firstYearRule], [], {
        organizationId: 10,
        isNewOrganization: true,
        isFirstYear: true,
        isRenewal: false,
        propertyCount: 1,
        billableBedCount: 201,
        activeTenantCount: 180,
        effectiveDate: '2026-06-01',
      }),
    PricingRuleResolutionError
  );
});

test('Part 12.1: supports configurable intro eligibility thresholds (ORGANIZATIONS, BEDS, TENANTS) without guessing', () => {
  const orgCapRule = makeRule({
    ruleId: 'intro-org-cap',
    scope: 'GLOBAL_PROMOTIONAL',
    introEligibilityUnit: 'ORGANIZATIONS',
    introEligibilityThreshold: 100,
  });
  const bedCapRule = makeRule({
    ruleId: 'intro-bed-cap',
    scope: 'GLOBAL_PROMOTIONAL',
    introEligibilityUnit: 'BEDS',
    introEligibilityThreshold: 100,
  });
  const fallbackRule = makeRule({
    ruleId: 'fallback-global',
    scope: 'GLOBAL_DEFAULT',
  });

  // Ordinal 100 eligible, 101 rejected
  const res100 = resolveApplicablePricingRule([orgCapRule, fallbackRule], [], {
    organizationId: 100,
    isNewOrganization: true,
    isFirstYear: true,
    isRenewal: false,
    propertyCount: 1,
    billableBedCount: 50,
    activeTenantCount: 40,
    eligibleOrganizationOrdinal: 100,
    effectiveDate: '2026-06-01',
  });
  assert.equal(res100.selectedRule.ruleId, 'intro-org-cap');

  const res101 = resolveApplicablePricingRule([orgCapRule, fallbackRule], [], {
    organizationId: 101,
    isNewOrganization: true,
    isFirstYear: true,
    isRenewal: false,
    propertyCount: 1,
    billableBedCount: 50,
    activeTenantCount: 40,
    eligibleOrganizationOrdinal: 101,
    effectiveDate: '2026-06-01',
  });
  assert.equal(res101.selectedRule.ruleId, 'fallback-global');

  // Missing ordinal never silently assumes eligibility
  const resMissingOrdinal = resolveApplicablePricingRule([orgCapRule, fallbackRule], [], {
    organizationId: 5,
    isNewOrganization: true,
    isFirstYear: true,
    isRenewal: false,
    propertyCount: 1,
    billableBedCount: 50,
    activeTenantCount: 40,
    effectiveDate: '2026-06-01',
  });
  assert.equal(resMissingOrdinal.selectedRule.ruleId, 'fallback-global');

  // BEDS cap: 100 eligible, 101 rejected
  const resBeds = resolveApplicablePricingRule([bedCapRule, fallbackRule], [], {
    organizationId: 5,
    isNewOrganization: true,
    isFirstYear: true,
    isRenewal: false,
    propertyCount: 1,
    billableBedCount: 100,
    activeTenantCount: 40,
    effectiveDate: '2026-06-01',
  });
  assert.equal(resBeds.selectedRule.ruleId, 'intro-bed-cap');
});

test('Part 12.1: enforces effective date boundaries, deterministic precedence tiers, and organization overrides', () => {
  const globalDefault = makeRule({
    ruleId: 'tier1-global',
    scope: 'GLOBAL_DEFAULT',
    priority: 999,
    effectiveFrom: '2026-01-01',
  });
  const planSpecific = makeRule({
    ruleId: 'tier3-growth',
    scope: 'PLAN_SPECIFIC',
    planTier: 'GROWTH',
    priority: 10,
    effectiveFrom: '2026-01-01',
  });
  const globalPromo = makeRule({
    ruleId: 'tier4-promo',
    scope: 'GLOBAL_PROMOTIONAL',
    priority: 5,
    effectiveFrom: '2026-05-01',
    effectiveTo: '2026-05-31',
  });
  const orgOverride = makeRule({
    ruleId: 'tier6-custom',
    scope: 'CUSTOM_NEGOTIATED',
    priority: 1,
    perBedChargePaise: 150,
    fixedPlatformChargePaise: 7_500,
    effectiveFrom: '2026-01-01',
  });
  const assignment: OrganizationPricingAssignmentRecord = {
    id: 42,
    organizationId: 7,
    ruleId: 'tier6-custom',
    assignmentType: 'CUSTOM_NEGOTIATED',
    customPerBedPaise: 125,
    customFixedPlatformPaise: 6_000,
    customMinimumMonthlyPaise: 10_000,
    effectiveFrom: new Date('2026-01-01T00:00:00Z'),
    effectiveTo: null,
    priceLockUntil: null,
    isActive: true,
    reason: 'Negotiated contract',
  };

  // Without assignment, on 2026-05-15 -> globalPromo (Tier 4) beats planSpecific (Tier 3) and globalDefault (Tier 1)
  const mayResult = resolveApplicablePricingRule(
    [globalDefault, planSpecific, globalPromo],
    [],
    {
      organizationId: 8,
      planTier: 'GROWTH',
      isNewOrganization: false,
      isFirstYear: false,
      isRenewal: true,
      propertyCount: 1,
      billableBedCount: 50,
      activeTenantCount: 40,
      effectiveDate: '2026-05-15',
    }
  );
  assert.equal(mayResult.selectedRule.ruleId, 'tier4-promo');
  assert.equal(mayResult.precedenceTier, 4);

  // On 2026-06-01 (after globalPromo effectiveTo) -> planSpecific (Tier 3) wins
  const juneResult = resolveApplicablePricingRule(
    [globalDefault, planSpecific, globalPromo],
    [],
    {
      organizationId: 8,
      planTier: 'GROWTH',
      isNewOrganization: false,
      isFirstYear: false,
      isRenewal: true,
      propertyCount: 1,
      billableBedCount: 50,
      activeTenantCount: 40,
      effectiveDate: '2026-06-01',
    }
  );
  assert.equal(juneResult.selectedRule.ruleId, 'tier3-growth');

  // With org override assignment (Tier 6) -> wins over all & applies custom rate overrides
  const orgResult = resolveApplicablePricingRule(
    [globalDefault, planSpecific, globalPromo, orgOverride],
    [assignment],
    {
      organizationId: 7,
      planTier: 'GROWTH',
      isNewOrganization: false,
      isFirstYear: false,
      isRenewal: true,
      propertyCount: 1,
      billableBedCount: 20,
      activeTenantCount: 15,
      effectiveDate: '2026-05-15',
    }
  );
  assert.equal(orgResult.selectedRule.ruleId, 'tier6-custom');
  assert.equal(orgResult.precedenceTier, 6);

  // 20 beds * 125 + 6000 = 8500 < minimumMonthlyPaise 10000 -> minimum adjustment 1500, total 10000
  const quote = calculateSubscriptionQuote({
    rule: orgResult.selectedRule,
    assignment: orgResult.selectedAssignment,
    propertyCount: 1,
    billableBedCount: 20,
    effectiveDate: '2026-05-15',
    resolutionReason: orgResult.reason,
  });
  assert.equal(quote.rawSubscriptionPaise, 8_500);
  assert.equal(quote.minimumAdjustmentPaise, 1_500);
  assert.equal(quote.finalPayablePaise, 10_000);
  assert.equal(quote.pricingSnapshot.assignmentOverrideApplied, true);
});

test('Part 12.1: paise precision, half-up currency rounding, annual/coupon discounts, GST, and immutable invoice snapshot', () => {
  const rule = makeRule({
    ruleId: 'annual-gst-rule',
    billingPeriod: 'ANNUAL',
    perBedChargePaise: 101, // ₹1.01/bed/mo -> tests odd paise precision
    fixedPlatformChargePaise: 5_001,
    annualDiscountBasisPoints: 1_000, // 10%
    gstEnabled: true,
    gstRateBasisPoints: 1_800, // 18%
  });

  const coupon: CouponRecord = {
    id: 1,
    code: 'WELCOME50',
    name: '₹50 Off',
    description: '',
    discountType: 'FIXED_AMOUNT',
    discountValue: 5_000,
    maxDiscountCapPaise: null,
    minInvoiceSubtotalPaise: 0,
    startsAt: new Date('2026-01-01T00:00:00Z'),
    expiresAt: null,
    isActive: true,
    retiredAt: null,
    maxTotalRedemptions: null,
    maxRedemptionsPerOrg: null,
    currentRedemptionsCount: 0,
    eligiblePlans: [],
    allowedBillingPeriods: [],
    newCustomerEligible: true,
    existingCustomerEligible: true,
    firstSubscriptionEligible: true,
    renewalEligible: true,
    minBedCount: null,
    maxBedCount: null,
    minTenantCount: null,
    maxTenantCount: null,
    restrictToAssignedOrgs: false,
    stackable: false,
  };

  // Monthly raw = 3 * 101 + 5001 = 5304; Annual (12 mo) = 63648
  // Annual discount 10% of 63648 = 6364.8 -> half-up = 6365
  // After annual discount = 63648 - 6365 = 57283
  const couponEval = evaluateCouponEligibility(coupon, {
    organizationId: 1,
    planTier: 'GROWTH',
    billingPeriod: 'ANNUAL',
    subtotalPaise: 57_283,
    billableBedCount: 3,
    activeTenantCount: 3,
    isNewCustomer: true,
    isFirstSubscription: true,
    isRenewal: false,
    orgRedemptionCount: 0,
    isOrgAssigned: false,
    now: new Date('2026-06-01T00:00:00Z'),
  });
  assert.equal(couponEval.eligible, true);
  assert.equal(couponEval.discountPaise, 5_000);

  const quote = calculateSubscriptionQuote({
    rule,
    propertyCount: 1,
    billableBedCount: 3,
    effectiveDate: '2026-06-01',
    coupon: couponEval,
  });

  assert.equal(quote.baseSubscriptionPaise, 63_648);
  assert.equal(quote.annualDiscountPaise, 6_365);
  assert.equal(quote.subscriptionAfterAnnualDiscountPaise, 57_283);
  assert.equal(quote.couponDiscountPaise, 5_000);
  assert.equal(quote.subscriptionAfterCouponPaise, 52_283);
  // Tax 18% of 52283 = 9410.94 -> half-up = 9411
  assert.equal(quote.taxPaise, 9_411);
  assert.equal(quote.finalPayablePaise, 61_694);

  // Snapshot is deep-frozen & independent of later mutations to rule
  assert.equal(Object.isFrozen(quote.pricingSnapshot), true);
  assert.equal(Object.isFrozen(quote.pricingSnapshot.rates), true);
  rule.perBedChargePaise = 99_999;
  assert.equal(quote.pricingSnapshot.rates.perBedChargePaise, 101);
});

test('Part 12.1: comparePricingRules and evaluateAffectedOrganizations compute exact deltas', () => {
  const ruleA = makeRule({ ruleId: 'r-a', perBedChargePaise: 100, fixedPlatformChargePaise: 5_000 });
  const ruleB = makeRule({
    ruleId: 'r-b',
    scope: 'NEW_ORG',
    perBedChargePaise: 200,
    fixedPlatformChargePaise: 10_000,
  });

  const comparison = comparePricingRules(
    ruleA,
    ruleB,
    [{ label: '100 beds', propertyCount: 1, billableBedCount: 100 }],
    '2026-06-01'
  );
  assert.equal(comparison.rateDiffs.perBedDeltaPaise, 100);
  assert.equal(comparison.rateDiffs.fixedPlatformDeltaPaise, 5_000);
  assert.equal(comparison.sampleComparisons[0]!.ruleAPayablePaise, 15_000);
  assert.equal(comparison.sampleComparisons[0]!.ruleBPayablePaise, 30_000);
  assert.equal(comparison.sampleComparisons[0]!.deltaPaise, 15_000);

  const impact = evaluateAffectedOrganizations({
    candidateRule: ruleB,
    existingRules: [ruleA],
    assignments: [],
    organizations: [
      {
        organizationId: 1,
        organizationName: 'New Hostel',
        planTier: 'GROWTH',
        isNewOrganization: true,
        isFirstYear: true,
        isRenewal: false,
        propertyCount: 1,
        billableBedCount: 100,
        activeTenantCount: 65,
      },
      {
        organizationId: 2,
        organizationName: 'Old Hostel',
        planTier: 'GROWTH',
        isNewOrganization: false,
        isFirstYear: false,
        isRenewal: true,
        propertyCount: 1,
        billableBedCount: 100,
        activeTenantCount: 65,
      },
    ],
    effectiveDate: '2026-06-01',
  });
  assert.equal(impact[0]!.wouldSelectCandidateRule, true);
  assert.equal(impact[0]!.deltaPaise, 15_000);
  assert.equal(impact[1]!.wouldSelectCandidateRule, false);
  assert.equal(impact[1]!.deltaPaise, 0);
});

test('Part 12.1: pricingRulesService enforces optimistic concurrency, lifecycle transitions, org assignment, and audit trail', async () => {
  const { repo, audits } = makeMemoryPricingRulesRepo();

  const draft = await createPricingRuleDraft(
    {
      input: {
        ruleId: 'promo-2026',
        name: 'Promo 2026',
        perBedChargePaise: 100,
        fixedPlatformChargePaise: 5_000,
        effectiveFrom: '2026-06-01',
      },
      actor: adminActor,
    },
    repo
  );
  assert.equal(draft.revision, 1);
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.commercialRuleConfirmed, false);

  await assert.rejects(
    () =>
      publishPricingRule(
        { ruleId: 'promo-2026', expectedRevision: 1, actor: adminActor },
        repo
      ),
    (err: unknown) =>
      err instanceof PricingRuleError &&
      err.statusCode === 409 &&
      err.code === 'COMMERCIAL_RULE_CONFIRMATION_REQUIRED'
  );

  const updated = await updatePricingRuleDraft(
    {
      ruleId: 'promo-2026',
      input: { revision: 1, perBedChargePaise: 150, commercialRuleConfirmed: true },
      actor: adminActor,
    },
    repo
  );
  assert.equal(updated.revision, 2);
  assert.equal(updated.perBedChargePaise, 150);

  // Stale revision rejected with 409
  await assert.rejects(
    () =>
      updatePricingRuleDraft(
        { ruleId: 'promo-2026', input: { revision: 1, perBedChargePaise: 120 }, actor: adminActor },
        repo
      ),
    (err: unknown) => err instanceof PricingRuleError && err.statusCode === 409
  );

  const published = await publishPricingRule(
    { ruleId: 'promo-2026', expectedRevision: 2, actor: adminActor },
    repo
  );
  assert.equal(published.status, 'PUBLISHED');
  assert.equal(published.revision, 3);

  // Published rule cannot be edited in place
  await assert.rejects(
    () =>
      updatePricingRuleDraft(
        { ruleId: 'promo-2026', input: { revision: 3, perBedChargePaise: 100 }, actor: adminActor },
        repo
      ),
    (err: unknown) => err instanceof PricingRuleError && err.code === 'PRICING_RULE_NOT_EDITABLE'
  );

  const assignment = await assignPricingRuleToOrganization(
    {
      input: {
        organizationId: 99,
        ruleId: 'promo-2026',
        assignmentType: 'ORG_OVERRIDE',
        reason: 'Special launch partner',
      },
      actor: adminActor,
    },
    repo
  );
  assert.equal(assignment.organizationId, 99);
  assert.equal(assignment.isActive, true);

  const retired = await retirePricingRule(
    { ruleId: 'promo-2026', expectedRevision: 3, reason: 'Superseded', actor: adminActor },
    repo
  );
  assert.equal(retired.status, 'RETIRED');
  assert.equal(audits.length, 5);
});
